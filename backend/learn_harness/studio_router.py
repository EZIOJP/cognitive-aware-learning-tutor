"""FastAPI router for multi-stage Transcript Notes Studio (/api/studio/*).

Stages:
  1. capture  — ingest audio/video/PDF/text into data/transcripts/ (local faster-whisper for audio)
  2. generate — synthesize Markdown draft applying live Final Note Generation Rules
  3. save     — write final note into shared data/notes/ (+ optional Knowledge Graph ingest)

Also exposes /api/studio/rules (GET, PUT, POST /refine, POST /reset) so both the user and AI/Agent
can inspect and evolve Final Note Generation Rules.
"""

from __future__ import annotations

import asyncio
import json
import platform
import re
import sys
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from backend.learn_harness.graph import import_markdown_note
from backend.learn_harness.note_rules import (
    format_rules_for_prompt,
    load_note_rules,
    reset_note_rules,
    update_note_rules,
)
from backend.learn_harness.providers import stream_chat
from backend.learn_harness.store import NOTES_ROOT, STUDY_ROOT, write_note_file

router = APIRouter(prefix="/api/studio", tags=["transcript-studio"])

TRANSCRIPTS_DIR = STUDY_ROOT / "data" / "transcripts"
STUDIO_PKG_DIR = STUDY_ROOT / "transcript-notes-studio"

_JOBS: dict[str, dict[str, Any]] = {}

# Live Captions background capture state (Windows 11 LiveCaptions.exe)
_LC_LOCK = threading.Lock()
_LC_STATE: dict[str, Any] = {
    "running": False,
    "paused": False,
    "buffer_segments": [],
    "scraper": None,
    "stop_event": None,
    "thread": None,
    "started_at": None,
    "last_saved_path": None,
    "last_text": "",
    "error": None,
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _ensure_studio_on_path() -> bool:
    if STUDIO_PKG_DIR.is_dir():
        s = str(STUDIO_PKG_DIR)
        if s not in sys.path:
            sys.path.insert(0, s)
        return True
    return False


def _slug(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "_", name.strip()).strip("_").lower()
    return cleaned[:64] or f"note_{uuid.uuid4().hex[:6]}"


def _new_job(
    kind: str,
    label: str,
    *,
    folder: str = "studio",
    auto_save: bool = True,
    ingest_graph: bool = True,
    provider: str = "auto",
    model: str = "",
) -> dict[str, Any]:
    jid = f"st_{uuid.uuid4().hex[:8]}"
    rules_doc = load_note_rules()
    job = {
        "id": jid,
        "kind": kind,
        "label": label,
        "folder": folder.strip().strip("/\\") or "studio",
        "auto_save": auto_save,
        "ingest_graph": ingest_graph,
        "provider": provider,
        "model": model.strip(),
        "rules_version": rules_doc.get("version", 1),
        "stage": "capture",  # capture | generate | review | save | done | error
        "stages": {
            "capture": "pending",   # pending | running | done | error
            "generate": "pending",
            "save": "pending",
        },
        "status": "running",  # running | ready_to_save | done | error
        "progress": ["Queued…"],
        "transcript_path": None,
        "transcript_text": "",
        "draft_markdown": "",
        "note_path": None,
        "graph_ingest": None,
        "error": None,
        "created_at": _now_iso(),
        "updated_at": _now_iso(),
    }
    _JOBS[jid] = job
    return job


def _log_job(job: dict[str, Any], msg: str) -> None:
    job["progress"].append(msg)
    job["updated_at"] = _now_iso()


async def _generate_grounded_note_md(
    title: str,
    transcript_text: str,
    *,
    provider: str = "auto",
    model: str = "",
    rules_override: str = "",
) -> tuple[str, int]:
    """Generate clean, grounded Markdown study notes obeying live Final Note Generation Rules."""
    rules_doc = load_note_rules()
    rules_block = format_rules_for_prompt(rules_doc)
    if rules_override.strip():
        rules_block += f"\n\nOne-off run override:\n{rules_override.strip()}"

    excerpt = transcript_text.strip()[:28000]
    messages = [
        {
            "role": "system",
            "content": (
                "You are CALT Transcript Notes Studio. Convert the provided lecture transcript or "
                "source text into final Markdown study notes following the active Final Note Generation Rules below.\n\n"
                f"{rules_block}"
            ),
        },
        {
            "role": "user",
            "content": f"Note Title: {title}\n\nSource Transcript / Content:\n{excerpt}",
        },
    ]
    chunks: list[str] = []
    async for delta in stream_chat(messages, provider=provider, model=model, temperature=0.25):
        chunks.append(delta)
    return "".join(chunks).strip(), int(rules_doc.get("version", 1))


def _decode_audio_16k(audio_path: Path):
    """Decode any audio file to 16 kHz mono float32 numpy array (compatible with PyAV 16+)."""
    import av  # type: ignore
    import numpy as np  # type: ignore

    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    chunks = []
    with av.open(str(audio_path)) as container:
        for frame in container.decode(audio=0):
            for out_frame in resampler.resample(frame):
                arr = out_frame.to_ndarray()
                if arr.ndim > 1:
                    arr = arr[0]
                chunks.append(arr.astype(np.float32, copy=False))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks)


