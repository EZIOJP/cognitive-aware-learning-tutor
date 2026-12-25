"""API routes for transcript capture and lecture notes."""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.core.auth import get_current_user
from backend.config import get_settings
from backend.core.llm_request import (
    confirm_budget_from_body,
    guard_heavy_budget,
    llm_override_from_body,
    tier_from_body,
)
from backend.core.ollama_client import LlmOptions, llm_reachable, resolve_llm_options
from backend.corpus.retrieve import corpus_available
from backend.db.session import get_db
from backend.models import User
from backend.paths import TRANSCRIPTS_DIR
from backend.transcripts.kb import list_note_records, list_topics, row_to_item, save_note_record
from backend.transcripts.library import (
    create_folder,
    create_note_file,
    delete_folder,
    delete_note,
    library_tree_for_user,
    list_notes_in_folder,
    move_note,
    note_storage_path,
    save_note_content,
    search_library_notes,
    update_note_meta,
    update_reading_state,
)
from backend.transcripts.notes_generator import (
    generate_notes_from_file,
    list_transcripts,
    resolve_notes_path,
    resolve_transcript_path,
)
from backend.transcripts.sources import resolve_source_path
from backend.transcripts.snapshots import (
    append_snapshot_marker,
    next_snapshot_index,
    resolve_snapshot_path,
    save_snapshot_png,
)
from backend.hub.services.knowledge_graph import index_note_file
from backend.transcripts.block_regenerate import regenerate_block, regenerate_selection
from backend.transcripts.note_block_repair import repair_all_blocks
from backend.transcripts.study_intel import (
    drills_to_markdown,
    gap_summary_markdown,
    generate_code_drills,
    generate_quiz_items,
    load_note_text,
    quiz_to_markdown,
    run_gap_analysis,
    summarize_folder,
    generate_primer,
    sync_session_items,
)
from backend.transcripts.quiz_import import (
    import_summary,
    parse_smart_quiz_import,
    resolve_quiz_tags,
)

router = APIRouter(prefix="/api/transcripts", tags=["transcripts"])
log = logging.getLogger(__name__)


class GenerateNotesRequest(BaseModel):
    transcript_file: str = Field(..., min_length=1, max_length=200)
    reference_paths: list[str] = Field(default_factory=list, max_length=8)
    context_folder: str = Field(default="", max_length=512)
    title: str = Field(default="", max_length=120)
    topic: str = Field(default="", max_length=160)
    folder_path: str = Field(default="", max_length=512)
    aggressive_dedup: bool = False
    use_semantic_grouping: bool = True
    refine_second_pass: bool = False
    enrich_with_references: bool = True
    use_tag_extraction: bool = False
    fast_mode: bool = False
    enrich_visuals: bool | None = None
    force_legacy: bool = False
    restore_punctuation: bool = False
    asr_backend: str = Field(default="recasepunc", max_length=32)
    note_style: str = Field(default="bullets", max_length=16)
    coherence_mode: str = Field(default="compact", max_length=16)
    semantic_threshold: float = Field(default=0.45, ge=0.0, le=1.0)
    semantic_threshold_mode: str = Field(default="fixed", max_length=16)
    semantic_chunk_percentile: float = Field(default=95.0, ge=50.0, le=99.9)
    narrative_judge: bool = False
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class GenerateTodayRequest(BaseModel):
    title: str = Field(default="", max_length=120)
    topic: str = Field(default="", max_length=160)
    folder_path: str = Field(default="", max_length=512)
    aggressive_dedup: bool = False
    use_semantic_grouping: bool = True
    refine_second_pass: bool = False
    enrich_with_references: bool = True
    use_tag_extraction: bool = False
    fast_mode: bool = False
    enrich_visuals: bool | None = None
    force_legacy: bool = False
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class CreateFolderRequest(BaseModel):
    folder_path: str = Field(..., min_length=1, max_length=512)


class CreateFileRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    folder_path: str = Field(default="", max_length=512)
    kind: str = Field(default="note", max_length=32)
    topic: str | None = Field(default=None, max_length=160)
    content: str | None = Field(default=None, max_length=500_000)


class UpdateFileRequest(BaseModel):
    dest_folder: str | None = Field(default=None, max_length=512)
    new_title: str | None = Field(default=None, max_length=120)
    kind: str | None = Field(default=None, max_length=32)
    title: str | None = Field(default=None, max_length=120)
    topic: str | None = Field(default=None, max_length=160)


class SaveNoteContentRequest(BaseModel):
    content: str = Field(default="", max_length=500_000)
    expected_mtime: float | None = None


class ReadingStateRequest(BaseModel):
    read_scroll_top: int | None = Field(default=None, ge=0)
    bookmark_scroll_top: int | None = Field(default=None, ge=0)
    set_bookmark_from_read: bool = False