def _transcribe_audio_file(
    audio_path: Path,
    model_size: str = "small",
    *,
    language: str = "auto",
    task: str = "transcribe",
) -> str:
    try:
        from faster_whisper import WhisperModel  # type: ignore

        model = WhisperModel(model_size, device="cpu", compute_type="int8")
        audio_input: Any = str(audio_path)
        try:
            audio_input = _decode_audio_16k(audio_path)
        except Exception:
            pass
        kwargs: dict[str, Any] = {
            "vad_filter": False,
            "task": task if task in ("transcribe", "translate") else "transcribe",
        }
        if language and language.lower() != "auto":
            kwargs["language"] = language.lower()
        segments, _info = model.transcribe(audio_input, **kwargs)
        lines = [seg.text.strip() for seg in segments if seg.text and seg.text.strip()]
        if lines:
            return "\n".join(lines)
    except Exception:
        pass

    # Fallback: Gemini multimodal audio transcription when local Whisper fails or returns empty
    import base64
    import os
    import httpx
    from backend.config import get_settings

    api_key = (os.getenv("GEMINI_API_KEY") or getattr(get_settings(), "llm_cloud_api_key", "") or "").strip()
    if not api_key:
        raise RuntimeError(
            "Local faster-whisper failed and no GEMINI_API_KEY is configured for audio fallback."
        )
    ext = audio_path.suffix.lower().lstrip(".")
    mime = {
        "mp3": "audio/mpeg",
        "wav": "audio/wav",
        "m4a": "audio/mp4",
        "ogg": "audio/ogg",
        "webm": "audio/webm",
        "flac": "audio/flac",
    }.get(ext, "audio/mpeg")
    b64 = base64.b64encode(audio_path.read_bytes()).decode("ascii")
    prompt = "Transcribe this audio accurately with proper punctuation. Output ONLY the transcript text."
    if language and language.lower() != "auto":
        prompt = f"Transcribe this audio in {language} accurately. Output ONLY the transcript text."
    # Key goes in a header (never in the URL) so it cannot leak into logs or error text.
    model = (os.getenv("CALT_GEMINI_AUDIO_MODEL") or "gemini-3.5-flash-lite").strip()
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {"inline_data": {"mime_type": mime, "data": b64}},
                ]
            }
        ]
    }
    resp = httpx.post(
        url,
        json=payload,
        headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
        timeout=120.0,
    )
    if resp.status_code >= 400:
        # Surface Google's message only; the request URL/key are not included.
        raise RuntimeError(f"Gemini audio fallback failed (HTTP {resp.status_code}): {resp.text[:300]}")
    data = resp.json()
    parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
    text = "\n".join(str(p.get("text", "")).strip() for p in parts if p.get("text")).strip()
    if not text:
        raise RuntimeError("Audio transcription returned empty text.")
    return text


def _extract_source_text(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        try:
            import pypdf  # type: ignore

            reader = pypdf.PdfReader(str(path))
            return "\n\n".join(p.extract_text() or "" for p in reader.pages)
        except Exception:
            import fitz  # type: ignore

            doc = fitz.open(str(path))
            return "\n\n".join(page.get_text() for page in doc)
    if suffix in (".txt", ".md", ".vtt", ".srt", ".json", ".csv"):
        return path.read_text(encoding="utf-8", errors="replace")
    raise RuntimeError(f"Unsupported text format: {suffix}")


def _save_job_note(
    job: dict[str, Any],
    markdown: str,
    *,
    rel_path: str | None = None,
    ingest_graph: bool | None = None,
) -> dict[str, Any]:
    job["stage"] = "save"
    job["stages"]["save"] = "running"
    target_rel = (rel_path or f"{job['folder']}/{_slug(job['label'])}.md").strip()
    saved = write_note_file(target_rel, markdown, mode="overwrite")
    job["note_path"] = saved["path"]
    job["draft_markdown"] = markdown
    _log_job(job, f"Stage 3 (Save): Saved note to data/notes/{saved['path']}")

    # Auto-index into Notes RAG vector DB + auto-sync Check Yourself MCQs & bold terms into FSRS /cards
    try:
        from backend.learn_harness.rag import NOTES_DIR, notes_rag
        from backend.learn_harness.srs_cards import srs_store, sync_note_to_srs

        notes_rag.index_file(NOTES_DIR / saved["path"])
        synced = sync_note_to_srs(srs_store, saved["path"])
        total_new = synced["created_quizzes"] + synced["created_flashcards"]
        if total_new > 0:
            _log_job(job, f"Stage 3 (Save): Auto-synced {synced['created_quizzes']} quizzes & {synced['created_flashcards']} flashcards to /cards.")
    except Exception:
        pass

    do_ingest = job["ingest_graph"] if ingest_graph is None else ingest_graph
    if do_ingest:
        _log_job(job, "Stage 3 (Save): Ingesting propositions into LearnHarness Knowledge Graph…")
        ing = import_markdown_note(saved["path"], markdown, topic=job["label"])
        job["graph_ingest"] = ing
        _log_job(
            job,
            f"Added {ing['propositions_imported']} propositions & {ing['chains_added']} chains.",
        )

    job["stages"]["save"] = "done"
    job["stage"] = "done"
    job["status"] = "done"
    job["updated_at"] = _now_iso()
    return job


async def _run_pipeline_job(
    job_id: str,
    title: str,
    source_path: Path | None,
    raw_text: str | None,
    *,
    is_audio: bool,
    whisper_model: str,
    provider: str,
    model: str = "",
    auto_save: bool,
    rules_override: str = "",
    mode: str = "lecture",
    language: str = "auto",
    task: str = "transcribe",
) -> None:
    job = _JOBS[job_id]
    job["mode"] = mode
    job["language"] = language
    try:
        TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
        # ── Stage 1: Capture / Extract ──
        job["stage"] = "capture"
        job["stages"]["capture"] = "running"
        text = (raw_text or "").strip()

        if source_path is not None:
            if is_audio:
                _log_job(
                    job,
                    f"Stage 1 (Capture): Transcribing audio via faster-whisper ({whisper_model}, lang={language}, task={task})…",
                )
                text = await asyncio.to_thread(
                    _transcribe_audio_file,
                    source_path,
                    whisper_model,
                    language=language,
                    task=task,
                )
                t_file = TRANSCRIPTS_DIR / f"{_slug(title)}.txt"
                t_file.write_text(text, encoding="utf-8")
                job["transcript_path"] = str(t_file.relative_to(STUDY_ROOT).as_posix())
            else:
                _log_job(job, f"Stage 1 (Capture): Extracting text from {source_path.name}…")
                text = await asyncio.to_thread(_extract_source_text, source_path)
                job["transcript_path"] = str(source_path.relative_to(STUDY_ROOT).as_posix())
        elif text:
            t_file = TRANSCRIPTS_DIR / f"{_slug(title)}.txt"
            t_file.write_text(text, encoding="utf-8")
            job["transcript_path"] = str(t_file.relative_to(STUDY_ROOT).as_posix())
            _log_job(job, f"Stage 1 (Capture): Saved transcript ({len(text)} chars).")

        if not text:
            raise RuntimeError("No transcript text extracted.")
        job["transcript_text"] = text
        job["stages"]["capture"] = "done"

        # ── Stage 2: Generate Final Notes using live Rules ──
        job["stage"] = "generate"
        job["stages"]["generate"] = "running"
        _log_job(
            job,
            f"Stage 2 (Generate): Applying Final Note Generation Rules (v{job['rules_version']}) via {provider}{f' / {model}' if model else ''}…",
        )
        md, rules_ver = await _generate_grounded_note_md(
            title, text, provider=provider, model=model, rules_override=rules_override
        )
        if mode == "sermon":
            from backend.learn_harness.sermon_verses import extract_verses, highlight_verses_in_markdown

            verses = extract_verses(text + "\n" + md)
            job["verses"] = verses
            md = highlight_verses_in_markdown(md, verses)
            _log_job(job, f"Sermon Mode: Highlighted {len(verses)} Bible verse reference(s).")
        job["draft_markdown"] = md
        job["rules_version"] = rules_ver
        job["stages"]["generate"] = "done"
        _log_job(job, f"Stage 2 (Generate): Draft ready ({len(md)} chars, rules v{rules_ver}).")

        # ── Stage 3: Save (or pause for Review & Save) ──
        if auto_save:
            _save_job_note(job, md)
        else:
            job["stage"] = "review"
            job["status"] = "ready_to_save"
            _log_job(job, "Stage 3 (Save): Waiting for review & save confirmation.")
    except Exception as exc:
        cur = job.get("stage", "capture")
        if cur in job["stages"]:
            job["stages"][cur] = "error"
        job["stage"] = "error"
        job["status"] = "error"
        job["error"] = str(exc)
        _log_job(job, f"Error: {exc}")


# ── Models ──


class GenerateTextRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=160)
    text: str = Field(..., min_length=10)
    folder: str = "studio"
    provider: str = "auto"
    model: str = ""
    ingest_graph: bool = True
    auto_save: bool = False
    rules_override: str = ""