class FolderSummarizeRequest(BaseModel):
    folder_path: str = Field(..., min_length=0, max_length=512)
    title: str | None = Field(default=None, max_length=120)
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class PrimerRequest(BaseModel):
    topic: str = Field(..., min_length=1, max_length=160)
    folder_path: str = Field(default="", max_length=512)
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class GapAnalysisRequest(BaseModel):
    lecture_path: str = Field(..., min_length=1, max_length=512)
    reference_path: str = Field(..., min_length=1, max_length=512)
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class GenerateIntelRequest(BaseModel):
    source_paths: list[str] = Field(default_factory=list, max_length=8)
    topic: str = Field(default="", max_length=160)
    count: int = Field(default=12, ge=1, le=50)
    focus: str = Field(default="mixed", max_length=16)  # mixed | concept | coding | cover_all
    folder_path: str = Field(default="", max_length=512)
    # When True (default), short notes auto-include sibling .md files from the same folder.
    expand_siblings: bool = True
    # Persist quiz markdown into the library (default on for cover_all).
    save: bool | None = None
    # Prefer specific L{n}-Txx / decimal topic ids; empty = all topics (cover_all) or whole note.
    topic_ids: list[str] = Field(default_factory=list, max_length=40)
    # Seed QuizDeck + ReviewCards for SRS (default on when cover_all or topic_ids set).
    seed_deck: bool | None = None
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class PasteQuizRequest(BaseModel):
    text: str = Field(..., min_length=20)
    topic: str = Field(default="", max_length=160)
    note_path: str = Field(default="", max_length=512)
    folder_path: str = Field(default="", max_length=512)
    seed_deck: bool | None = Field(default=True)
    default_topic_id: str = Field(default="", max_length=32)


class SyncSessionItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    kind: str = Field(default="quiz", max_length=32)
    title: str = Field(..., min_length=1, max_length=120)
    content: str = Field(..., min_length=1)
    approved: bool = True
    topic: str | None = Field(default=None, max_length=160)


class SyncSessionRequest(BaseModel):
    folder_path: str = Field(default="", max_length=512)
    items: list[SyncSessionItem] = Field(default_factory=list)


class RegenerateBlockRequest(BaseModel):
    block_type: str = Field(..., pattern="^(mermaid|code)$")
    language: str = Field(default="python", max_length=32)
    content: str = Field(default="", max_length=50_000)
    error: str | None = Field(default=None, max_length=2000)
    instruction: str | None = Field(default=None, max_length=500)
    mode: str = Field(default="fix", pattern="^(fix|polish)$")
    note_context: str | None = Field(default=None, max_length=8000)
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class RegenerateBlockResponse(BaseModel):
    content: str
    block_type: str
    language: str


class RegenerateSelectionRequest(BaseModel):
    selection: str = Field(..., min_length=1, max_length=50_000)
    note_context: str | None = Field(default=None, max_length=8000)
    instruction: str | None = Field(default=None, max_length=500)
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class RegenerateSelectionResponse(BaseModel):
    content: str


class RepairAllBlocksRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=500_000)
    use_llm: bool = True
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


class RepairBlockDetail(BaseModel):
    index: int
    lang: str
    method: str
    status: str


class RepairAllBlocksResponse(BaseModel):
    content: str
    fixed_count: int
    details: list[RepairBlockDetail]


class RepairAndSaveRequest(BaseModel):
    use_llm: bool = True
    llm_provider: str | None = Field(default=None, max_length=32)
    llm_base_url: str | None = Field(default=None, max_length=200)
    llm_model: str | None = Field(default=None, max_length=120)
    llm_tier: str | None = Field(default=None, max_length=16)
    confirm_heavy_budget: bool = False


def _llm_from_intel(body: GapAnalysisRequest | GenerateIntelRequest) -> LlmOptions | None:
    return llm_override_from_body(body)


class GenerateNotesResponse(BaseModel):
    filename: str
    path: str
    preview: str
    topic: str | None = None
    source: str = "live_captions"
    corpus_handoff: dict | None = None
    mode: str | None = None
    grounding_status: str | None = None
    grounding_reason: str | None = None


def _llm_from_request(body: GenerateNotesRequest | GenerateTodayRequest) -> LlmOptions | None:
    return llm_override_from_body(body)


def _tier_from_request(body: object) -> str | None:
    return tier_from_body(body)


def _confirm_budget_from_request(body: object) -> bool:
    return confirm_budget_from_body(body)


def _corpus_handoff_after_generate(transcript_path: Path, note_path: Path) -> dict | None:
    if not get_settings().corpus_grounded_notes:
        return None
    try:
        from backend.corpus.handoff import ingest_lecture_handoff

        return ingest_lecture_handoff(transcript_path=transcript_path, note_path=note_path)
    except Exception:  # noqa: BLE001
        return None


@router.get("/llm-config")
def get_llm_settings(
    llm_provider: str | None = None,
    llm_base_url: str | None = None,
    llm_model: str | None = None,
    llm_tier: str | None = None,
    _user: User = Depends(get_current_user),
):
    from backend.core.llm_gateway import get_gateway_config
    from backend.corpus.retrieve import corpus_available

    cfg = get_gateway_config()
    if any([llm_provider, llm_base_url, llm_model]):
        override = LlmOptions(
            provider=llm_provider or cfg["provider"],
            base_url=llm_base_url or cfg["base_url"],
            model=llm_model or cfg["model"],
        )
    else:
        override = LlmOptions(
            provider=cfg["provider"],
            base_url=cfg["base_url"],
            model=cfg["model"],
        )
    settings = get_settings()
    return {
        **cfg,
        "provider": override.provider,
        "base_url": override.base_url,
        "model": override.model,
        "reachable": llm_reachable(override),
        "corpus_grounded_notes": settings.corpus_grounded_notes,
        "corpus_study_intel": settings.corpus_study_intel,
        "corpus_available": corpus_available(),
        "selected_tier": (llm_tier or cfg.get("default_tier") or "medium").strip().lower(),
    }


def _llm_from_regenerate(body: RegenerateBlockRequest | RegenerateSelectionRequest | RepairAllBlocksRequest | RepairAndSaveRequest) -> LlmOptions | None:
    return llm_override_from_body(body)