class SaveJobNoteRequest(BaseModel):
    markdown: str | None = None
    path: str | None = None
    ingest_graph: bool | None = None


class RegenerateJobRequest(BaseModel):
    provider: str | None = None
    model: str | None = None
    rules_override: str = ""
    auto_save: bool = False


class UpdateRulesRequest(BaseModel):
    style_preset: str | None = None
    required_sections: list[str] | None = None
    rules: list[str] | None = None
    add_rules: list[str] | None = None
    remove_rules: list[str] | None = None
    custom_instructions: str | None = None
    change_note: str = ""


class RefineRulesAiRequest(BaseModel):
    instruction: str = Field(..., min_length=3, max_length=1000)
    provider: str = "auto"
    model: str = ""


class LiveCaptionsStartRequest(BaseModel):
    auto_launch: bool = True
    idle_seconds: float = 0.0


# ── Status & Jobs ──


class SaveTranscriptRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=180)
    text: str = Field(default="")


def _safe_transcript_path(name: str) -> Path:
    clean = Path(name).name.strip()
    if not clean or clean in (".", "..") or "/" in name or "\\" in name:
        raise HTTPException(status_code=400, detail="Invalid transcript filename")
    if not clean.lower().endswith((".txt", ".md")):
        clean += ".txt"
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    target = (TRANSCRIPTS_DIR / clean).resolve()
    try:
        target.relative_to(TRANSCRIPTS_DIR.resolve())
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid transcript path")
    return target


@router.get("/transcripts")
def api_list_transcripts():
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    items = []
    for p in TRANSCRIPTS_DIR.iterdir():
        if not p.is_file() or p.suffix.lower() not in (".txt", ".md"):
            continue
        try:
            st = p.stat()
            preview = p.read_text(encoding="utf-8", errors="ignore")[:220].replace("\n", " ").strip()
            items.append({
                "name": p.name,
                "size_bytes": st.st_size,
                "modified_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
                "preview": preview,
            })
        except OSError:
            continue
    items.sort(key=lambda x: x["modified_at"], reverse=True)
    return {"transcripts": items}


@router.get("/transcripts/{name}")
def api_get_transcript(name: str):
    p = _safe_transcript_path(name)
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Transcript not found")
    return {
        "name": p.name,
        "text": p.read_text(encoding="utf-8", errors="ignore"),
        "size_bytes": p.stat().st_size,
    }


@router.post("/transcripts")
def api_save_transcript(body: SaveTranscriptRequest):
    p = _safe_transcript_path(body.name)
    p.write_text(body.text, encoding="utf-8")
    return {"ok": True, "name": p.name, "size_bytes": p.stat().st_size}


@router.delete("/transcripts/{name}")
def api_delete_transcript(name: str):
    p = _safe_transcript_path(name)
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Transcript not found")
    p.unlink()
    return {"ok": True, "deleted": p.name}


@router.get("/status")
def api_studio_status():
    studio_present = _ensure_studio_on_path()
    try:
        import faster_whisper  # noqa: F401

        fw_ok = True
    except ImportError:
        fw_ok = False

    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    transcripts = [
        p.name
        for p in sorted(TRANSCRIPTS_DIR.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True)
        if p.is_file()
    ][:30]
    rules_doc = load_note_rules()
    return {
        "studio_present": studio_present,
        "faster_whisper_available": fw_ok,
        "transcripts_count": len(transcripts),
        "recent_transcripts": transcripts,
        "notes_root": str(NOTES_ROOT),
        "rules_version": rules_doc.get("version", 1),
        "rules_updated_by": rules_doc.get("updated_by", "default"),
    }


@router.get("/jobs")
def api_list_jobs():
    jobs = sorted(_JOBS.values(), key=lambda j: j["created_at"], reverse=True)
    # Trim full transcript_text in list summary to keep payload snappy
    summaries = []
    for j in jobs[:30]:
        copy = dict(j)
        if len(copy.get("transcript_text", "")) > 400:
            copy["transcript_text"] = copy["transcript_text"][:400] + "…"
        summaries.append(copy)
    return {"jobs": summaries}


@router.get("/jobs/{job_id}")
def api_get_job(job_id: str):
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/generate-from-text")
async def api_generate_from_text(body: GenerateTextRequest, bg: BackgroundTasks):
    job = _new_job(
        "text_to_note",
        body.title.strip(),
        folder=body.folder,
        auto_save=body.auto_save,
        ingest_graph=body.ingest_graph,
        provider=body.provider,
        model=body.model,
    )
    bg.add_task(
        _run_pipeline_job,
        job["id"],
        body.title.strip(),
        None,
        body.text,
        is_audio=False,
        whisper_model="small",
        provider=body.provider,
        model=body.model,
        auto_save=body.auto_save,
        rules_override=body.rules_override,
    )
    return job


@router.post("/upload")
async def api_upload_and_generate(
    bg: BackgroundTasks,
    file: UploadFile = File(...),
    title: str = Form(""),
    folder: str = Form("studio"),
    provider: str = Form("auto"),
    model: str = Form(""),
    whisper_model: str = Form("small"),
    mode: str = Form("lecture"),
    language: str = Form("auto"),
    task: str = Form("transcribe"),
    ingest_graph: bool = Form(True),
    auto_save: bool = Form(False),
    rules_override: str = Form(""),
):
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    orig = Path(file.filename or "upload.txt")
    suffix = orig.suffix.lower()
    note_title = title.strip() or orig.stem.replace("_", " ").replace("-", " ")
    dest = TRANSCRIPTS_DIR / f"{_slug(note_title)}_{uuid.uuid4().hex[:6]}{suffix}"
    data = await file.read()
    dest.write_bytes(data)

    is_audio = suffix in (".mp3", ".wav", ".m4a", ".ogg", ".flac", ".webm", ".mp4", ".mkv", ".mov")
    job = _new_job(
        "audio_to_note" if is_audio else "file_to_note",
        note_title,
        folder="sermons" if mode == "sermon" and folder == "studio" else folder,
        auto_save=auto_save,
        ingest_graph=ingest_graph,
        provider=provider,
        model=model,
    )
    bg.add_task(
        _run_pipeline_job,
        job["id"],
        note_title,
        dest,
        None,
        is_audio=is_audio,
        whisper_model=whisper_model,
        provider=provider,
        model=model,
        auto_save=auto_save,
        rules_override=rules_override,
        mode=mode,
        language=language,
        task=task,
    )
    return job