@router.post("/library/regenerate-block", response_model=RegenerateBlockResponse)
def regenerate_note_block(body: RegenerateBlockRequest, _user: User = Depends(get_current_user)):
    llm = _llm_from_regenerate(body)
    opts = resolve_llm_options(llm)
    log.info(
        "regenerate-block type=%s mode=%s provider=%s model=%s base=%s",
        body.block_type,
        body.mode,
        opts.provider,
        opts.model,
        opts.base_url,
    )
    try:
        fixed = regenerate_block(
            block_type=body.block_type,
            language=body.language,
            content=body.content,
            error=body.error,
            instruction=body.instruction,
            note_context=body.note_context,
            mode=body.mode,
            llm=llm,
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    if body.block_type == "mermaid":
        from backend.transcripts.mermaid.pipeline import layout_safe_mermaid_source

        fixed = layout_safe_mermaid_source(fixed)
    if body.block_type == "code" and body.language in ("python", "py", ""):
        from backend.corpus.code_lint import lint_python_block

        report = lint_python_block(fixed)
        if not report["ok"]:
            raise HTTPException(status_code=400, detail="; ".join(report["errors"]))
    return RegenerateBlockResponse(
        content=fixed,
        block_type=body.block_type,
        language=body.language,
    )


@router.post("/library/regenerate-selection", response_model=RegenerateSelectionResponse)
def regenerate_note_selection(body: RegenerateSelectionRequest, _user: User = Depends(get_current_user)):
    try:
        fixed = regenerate_selection(
            selection=body.selection,
            note_context=body.note_context,
            instruction=body.instruction,
            llm=_llm_from_regenerate(body),
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return RegenerateSelectionResponse(content=fixed)


@router.post("/library/repair-all-blocks", response_model=RepairAllBlocksResponse)
def repair_note_all_blocks(body: RepairAllBlocksRequest, _user: User = Depends(get_current_user)):
    try:
        fixed, details = repair_all_blocks(
            body.content,
            llm=_llm_from_regenerate(body),
            use_llm=body.use_llm,
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return RepairAllBlocksResponse(
        content=fixed,
        fixed_count=len(details),
        details=[RepairBlockDetail(**d) for d in details],
    )


def _read_note_file(relative_path: str) -> tuple[str, str, float]:
    """Return (relative_path posix, file content, mtime)."""
    from backend.paths import NOTES_DIR

    try:
        path = resolve_notes_path(relative_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Note not found.")
    rel = path.relative_to(NOTES_DIR).as_posix()
    if path.suffix.lower() == ".pdf":
        extracted = ""
        try:
            from pypdf import PdfReader  # type: ignore

            reader = PdfReader(str(path))
            pages = [f"### Page {i + 1}\n\n{(p.extract_text() or '').strip()}" for i, p in enumerate(reader.pages[:60])]
            extracted = "\n\n---\n\n".join(pages)
        except Exception:
            extracted = "_PDF preview text unavailable — click **Open Original PDF** above._"
        md = (
            f"# {path.stem.replace('_', ' ')}\n\n"
            f"> **PDF Document** · `{rel}` · [Open / Download Original PDF](/api/transcripts/notes/raw/{rel})\n\n"
            f"{extracted}"
        )
        return rel, md, path.stat().st_mtime
    return rel, path.read_text(encoding="utf-8", errors="replace"), path.stat().st_mtime


def _llm_from_repair_save(body: RepairAndSaveRequest) -> LlmOptions | None:
    return llm_override_from_body(body)


@router.post("/library/files/{relative_path:path}/repair-all-blocks", response_model=RepairAllBlocksResponse)
def repair_and_save_library_note(
    relative_path: str,
    body: RepairAndSaveRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Read note from disk, repair all blocks, save atomically."""
    rel, raw, _mtime = _read_note_file(relative_path)
    try:
        fixed, details = repair_all_blocks(
            raw,
            llm=_llm_from_repair_save(body),
            use_llm=body.use_llm,
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    try:
        save_note_content(db, user_id=user.id, relative_path=rel, content=fixed)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return RepairAllBlocksResponse(
        content=fixed,
        fixed_count=len(details),
        details=[RepairBlockDetail(**d) for d in details],
    )


def _today_live_caption_files() -> list[Path]:
    today = datetime.now(timezone.utc).strftime("%Y%m%d")
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    matches = [
        p
        for p in TRANSCRIPTS_DIR.glob("live_captions_*.txt")
        if today in p.name
    ]
    return sorted(matches, key=lambda p: p.stat().st_mtime, reverse=True)


def _save_generated_note(
    db: Session,
    user: User,
    path: Path,
    content: str,
    *,
    title: str,
    topic: str | None,
    source: str,
    transcript_file: str | None,
    folder_path: str = "",
) -> None:
    from backend.paths import NOTES_DIR

    rel = path.relative_to(NOTES_DIR).as_posix()
    save_note_record(
        db,
        user_id=user.id,
        filename=rel,
        relative_path=rel,
        folder_path=folder_path,
        kind="lecture",
        title=title,
        topic=topic,
        source=source,
        transcript_file=transcript_file,
        content=content,
    )


@router.get("")
def get_transcripts(_user: User = Depends(get_current_user)):
    return {"items": list_transcripts()}


@router.get("/notes")
def get_notes_list(
    topic: str | None = None,
    search: str | None = None,
    folder_path: str | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    rows = list_note_records(db, user.id, topic=topic, search=search, folder_path=folder_path)
    return {"items": [row_to_item(r) for r in rows]}


@router.get("/notes/topics")
def get_note_topics(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    topics = list_topics(db, user.id)
    return {"topics": topics}


@router.get("/library/tree")
def get_library_tree(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return library_tree_for_user(db, user.id)


@router.post("/library/sync")
def post_library_sync(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Force-rescan data/notes/, prune missing ghost rows, and rebuild tree."""
    from backend.transcripts.library import (
        invalidate_library_tree_cache,
        sync_disk_notes_for_user,
    )

    invalidate_library_tree_cache(user.id)
    added = sync_disk_notes_for_user(db, user.id, force=True)
    invalidate_library_tree_cache(user.id)
    tree = library_tree_for_user(db, user.id)
    return {"ok": True, "added": added, "tree": tree}


@router.post("/library/upload")
async def post_library_upload(
    file: UploadFile = File(...),
    folder: str = Form(""),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Upload a .md/.txt/.pdf file directly into the single shared data/notes/ library."""
    from backend.paths import NOTES_DIR
    from backend.transcripts.library import (
        invalidate_library_tree_cache,
        sync_disk_notes_for_user,
    )

    raw_name = Path(file.filename or "note.md").name
    ext = Path(raw_name).suffix.lower()
    if ext not in (".md", ".markdown", ".txt", ".pdf"):
        raise HTTPException(status_code=400, detail="Only .md, .markdown, .txt, and .pdf files are supported.")
    clean_folder = folder.strip().replace("\\", "/").strip("/")
    if ".." in clean_folder.split("/"):
        raise HTTPException(status_code=400, detail="Invalid folder path.")
    dest_dir = (NOTES_DIR / clean_folder) if clean_folder else NOTES_DIR
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / raw_name
    dest.write_bytes(await file.read())
    invalidate_library_tree_cache(user.id)
    sync_disk_notes_for_user(db, user.id, force=True)
    invalidate_library_tree_cache(user.id)
    return {"ok": True, "relative_path": dest.relative_to(NOTES_DIR).as_posix()}


@router.get("/notes/raw/{relative_path:path}")
def get_note_raw(relative_path: str):
    """Serve raw note file (e.g., original PDF or Markdown) from shared data/notes/."""
    from fastapi.responses import FileResponse
    from backend.paths import NOTES_DIR

    clean = relative_path.replace("\\", "/").lstrip("/")
    if ".." in clean.split("/"):
        raise HTTPException(status_code=400, detail="Invalid path.")
    full = (NOTES_DIR / clean).resolve()
    if not str(full).startswith(str(NOTES_DIR.resolve())) or not full.is_file():
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(str(full), filename=full.name)


@router.get("/library/search")
def get_library_search(
    q: str = "",
    limit: int = 40,
    kinds: str | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    kind_set: set[str] | None = None
    if kinds:
        kind_set = {k.strip() for k in kinds.split(",") if k.strip()}
    items = search_library_notes(
        db,
        user.id,
        q,
        limit=min(max(limit, 1), 80),
        kinds=kind_set,
    )
    return {"query": q.strip(), "items": items}


@router.post("/library/folders")
def post_library_folder(body: CreateFolderRequest, _user: User = Depends(get_current_user)):
    try:
        path = create_folder(body.folder_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"folder_path": path}


@router.post("/library/files")
def post_library_file(
    body: CreateFileRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        row = create_note_file(
            db,
            user_id=user.id,
            title=body.title,
            folder_path=body.folder_path,
            kind=body.kind,
            topic=body.topic,
            content=body.content,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return row_to_item(row)


@router.patch("/library/files/{relative_path:path}/reading")
def patch_library_reading_state(
    relative_path: str,
    body: ReadingStateRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        state = update_reading_state(
            db,
            user_id=user.id,
            relative_path=relative_path,
            read_scroll_top=body.read_scroll_top,
            bookmark_scroll_top=body.bookmark_scroll_top,
            set_bookmark_from_read=body.set_bookmark_from_read,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return state


@router.patch("/library/files/{relative_path:path}")
def patch_library_file(
    relative_path: str,
    body: UpdateFileRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        if body.dest_folder is not None or body.new_title:
            row = move_note(
                db,
                user_id=user.id,
                relative_path=relative_path,
                dest_folder=body.dest_folder or "",
                new_title=body.new_title,
            )
        else:
            row = update_note_meta(
                db,
                user_id=user.id,
                relative_path=relative_path,
                kind=body.kind,
                title=body.title,
                topic=body.topic,
            )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return row_to_item(row)


@router.put("/library/files/{relative_path:path}/content")
def put_library_file_content(
    relative_path: str,
    body: SaveNoteContentRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from backend.paths import NOTES_DIR

    try:
        path = resolve_notes_path(relative_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Note not found.")
    current_mtime = path.stat().st_mtime
    if body.expected_mtime is not None:
        # Allow small float drift from JSON serialization
        if abs(current_mtime - float(body.expected_mtime)) > 0.001:
            raise HTTPException(
                status_code=409,
                detail={
                    "message": "Note changed on disk (another tab or process). Reload before saving.",
                    "mtime": current_mtime,
                },
            )
    try:
        row = save_note_content(
            db,
            user_id=user.id,
            relative_path=relative_path,
            content=body.content,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    new_mtime = path.stat().st_mtime if path.is_file() else current_mtime
    return {
        "relative_path": (row.relative_path or row.filename or "").replace("\\", "/"),
        "content": body.content,
        "section_count": row.section_count,
        "mtime": new_mtime,
    }


@router.delete("/library/files/{relative_path:path}")
def delete_library_file(
    relative_path: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        delete_note(db, user_id=user.id, relative_path=relative_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"deleted": True, "relative_path": relative_path.replace("\\", "/")}


@router.delete("/library/folders/{folder_path:path}")
def delete_library_folder(
    folder_path: str,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        removed = delete_folder(db, user_id=user.id, folder_path=folder_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"deleted": True, "folder_path": folder_path.replace("\\", "/"), "notes_removed": removed}


@router.post("/library/folders/summarize")
def post_folder_summarize(
    body: FolderSummarizeRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    try:
        result = summarize_folder(
            db,
            user_id=user.id,
            folder_path=body.folder_path,
            llm=llm_override_from_body(body),
            title=body.title,
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return result


@router.post("/primer")
def post_primer(
    body: PrimerRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """One-page corpus outline before a lecture (primer)."""
    guard_heavy_budget(body)
    try:
        result = generate_primer(
            db,
            user_id=user.id,
            topic=body.topic,
            folder_path=body.folder_path,
            llm=llm_override_from_body(body),
            llm_tier=tier_from_body(body),
            confirm_heavy_budget=confirm_budget_from_body(body),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return result


@router.get("/library/files/{relative_path:path}/content")
def get_library_file_content(relative_path: str, _user: User = Depends(get_current_user)):
    rel, content, mtime = _read_note_file(relative_path)
    return {"filename": rel, "relative_path": rel, "content": content, "mtime": mtime}


@router.get("/notes/content/{relative_path:path}")
def get_note_content(relative_path: str, _user: User = Depends(get_current_user)):
    rel, content, mtime = _read_note_file(relative_path)
    return {"filename": rel, "relative_path": rel, "content": content, "mtime": mtime}


def _note_title_for_export(db: Session, user_id: int, rel: str, path: Path) -> str:
    from backend.transcripts.library import _find_note_row

    row = _find_note_row(db, user_id, rel)
    if row and row.title:
        return row.title
    return path.stem.replace("_", " ").strip() or "Lecture Notes"


@router.get("/library/files/{relative_path:path}/export")
def export_library_file(
    relative_path: str,
    format: str = Query(..., pattern="^(pdf|docx)$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Download a single note as PDF or Word (.docx) with embedded images."""
    import io

    from backend.paths import NOTES_DIR
    from backend.transcripts.note_export import export_note

    try:
        path = resolve_notes_path(relative_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Note not found.")
    rel = path.relative_to(NOTES_DIR).as_posix()
    content = path.read_text(encoding="utf-8")
    title = _note_title_for_export(db, user.id, rel, path)
    try:
        data, media_type, filename = export_note(
            content, title=title, note_relative=rel, fmt=format  # type: ignore[arg-type]
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return StreamingResponse(
        io.BytesIO(data),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/library/folders/export")
def export_library_folder_root(
    format: str = Query(..., pattern="^(pdf|docx)$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Export all notes at library root."""
    return export_library_folder("", format=format, db=db, user=user)


@router.get("/library/folders/{folder_path:path}/export")
def export_library_folder(
    folder_path: str,
    format: str = Query(..., pattern="^(pdf|docx)$"),
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Download all notes in a folder (recursive) as one PDF or Word file."""
    import io

    from backend.paths import NOTES_DIR
    from backend.transcripts.note_export import combine_folder_notes, export_note

    rels = list_notes_in_folder(folder_path, recursive=True)
    if not rels:
        raise HTTPException(status_code=404, detail="No notes in this folder.")

    bundle: list[tuple[str, str, str]] = []
    for rel in rels:
        path = (NOTES_DIR / rel).resolve()
        if not path.is_file() or not path.is_relative_to(NOTES_DIR.resolve()):
            continue
        title = _note_title_for_export(db, user.id, rel, path)
        bundle.append((rel, title, path.read_text(encoding="utf-8")))

    if not bundle:
        raise HTTPException(status_code=404, detail="No readable notes in this folder.")

    combined, folder_title = combine_folder_notes(bundle)
    anchor = bundle[0][0]
    try:
        data, media_type, filename = export_note(
            combined,
            title=folder_title,
            note_relative=anchor,
            fmt=format,  # type: ignore[arg-type]
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    safe_folder = folder_title.replace(" ", "_")[:40] or "folder"
    ext = "pdf" if format == "pdf" else "docx"
    return StreamingResponse(
        io.BytesIO(data),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{safe_folder}_notes.{ext}"'},
    )


def _load_sources(db: Session, user_id: int, paths: list[str]) -> list[str]:
    texts: list[str] = []
    for p in paths:
        p = p.strip()
        if not p:
            continue
        try:
            texts.append(load_note_text(db, user_id, p))
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    return texts


@router.post("/library/gap-analysis")
def post_gap_analysis(
    body: GapAnalysisRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    try:
        lecture = load_note_text(db, user.id, body.lecture_path)
        reference = load_note_text(db, user.id, body.reference_path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    result = run_gap_analysis(
        lecture,
        reference,
        llm=_llm_from_intel(body),
        llm_tier=tier_from_body(body),
        confirm_heavy_budget=confirm_budget_from_body(body),
    )
    summary_md = gap_summary_markdown(
        result,
        lecture_title=body.lecture_path.split("/")[-1],
        reference_title=body.reference_path.split("/")[-1],
    )
    return {**result, "summary_markdown": summary_md}


@router.post("/library/generate-quiz")
def post_generate_quiz(
    body: GenerateIntelRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    if not body.source_paths:
        raise HTTPException(status_code=400, detail="source_paths required")

    from backend.transcripts.study_intel import expand_quiz_source_paths

    requested = [p.strip() for p in body.source_paths if p.strip()]
    paths = (
        expand_quiz_source_paths(requested)
        if body.expand_siblings
        else requested[:8]
    )
    texts = _load_sources(db, user.id, paths)
    from backend.quiz.review_cards import weak_concepts_for_retrieval

    boost = weak_concepts_for_retrieval(db, user.id)
    focus = (body.focus.strip() or "mixed").lower()
    topic_ids = [t.strip() for t in (body.topic_ids or []) if t and t.strip()][:40]
    # Prefer open note file(s) — no corpus RAG. Short notes get sibling files auto-added.
    result = generate_quiz_items(
        texts,
        count=body.count,
        topic=body.topic.strip(),
        focus=focus,
        llm=_llm_from_intel(body),
        boost_concepts=boost or None,
        llm_tier=tier_from_body(body),
        confirm_heavy_budget=confirm_budget_from_body(body),
        prefer_notes=True,
        source_labels=paths,
        topic_ids=topic_ids or None,
    )
    title = body.topic.strip() or ("Notes quiz" if not topic_ids else f"Quiz · {', '.join(topic_ids[:3])}")
    if topic_ids and len(topic_ids) <= 3 and not body.topic.strip():
        title = f"Quiz · {', '.join(topic_ids)}"
    md = quiz_to_markdown(result["questions"], title=title)

    saved_path: str | None = None
    # Topic-loop quizzes are the main path — save + seed by default for SRS tags.
    should_save = body.save if body.save is not None else bool(result.get("questions"))
    if should_save and result.get("questions"):
        folder = (body.folder_path or "").replace("\\", "/").strip()
        if not folder and paths:
            parts = paths[0].replace("\\", "/").rsplit("/", 1)
            folder = parts[0] if len(parts) > 1 else ""
        try:
            row = create_note_file(
                db,
                user_id=user.id,
                title=title,
                folder_path=folder,
                kind="quiz",
                content=md,
                topic=body.topic.strip() or (topic_ids[0] if topic_ids else None),
            )
            saved_path = note_storage_path(row)
        except Exception as exc:  # noqa: BLE001
            log.warning("quiz auto-save failed: %s", exc)

    deck_id: int | None = None
    cards_seeded = 0
    should_seed = body.seed_deck if body.seed_deck is not None else bool(result.get("questions"))
    if should_seed and result.get("questions"):
        try:
            from backend.quiz import handler as quiz_handler

            note_path = (paths[0] if paths else "") or result.get("note_path") or ""
            for q in result["questions"]:
                if isinstance(q, dict) and note_path and not q.get("note_path"):
                    q["note_path"] = note_path
            deck = quiz_handler.save_deck(
                db,
                user=user,
                title=title[:200],
                items=result["questions"],
                domain="study",
                topic=body.topic.strip()
                or (topic_ids[0] if topic_ids else "")
                or (note_path.split("/")[-1] if note_path else ""),
            )
            deck_id = deck.get("id")
            cards_seeded = int(deck.get("cards_seeded") or 0)
        except Exception as exc:  # noqa: BLE001
            log.warning("quiz deck seed failed: %s", exc)

    return {
        **result,
        "markdown": md,
        "saved_path": saved_path,
        "saved": bool(saved_path),
        "deck_id": deck_id,
        "cards_seeded": cards_seeded,
        "source_paths_used": paths,
        "source_paths_requested": requested,
        "expanded": paths != requested,
        "topic_ids": topic_ids,
        "session_item": {
            "id": f"quiz-{int(time.time())}",
            "kind": "quiz",
            "title": title,
            "content": md,
            "detail": (
                f"{len(result['questions'])} questions · {len(paths)} file(s)"
                + (f" · {len(result.get('topics_covered') or topic_ids)} topics" if (result.get('topics_covered') or topic_ids) else "")
                + (f" · deck #{deck_id}" if deck_id else "")
                + (f" · saved {saved_path}" if saved_path else "")
            ),
        },
    }


@router.get("/library/generation-rules")
def get_generation_rules(_user: User = Depends(get_current_user)):
    """Permanent notes + per-topic quiz generation rules (good/bad examples)."""
    from backend.transcripts.generation_rules import rules_summary_for_api

    return rules_summary_for_api()


@router.get("/library/note-topics")
def get_note_topics(
    path: str,
    _user: User = Depends(get_current_user),
):
    """List quiz-ready topics for a library note (L{n}-Txx preferred)."""
    from backend.transcripts.note_topics import parse_note_topics, remap_legacy_note_path
    from backend.transcripts.notes_generator import resolve_notes_path

    rel = remap_legacy_note_path((path or "").strip())
    if not rel:
        raise HTTPException(status_code=400, detail="path required")
    try:
        disk = resolve_notes_path(rel)
        text = disk.read_text(encoding="utf-8", errors="replace")
    except (OSError, ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    topics = parse_note_topics(text)
    return {
        "path": rel,
        "requested_path": path,
        "topics": [t.as_dict() for t in topics],
        "count": len(topics),
    }


@router.post("/library/paste-quiz")
def post_paste_quiz(
    body: PasteQuizRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    questions = parse_smart_quiz_import(body.text)
    if not questions:
        raise HTTPException(
            status_code=400,
            detail=(
                "Could not parse any questions. Supported: JSON/JSONL, GFG-style MCQ blocks, "
                "or tagged text with topic_id: L2-T07 / Tags: ..."
            ),
        )

    from backend.transcripts.note_topics import normalize_topic_shorthand, remap_legacy_note_path
    from backend.transcripts.notes_generator import resolve_notes_path

    note_path = remap_legacy_note_path((body.note_path or "").strip())
    note_text = ""
    if note_path:
        try:
            note_text = resolve_notes_path(note_path).read_text(encoding="utf-8", errors="replace")
        except (OSError, ValueError, FileNotFoundError):
            note_path = ""

    default_topic_id = (body.default_topic_id or "").strip()
    if not default_topic_id and body.topic.strip():
        default_topic_id = normalize_topic_shorthand(body.topic.strip()) or ""

    questions = resolve_quiz_tags(
        questions,
        note_text=note_text,
        note_path=note_path,
        default_topic_id=default_topic_id,
        default_concept=body.topic.strip(),
    )
    summary = import_summary(questions)

    title = body.topic.strip()
    if not title and note_path:
        title = note_path.rsplit("/", 1)[-1].replace("_notes.md", "").replace("_", " ")
    if not title:
        title = "Imported Quiz"

    md = quiz_to_markdown(questions, title=title)

    deck_id: int | None = None
    cards_seeded = 0
    should_seed = body.seed_deck if body.seed_deck is not None else True
    if should_seed and questions:
        try:
            from backend.quiz import handler as quiz_handler

            deck = quiz_handler.save_deck(
                db,
                user=user,
                title=title[:200],
                items=questions,
                domain="study",
                topic=body.topic.strip()
                or (summary["topics"][0]["topic_id"] if summary.get("topics") else "")
                or (note_path.split("/")[-1] if note_path else "imported"),
            )
            deck_id = deck.get("id")
            cards_seeded = int(deck.get("cards_seeded") or 0)
        except Exception as exc:  # noqa: BLE001
            log.warning("paste-quiz deck seed failed: %s", exc)

    detail_parts = [f"{len(questions)} imported questions"]
    if summary.get("tagged"):
        detail_parts.append(f"{summary['tagged']} tagged")
    if summary.get("topics"):
        detail_parts.append(f"{len(summary['topics'])} topics")
    if deck_id:
        detail_parts.append(f"deck #{deck_id}")
    if cards_seeded:
        detail_parts.append(f"{cards_seeded} SRS cards")
    if summary.get("unknown_topics"):
        detail_parts.append(f"unknown tags: {', '.join(summary['unknown_topics'])}")

    return {
        "questions": questions,
        "markdown": md,
        "source": "imported",
        "import_summary": summary,
        "deck_id": deck_id,
        "cards_seeded": cards_seeded,
        "note_path": note_path or None,
        "session_item": {
            "id": f"quiz-paste-{int(time.time())}",
            "kind": "quiz",
            "title": title,
            "content": md,
            "detail": " · ".join(detail_parts),
        },
    }


@router.post("/library/generate-drills")
def post_generate_drills(
    body: GenerateIntelRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    if not body.source_paths:
        raise HTTPException(status_code=400, detail="source_paths required")
    texts = _load_sources(db, user.id, body.source_paths)
    from backend.quiz.review_cards import weak_concepts_for_retrieval

    boost = weak_concepts_for_retrieval(db, user.id)
    result = generate_code_drills(
        texts,
        count=min(body.count, 5),
        topic=body.topic.strip(),
        llm=_llm_from_intel(body),
        boost_concepts=boost or None,
        llm_tier=tier_from_body(body),
        confirm_heavy_budget=confirm_budget_from_body(body),
    )
    title = body.topic.strip() or "Code Drills"
    md = drills_to_markdown(result["drills"], title=title)
    return {
        **result,
        "markdown": md,
        "session_item": {
            "id": f"drill-{int(time.time())}",
            "kind": "exercise",
            "title": title,
            "content": md,
            "detail": f"{len(result['drills'])} exercises",
        },
    }


@router.post("/library/sync-session")
def post_sync_session(
    body: SyncSessionRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    items = [item.model_dump() for item in body.items]
    if not any(i.get("approved") for i in items):
        raise HTTPException(status_code=400, detail="No approved items to save.")
    saved = sync_session_items(
        db,
        user_id=user.id,
        folder_path=body.folder_path.strip(),
        items=items,
    )
    return {"saved": saved, "count": len(saved)}


@router.post("/notes/generate", response_model=GenerateNotesResponse)
def generate_notes(
    body: GenerateNotesRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    try:
        transcript_path = resolve_transcript_path(body.transcript_file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not transcript_path.is_file():
        raise HTTPException(status_code=404, detail="Transcript not found.")
    title = body.title.strip() or transcript_path.stem
    topic = body.topic.strip() or None
    folder = body.folder_path.strip()
    reference_paths: list[Path] = []
    for rel in body.reference_paths:
        try:
            reference_paths.append(resolve_source_path(rel.strip()))
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    context_folder = body.context_folder.strip() or None
    try:
        from backend.transcripts.note_generation import generate_notes_unified

        path, content, mode, rag_result = generate_notes_unified(
            transcript_path=transcript_path,
            transcript_file=body.transcript_file,
            title=title,
            topic=topic,
            folder_path=folder,
            llm=_llm_from_request(body),
            llm_tier=_tier_from_request(body),
            confirm_heavy_budget=_confirm_budget_from_request(body),
            ingest_corpus=False,
            force_legacy=body.force_legacy,
            aggressive=body.aggressive_dedup,
            reference_paths=reference_paths or None,
            context_folder=context_folder,
            use_semantic_grouping=body.use_semantic_grouping,
            refine_second_pass=body.refine_second_pass,
            enrich_with_references=body.enrich_with_references,
            use_tag_extraction=body.use_tag_extraction,
            fast_mode=body.fast_mode,
            enrich_visuals=body.enrich_visuals,
        )
    except RuntimeError as exc:
        log.exception("POST /notes/generate runtime error for %s", body.transcript_file)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        log.exception("POST /notes/generate validation error for %s", body.transcript_file)
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _save_generated_note(
        db,
        user,
        path,
        content,
        title=title,
        topic=topic,
        source="live_captions",
        transcript_file=body.transcript_file,
        folder_path=folder,
    )
    corpus_handoff = None
    if mode.startswith("legacy"):
        corpus_handoff = _corpus_handoff_after_generate(transcript_path, path)
    elif rag_result:
        corpus_handoff = rag_result.get("corpus_handoff")
    from backend.paths import NOTES_DIR

    rel = path.relative_to(NOTES_DIR).as_posix()
    grounding_status = None
    grounding_reason = None
    if rag_result:
        grounding_status = rag_result.get("grounding_status")
        grounding_reason = rag_result.get("grounding_reason")
    return GenerateNotesResponse(
        filename=rel,
        path=str(path),
        preview=content[:500],
        topic=topic,
        source="live_captions",
        corpus_handoff=corpus_handoff,
        mode=mode,
        grounding_status=grounding_status,
        grounding_reason=grounding_reason,
    )


@router.post("/notes/generate-today", response_model=GenerateNotesResponse)
def generate_notes_from_today(
    body: GenerateTodayRequest,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    guard_heavy_budget(body)
    files = _today_live_caption_files()
    if not files:
        raise HTTPException(status_code=404, detail="No live_captions transcript captured today.")
    transcript_path = files[0]
    title = body.title.strip() or transcript_path.stem.replace("_", " ")
    topic = body.topic.strip() or title
    folder = body.folder_path.strip()
    try:
        from backend.transcripts.note_generation import generate_notes_unified

        path, content, mode, rag_result = generate_notes_unified(
            transcript_path=transcript_path,
            transcript_file=transcript_path.name,
            title=title,
            topic=topic,
            folder_path=folder,
            llm=_llm_from_request(body),
            llm_tier=_tier_from_request(body),
            confirm_heavy_budget=_confirm_budget_from_request(body),
            ingest_corpus=False,
            force_legacy=True,
            aggressive=body.aggressive_dedup,
            use_semantic_grouping=body.use_semantic_grouping,
            refine_second_pass=body.refine_second_pass,
            enrich_with_references=body.enrich_with_references,
            use_tag_extraction=body.use_tag_extraction,
            fast_mode=body.fast_mode,
            enrich_visuals=body.enrich_visuals,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _save_generated_note(
        db,
        user,
        path,
        content,
        title=title,
        topic=topic,
        source="live_captions",
        transcript_file=transcript_path.name,
        folder_path=folder,
    )
    corpus_handoff = None
    if mode.startswith("legacy"):
        corpus_handoff = _corpus_handoff_after_generate(transcript_path, path)
    elif rag_result:
        corpus_handoff = rag_result.get("corpus_handoff")
    from backend.paths import NOTES_DIR

    rel = path.relative_to(NOTES_DIR).as_posix()
    grounding_status = None
    grounding_reason = None
    if rag_result:
        grounding_status = rag_result.get("grounding_status")
        grounding_reason = rag_result.get("grounding_reason")
    return GenerateNotesResponse(
        filename=rel,
        path=str(path),
        preview=content[:500],
        topic=topic,
        source="live_captions",
        corpus_handoff=corpus_handoff,
        mode=mode,
        grounding_status=grounding_status,
        grounding_reason=grounding_reason,
    )


@router.post("/snapshots")
async def upload_snapshot(
    transcript_file: str = Form(...),
    image: UploadFile = File(...),
    _user: User = Depends(get_current_user),
):
    try:
        transcript_path = resolve_transcript_path(transcript_file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not transcript_path.parent.exists():
        TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    if not transcript_path.is_file():
        transcript_path.touch()

    index = next_snapshot_index(transcript_path)
    data = await image.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty image.")
    save_snapshot_png(transcript_file, index, data)
    marker = append_snapshot_marker(transcript_path, index)
    return {"index": index, "marker": marker}


@router.get("/snapshots/{stem}/{index}.png")
def get_snapshot(stem: str, index: int, _user: User = Depends(get_current_user)):
    try:
        path = resolve_snapshot_path(stem, index)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Snapshot not found.")
    return FileResponse(path, media_type="image/png")


class QuizAnswerRequest(BaseModel):
    note_path: str = Field(..., description="Note file that the quiz was generated from.")
    topic: str = Field(..., description="Topic or heading the question is about.")
    is_correct: bool
    score: float = Field(default=1.0, ge=0.0, le=1.0)


@router.post("/quiz-answer")
def submit_quiz_answer(
    body: QuizAnswerRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Log a quiz answer as a knowledge graph observation."""
    from backend.hub.services.knowledge_graph import log_observation, upsert_node  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    note_path = Path(body.note_path)
    try:
        kg_node = upsert_node(
            db,
            user_id=current_user.id,
            label=body.topic,
            node_type="concept",
            note_path=str(note_path),
        )
        log_observation(
            db,
            node_id=kg_node.id,
            user_id=current_user.id,
            interaction_type="quiz_pass" if body.is_correct else "quiz_fail",
            value=body.score,
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return {"logged": True, "topic": body.topic, "correct": body.is_correct}


class IndexNoteRequest(BaseModel):
    note_path: str = Field(..., description="Relative or absolute path to the markdown note file.")


class IndexNoteResponse(BaseModel):
    indexed_nodes: int
    note_path: str


@router.post("/index-note", response_model=IndexNoteResponse)
def index_note_endpoint(
    req: IndexNoteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Parse a markdown note and upsert knowledge graph nodes for every ## heading."""
    path = Path(req.note_path)
    if not path.is_absolute():
        from backend.paths import NOTES_DIR  # noqa: PLC0415

        path = NOTES_DIR / path
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"Note not found: {req.note_path}")
    nodes = index_note_file(db, path, user_id=current_user.id)
    return IndexNoteResponse(indexed_nodes=len(nodes), note_path=str(path))