class ExtractVersesRequest(BaseModel):
    text: str = Field(..., min_length=1)


@router.post("/extract-verses")
def api_extract_verses(body: ExtractVersesRequest):
    from backend.learn_harness.sermon_verses import extract_verses, highlight_verses_in_markdown

    verses = extract_verses(body.text)
    return {"verses": verses, "highlighted_markdown": highlight_verses_in_markdown(body.text, verses)}


@router.post("/jobs/{job_id}/regenerate")
async def api_regenerate_job_notes(job_id: str, body: RegenerateJobRequest, bg: BackgroundTasks):
    """Re-run Stage 2 (Generate Notes) on a captured transcript using the latest rules & chosen model."""
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    if not job.get("transcript_text"):
        raise HTTPException(status_code=400, detail="Job has no captured transcript yet")

    job["status"] = "running"
    job["stage"] = "generate"
    job["stages"]["generate"] = "running"
    job["stages"]["save"] = "pending"
    job["error"] = None
    if body.provider:
        job["provider"] = body.provider
    if body.model is not None:
        job["model"] = body.model.strip()
    rules_doc = load_note_rules()
    job["rules_version"] = rules_doc.get("version", 1)

    async def _regen():
        try:
            chosen_prov = body.provider or job.get("provider", "auto")
            chosen_model = body.model.strip() if body.model is not None else job.get("model", "")
            _log_job(
                job,
                f"Stage 2 (Regenerate): Applying Final Note Generation Rules v{job['rules_version']} via {chosen_prov}{f' / {chosen_model}' if chosen_model else ''}…",
            )
            md, ver = await _generate_grounded_note_md(
                job["label"],
                job["transcript_text"],
                provider=chosen_prov,
                model=chosen_model,
                rules_override=body.rules_override,
            )
            job["draft_markdown"] = md
            job["rules_version"] = ver
            job["stages"]["generate"] = "done"
            if body.auto_save:
                _save_job_note(job, md)
            else:
                job["stage"] = "review"
                job["status"] = "ready_to_save"
                _log_job(job, f"Stage 2 (Regenerate): New draft ready (rules v{ver}).")
        except Exception as exc:
            job["stages"]["generate"] = "error"
            job["stage"] = "error"
            job["status"] = "error"
            job["error"] = str(exc)

    bg.add_task(_regen)
    return job


@router.post("/jobs/{job_id}/save")
def api_save_job_note(job_id: str, body: SaveJobNoteRequest):
    """Stage 3: Save reviewed/edited final notes into data/notes/ + optional Knowledge Graph ingest."""
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    md = (body.markdown if body.markdown is not None else job.get("draft_markdown", "")).strip()
    if not md:
        raise HTTPException(status_code=400, detail="No generated note markdown to save")
    return _save_job_note(job, md, rel_path=body.path, ingest_graph=body.ingest_graph)


# ── Final Note Generation Rules (User + AI/Agent Updatable) ──


@router.get("/rules")
def api_get_note_rules():
    return load_note_rules()


@router.put("/rules")
def api_put_note_rules(body: UpdateRulesRequest):
    return update_note_rules(
        style_preset=body.style_preset,
        required_sections=body.required_sections,
        rules=body.rules,
        add_rules=body.add_rules,
        remove_rules=body.remove_rules,
        custom_instructions=body.custom_instructions,
        updated_by="user",
        change_note=body.change_note or "Updated from Studio UI",
    )


@router.post("/rules/reset")
def api_reset_note_rules():
    return reset_note_rules()


@router.post("/rules/refine")
async def api_refine_note_rules_with_ai(body: RefineRulesAiRequest):
    """Let the AI update Final Note Generation Rules from a natural-language instruction."""
    current = load_note_rules()
    messages = [
        {
            "role": "system",
            "content": (
                "You update a JSON specification of 'Final Note Generation Rules' for CALT Focus.\n"
                "Return ONLY valid JSON (no markdown fences) with keys:\n"
                '{"style_preset": string, "required_sections": [string], "rules": [string], "custom_instructions": string, "change_note": string}\n'
                "Preserve useful existing rules unless the user explicitly asks to remove or replace them."
            ),
        },
        {
            "role": "user",
            "content": (
                f"Current rules JSON:\n{json.dumps({k: current[k] for k in ('style_preset', 'required_sections', 'rules', 'custom_instructions')}, indent=2)}\n\n"
                f"User instruction to update the rules:\n{body.instruction.strip()}"
            ),
        },
    ]
    chunks: list[str] = []
    try:
        async for delta in stream_chat(
            messages, provider=body.provider, model=body.model, temperature=0.2
        ):
            chunks.append(delta)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    raw = "".join(chunks).strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        parsed = json.loads(raw)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI returned invalid JSON: {exc}")

    return update_note_rules(
        style_preset=parsed.get("style_preset"),
        required_sections=parsed.get("required_sections"),
        rules=parsed.get("rules"),
        custom_instructions=parsed.get("custom_instructions"),
        updated_by="ai",
        change_note=str(parsed.get("change_note") or f"AI refined: {body.instruction[:120]}"),
    )


# ── Windows Live Captions Capture (from transcript-notes-studio / backend.transcripts.live_captions) ──


@router.get("/live-captions/status")
def api_live_captions_status():
    is_win = platform.system() == "Windows"
    pid = None
    deps_ok = False
    hint = "Windows 11 required for Live Captions."
    if is_win:
        try:
            from backend.transcripts.live_captions import find_live_captions_pid

            pid = find_live_captions_pid()
            deps_ok = True
            hint = (
                f"Windows Live Captions running (pid {pid})."
                if pid
                else "Windows Live Captions not open yet — Start Capture will launch it (or press Win+Ctrl+L)."
            )
        except Exception as exc:
            hint = f"Live Captions backend unavailable: {exc}"

    with _LC_LOCK:
        scraper = _LC_STATE.get("scraper")
        live_segs = list(getattr(scraper, "segments", [])) if scraper else []
        buf_segs = list(_LC_STATE.get("buffer_segments") or [])
        segs = buf_segs + live_segs
        preview = "\n".join(segs[-12:]) if segs else (_LC_STATE.get("last_text") or "")[-1200:]
        return {
            "windows": is_win,
            "deps_ok": deps_ok,
            "live_captions_pid": pid,
            "hint": hint,
            "running": bool(_LC_STATE["running"]),
            "paused": bool(_LC_STATE.get("paused")),
            "segment_count": len(segs),
            "preview": preview,
            "last_saved_path": _LC_STATE.get("last_saved_path"),
            "error": _LC_STATE.get("error"),
        }


def _launch_lc_worker(auto_launch: bool, idle_seconds: float | None) -> None:
    """Must be called with _LC_LOCK held."""
    try:
        from backend.transcripts.live_captions import (
            LiveCaptionsScraper,
            find_live_captions_pid,
            launch_live_captions,
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Live Captions engine unavailable: {exc}")

    if auto_launch and not find_live_captions_pid():
        try:
            launch_live_captions()
        except Exception:
            pass

    stop_ev = threading.Event()
    scraper = LiveCaptionsScraper()
    _LC_STATE["running"] = True
    _LC_STATE["paused"] = False
    _LC_STATE["scraper"] = scraper
    _LC_STATE["stop_event"] = stop_ev
    _LC_STATE["started_at"] = _now_iso()
    _LC_STATE["error"] = None

    def _worker():
        try:
            idle = idle_seconds if idle_seconds and idle_seconds > 0 else None
            scraper.run(idle_seconds=idle, stop_event=stop_ev)
        except Exception as exc:
            with _LC_LOCK:
                _LC_STATE["error"] = str(exc)
        finally:
            with _LC_LOCK:
                _LC_STATE["running"] = False

    t = threading.Thread(target=_worker, name="calt-live-captions", daemon=True)
    _LC_STATE["thread"] = t
    t.start()


@router.post("/live-captions/start")
def api_live_captions_start(body: LiveCaptionsStartRequest):
    if platform.system() != "Windows":
        raise HTTPException(status_code=400, detail="Live Captions capture requires Windows 11.")

    with _LC_LOCK:
        if _LC_STATE["running"]:
            return {"ok": True, "running": True, "paused": False, "message": "Live Captions capture already running."}
        _LC_STATE["buffer_segments"] = []
        _launch_lc_worker(body.auto_launch, body.idle_seconds)

    return {"ok": True, "running": True, "paused": False, "message": "Live Captions capture started."}


@router.post("/live-captions/pause")
def api_live_captions_pause():
    with _LC_LOCK:
        stop_ev = _LC_STATE.get("stop_event")
        thread = _LC_STATE.get("thread")
        scraper = _LC_STATE.get("scraper")
        if stop_ev:
            stop_ev.set()

    if thread and thread.is_alive():
        thread.join(timeout=4.0)

    with _LC_LOCK:
        if scraper is not None:
            new_segs = list(getattr(scraper, "segments", []))
            if new_segs:
                _LC_STATE["buffer_segments"] = list(_LC_STATE.get("buffer_segments") or []) + new_segs
        _LC_STATE["scraper"] = None
        _LC_STATE["stop_event"] = None
        _LC_STATE["thread"] = None
        _LC_STATE["running"] = False
        _LC_STATE["paused"] = True
        segs = list(_LC_STATE.get("buffer_segments") or [])
        preview = "\n".join(segs[-12:])

    return {
        "ok": True,
        "running": False,
        "paused": True,
        "segment_count": len(segs),
        "preview": preview,
    }


@router.post("/live-captions/resume")
def api_live_captions_resume(body: LiveCaptionsStartRequest | None = None):
    if platform.system() != "Windows":
        raise HTTPException(status_code=400, detail="Live Captions capture requires Windows 11.")

    req = body or LiveCaptionsStartRequest()
    with _LC_LOCK:
        if _LC_STATE["running"]:
            return {"ok": True, "running": True, "paused": False, "message": "Live Captions capture already running."}
        _launch_lc_worker(req.auto_launch, req.idle_seconds)

    return {"ok": True, "running": True, "paused": False, "message": "Live Captions capture resumed."}


@router.post("/live-captions/stop")
def api_live_captions_stop():
    with _LC_LOCK:
        stop_ev = _LC_STATE.get("stop_event")
        thread = _LC_STATE.get("thread")
        scraper = _LC_STATE.get("scraper")
        if stop_ev:
            stop_ev.set()

    if thread and thread.is_alive():
        thread.join(timeout=4.0)

    with _LC_LOCK:
        buf_segs = list(_LC_STATE.get("buffer_segments") or [])
        live_segs = list(getattr(scraper, "segments", [])) if scraper is not None else []
        segs = buf_segs + live_segs
        text = "\n".join(segs).strip()
        saved_rel = None
        if text:
            TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
            out_path = TRANSCRIPTS_DIR / f"live_captions_{stamp}.txt"
            out_path.write_text(text, encoding="utf-8")
            saved_rel = str(out_path.relative_to(STUDY_ROOT).as_posix())

        _LC_STATE["running"] = False
        _LC_STATE["paused"] = False
        _LC_STATE["buffer_segments"] = []
        _LC_STATE["scraper"] = None
        _LC_STATE["stop_event"] = None
        _LC_STATE["thread"] = None
        _LC_STATE["last_text"] = text
        _LC_STATE["last_saved_path"] = saved_rel

    return {
        "ok": True,
        "running": False,
        "transcript_path": saved_rel,
        "text": text,
        "chars": len(text),
    }
