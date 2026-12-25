"""FastAPI router for CALT LearnHarness (/api/learn/*)."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.learn_harness.agents import (
    apply_structured_blocks,
    build_chat_messages,
    build_side_question_messages,
)
from backend.learn_harness.graph import (
    add_reasoning_chain,
    build_constellation,
    build_graph_map,
    delete_proposition,
    import_markdown_note,
    index_all_to_graph,
    query_graph,
    upsert_proposition,
)
from backend.learn_harness.providers import list_providers, resolve_provider, stream_chat
from backend.learn_harness.store import (
    create_session,
    delete_session,
    export_session_markdown,
    get_session,
    list_note_folders,
    list_notes_tree,
    list_sessions,
    read_note_file,
    save_session,
    write_note_file,
)
from backend.learn_harness.tools import tool_verify_math_answer

router = APIRouter(prefix="/api/learn", tags=["learn-harness"])


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sse(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


# ── Models ──


class CreateSessionRequest(BaseModel):
    topic: str = Field(..., min_length=1, max_length=200)
    title: str | None = None
    phase: str = "probe"
    provider: str = "auto"
    model: str = ""
    attached_notes: list[str] = Field(default_factory=list)
    attached_files: list[str] = Field(default_factory=list)
    scope_folder: str = ""


class PatchSessionRequest(BaseModel):
    title: str | None = None
    phase: str | None = None
    provider: str | None = None
    model: str | None = None
    attached_notes: list[str] | None = None
    attached_files: list[str] | None = None


class TurnRequest(BaseModel):
    message: str = Field(..., min_length=1)
    think_out_loud: str = ""
    confidence: int | None = Field(default=None, ge=1, le=5)
    calibration: str | None = None
    check_answered: bool = False
    provider: str | None = None
    model: str | None = None


class SideChatRequest(BaseModel):
    selected_text: str = Field(..., min_length=1)
    question: str = Field(..., min_length=1)


class VerifyCanvasRequest(BaseModel):
    expected_answer: str
    user_answer: str = ""
    canvas_image: str | None = None
    paths_json: str | None = None


class PropositionUpsertRequest(BaseModel):
    statement: str = Field(..., min_length=2)
    topic: str = "General"
    status: str = "probed"
    confidence: float = 0.6
    mastery: float = 0.5
    source_session_id: str | None = None
    source_note: str | None = None


class ChainRequest(BaseModel):
    premise_ids: list[str]
    claim_id: str
    explanation: str = ""


class ImportNoteRequest(BaseModel):
    path: str
    topic: str | None = None


class NoteWriteRequest(BaseModel):
    path: str
    content: str
    mode: str = "overwrite"


# ── Providers ──


@router.get("/providers")
def api_list_providers():
    providers = list_providers()
    active_id, active_model = resolve_provider("auto")
    return {"providers": providers, "active": {"provider": active_id, "model": active_model}}


# ── Sessions ──


@router.get("/sessions")
def api_list_sessions():
    return {"sessions": list_sessions()}


@router.post("/sessions")
def api_create_session(body: CreateSessionRequest):
    rec = create_session(
        body.topic,
        title=body.title,
        phase=body.phase,
        provider=body.provider,
        model=body.model,
        attached_notes=body.attached_notes,
        attached_files=body.attached_files,
        scope_folder=body.scope_folder,
    )
    return rec


@router.get("/notes/folders")
def api_note_folders():
    return {"folders": list_note_folders()}


@router.get("/sessions/{session_id}")
def api_get_session(session_id: str):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")
    return rec


@router.patch("/sessions/{session_id}")
def api_patch_session(session_id: str, body: PatchSessionRequest):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")
    if body.title is not None:
        rec["title"] = body.title.strip()[:120]
    if body.phase in ("probe", "teach", "practice"):
        rec["phase"] = body.phase
    if body.provider is not None:
        rec["provider"] = body.provider
    if body.model is not None:
        rec["model"] = body.model
    if body.attached_notes is not None:
        rec["attached_notes"] = body.attached_notes
    if body.attached_files is not None:
        rec["attached_files"] = body.attached_files
    return save_session(rec)


@router.delete("/sessions/{session_id}")
def api_delete_session(session_id: str):
    if not delete_session(session_id):
        raise HTTPException(status_code=404, detail="Session not found")
    return {"ok": True}


@router.get("/sessions/{session_id}/export")
def api_export_session(session_id: str):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")
    slug = "".join(c if c.isalnum() or c in "-_" else "_" for c in (rec.get("topic") or rec["id"]))[:48].strip("_") or rec["id"]
    return {
        "filename": f"learnharness_{slug}.md",
        "markdown": export_session_markdown(rec),
    }


# ── Streaming Turn (SSE) ──


@router.post("/sessions/{session_id}/turn")
async def api_session_turn(session_id: str, body: TurnRequest):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")

    provider = body.provider or rec.get("provider") or "auto"
    model = body.model if body.model is not None else rec.get("model", "")
    messages = build_chat_messages(
        rec,
        body.message,
        body.think_out_loud,
        confidence=body.confidence,
        calibration=body.calibration,
    )

    if body.check_answered:
        rec["active_check"] = None

    cal_stats = rec.setdefault(
        "calibration_stats",
        {
            "total_rated": 0,
            "overconfident_misses": 0,
            "underconfident_hits": 0,
            "well_calibrated": 0,
        },
    )
    if body.confidence is not None:
        cal_stats["total_rated"] = int(cal_stats.get("total_rated", 0)) + 1
        cal_norm = (body.calibration or "").strip().lower()
        if "overconfident" in cal_norm:
            cal_stats["overconfident_misses"] = int(cal_stats.get("overconfident_misses", 0)) + 1
        elif "fragile" in cal_norm or "underconfident" in cal_norm:
            cal_stats["underconfident_hits"] = int(cal_stats.get("underconfident_hits", 0)) + 1
        elif "calibrated" in cal_norm:
            cal_stats["well_calibrated"] = int(cal_stats.get("well_calibrated", 0)) + 1

    user_turn = {
        "id": f"t_{uuid.uuid4().hex[:8]}",
        "role": "user",
        "phase": rec.get("phase", "probe"),
        "content": body.message.strip(),
        "think_out_loud": body.think_out_loud.strip(),
        "confidence": body.confidence,
        "calibration": body.calibration,
        "ts": _now_iso(),
    }
    rec["turns"].append(user_turn)
    save_session(rec)

    async def event_stream():
        chunks: list[str] = []
        try:
            async for delta in stream_chat(messages, provider=provider, model=model):
                chunks.append(delta)
                yield _sse("delta", {"text": delta})

            raw_reply = "".join(chunks)
            clean_text, actions, tool_results = apply_structured_blocks(rec, raw_reply)
            assistant_turn = {
                "id": f"t_{uuid.uuid4().hex[:8]}",
                "role": "assistant",
                "phase": rec.get("phase", "probe"),
                "content": clean_text,
                "actions": actions,
                "tool_results": tool_results,
                "ts": _now_iso(),
            }
            rec["turns"].append(assistant_turn)
            rec.setdefault("usage", {"turns": 0, "approx_chars": 0})
            rec["usage"]["turns"] += 1
            rec["usage"]["approx_chars"] += len(body.message) + len(raw_reply)
            save_session(rec)

            for act in actions:
                yield _sse("action", act)
            for tr in tool_results:
                yield _sse("tool_result", tr)
            yield _sse(
                "turn_done",
                {
                    "turn": assistant_turn,
                    "phase": rec["phase"],
                    "plan_mermaid": rec.get("plan_mermaid", ""),
                    "plan_steps": rec.get("plan_steps", []),
                    "active_problem": rec.get("active_problem"),
                    "active_check": rec.get("active_check"),
                    "calibration_stats": rec.get("calibration_stats"),
                    "generated_notes": rec.get("generated_notes", []),
                },
            )
        except Exception as exc:
            yield _sse("error", {"detail": str(exc)})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── Non-blocking Side Questions ──


@router.post("/sessions/{session_id}/side-chat")
async def api_side_chat(session_id: str, body: SideChatRequest):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")

    messages = build_side_question_messages(rec, body.selected_text, body.question)
    chunks: list[str] = []
    try:
        async for delta in stream_chat(
            messages, provider=rec.get("provider", "auto"), model=rec.get("model", "")
        ):
            chunks.append(delta)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    entry = {
        "id": f"sq_{uuid.uuid4().hex[:8]}",
        "selected_text": body.selected_text.strip()[:400],
        "question": body.question.strip(),
        "answer": "".join(chunks).strip(),
        "ts": _now_iso(),
    }
    rec.setdefault("side_threads", []).append(entry)
    save_session(rec)
    return entry


# ── Math Canvas OCR + SymPy Verification ──


@router.post("/sessions/{session_id}/verify-canvas")
def api_verify_canvas(session_id: str, body: VerifyCanvasRequest):
    rec = get_session(session_id)
    if not rec:
        raise HTTPException(status_code=404, detail="Session not found")
    return tool_verify_math_answer(
        body.expected_answer,
        user_answer=body.user_answer,
        canvas_image=body.canvas_image,
        paths_json=body.paths_json,
    )


# ── Persistent Knowledge Graph ──


@router.get("/graph")
def api_get_graph(
    q: str = Query(default=""),
    topic: str = Query(default=""),
    status: str = Query(default=""),
    source_kind: str = Query(default=""),
    limit: int = Query(default=60, ge=1, le=200),
):
    return query_graph(query=q, topic=topic, status=status, source_kind=source_kind, limit=limit)


@router.post("/graph/index-all")
def api_index_all_graph():
    return index_all_to_graph()


@router.get("/graph/map")
def api_graph_map(limit: int = Query(default=25, ge=5, le=80)):
    return build_graph_map(limit_edges=limit)


@router.get("/graph/constellation")
def api_graph_constellation():
    return build_constellation()


@router.post("/graph/proposition")
def api_upsert_proposition(body: PropositionUpsertRequest):
    return upsert_proposition(
        body.statement,
        topic=body.topic,
        status=body.status,
        confidence=body.confidence,
        mastery=body.mastery,
        source_session_id=body.source_session_id,
        source_note=body.source_note,
    )


@router.post("/graph/chain")
def api_add_chain(body: ChainRequest):
    try:
        return add_reasoning_chain(body.premise_ids, body.claim_id, body.explanation)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/graph/import-note")
def api_import_note_to_graph(body: ImportNoteRequest):
    try:
        note = read_note_file(body.path)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Note not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return import_markdown_note(note["path"], note["content"], topic=body.topic)


@router.delete("/graph/proposition/{prop_id}")
def api_delete_proposition(prop_id: str):
    if not delete_proposition(prop_id):
        raise HTTPException(status_code=404, detail="Proposition not found")
    return {"ok": True}


# ── Unified data/notes/ endpoints (shared with FocusNotesPage & Phone Hub) ──


@router.get("/notes/tree")
def api_notes_tree():
    return {"tree": list_notes_tree()}


@router.get("/notes/file")
def api_notes_read(path: str = Query(...)):
    try:
        return read_note_file(path)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Note not found")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/notes/file")
def api_notes_write(body: NoteWriteRequest):
    try:
        res = write_note_file(body.path, body.content, mode=body.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    # Auto-index newly saved/updated note into Knowledge Graph, FSRS cards, and RAG
    try:
        rel = res["path"]
        if not rel.lower().startswith("rules/") and rel.lower().endswith((".md", ".markdown")):
            import_markdown_note(rel, body.content)
            from backend.learn_harness.srs_cards import srs_store
            from backend.learn_harness.rag import NOTES_DIR as RAG_NOTES_DIR, notes_rag

            srs_store.sync_note_to_srs(rel, body.content)
            notes_rag.index_file(RAG_NOTES_DIR / rel, RAG_NOTES_DIR)
    except Exception:
        pass
    return res


# ── Offline Multimodal Notes & Math RAG ──


@router.get("/rag/search")
def api_rag_search(
    q: str = Query(..., min_length=1),
    limit: int = Query(8, ge=1, le=25),
    tag: str = Query(default=""),
):
    from backend.learn_harness.rag import notes_rag

    return notes_rag.search(q, limit=limit, tag=tag or None)


@router.post("/rag/reindex")
def api_rag_reindex():
    from backend.learn_harness.rag import notes_rag

    return notes_rag.reindex_all()


@router.get("/rag/tags")
def api_rag_tags():
    from backend.learn_harness.rag import notes_rag

    return {"tags": notes_rag.list_tags()}


@router.get("/rag/files")
def api_rag_files():
    from backend.learn_harness.rag import notes_rag

    return {"files": notes_rag.list_files()}


# ── Vector-Backed Spaced Repetition (Flashcards & Quiz Questions) ──


class CreateSrsCardRequest(BaseModel):
    kind: str = "flashcard"  # "flashcard" | "quiz"
    front: str = Field(..., min_length=1)
    back: str = Field(..., min_length=1)
    options: list[str] = Field(default_factory=list)
    answer_index: int = 0
    hint: str = ""
    tags: list[str] = Field(default_factory=list)
    source_note: str = ""
    source_snippet: str = ""
    dedupe: bool = False


class GenerateSrsRequest(BaseModel):
    tag: str = ""
    note_path: str = ""
    topic: str = ""
    kind: str = "mixed"  # "mixed" | "flashcard" | "quiz"
    count: int = Field(default=6, ge=1, le=20)


class ReviewSrsRequest(BaseModel):
    rating: str | None = None  # "again" | "hard" | "good" | "easy"
    selected_option: int | None = None


class SrsPrefsPatch(BaseModel):
    streak_goal: str | None = None
    daily_card_target: int | None = None
    time_per_question_sec: int | None = None
    notify_srs: bool | None = None
    notify_streak: bool | None = None
    notify_challenge: bool | None = None
    preferred_time: str | None = None
    soft_block_weave: bool | None = None
    soft_block_max_cards: int | None = None


@router.get("/srs/prefs")
def api_srs_get_prefs():
    from backend.learn_harness.srs_cards import srs_store

    return srs_store.get_prefs()


@router.put("/srs/prefs")
def api_srs_put_prefs(body: SrsPrefsPatch):
    from backend.learn_harness.srs_cards import srs_store

    return srs_store.update_prefs(body.model_dump(exclude_none=True))


@router.get("/srs/stats")
def api_srs_stats():
    from backend.learn_harness.srs_cards import srs_store

    return srs_store.get_stats()


@router.get("/srs/tags")
def api_srs_tags():
    from backend.learn_harness.srs_cards import srs_store

    return {"tags": srs_store.list_tags_with_counts()}


@router.get("/srs/due")
def api_srs_due(
    tag: str = Query(default=""),
    kind: str = Query(default=""),
    source_note: str = Query(default=""),
    limit: int = Query(default=25, ge=1, le=100),
):
    from backend.learn_harness.srs_cards import srs_store

    cards = srs_store.list_cards(
        tag=tag or None,
        kind=kind or None,
        source_note=source_note or None,
        due_only=True,
        limit=limit,
    )
    return {"cards": cards, "count": len(cards)}


@router.get("/srs/cards")
def api_srs_cards(
    tag: str = Query(default=""),
    kind: str = Query(default=""),
    source_note: str = Query(default=""),
    q: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=300),
):
    from backend.learn_harness.srs_cards import srs_store

    cards = srs_store.list_cards(
        tag=tag or None,
        kind=kind or None,
        source_note=source_note or None,
        q=q or None,
        due_only=False,
        limit=limit,
    )
    return {"cards": cards, "count": len(cards)}


@router.post("/srs/cards")
def api_srs_create_card(body: CreateSrsCardRequest):
    from backend.learn_harness.srs_cards import srs_store

    try:
        card = srs_store.create_card(
            kind=body.kind,
            front=body.front,
            back=body.back,
            options=body.options,
            answer_index=body.answer_index,
            hint=body.hint,
            tags=body.tags,
            source_note=body.source_note,
            source_snippet=body.source_snippet,
            dedupe=body.dedupe,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if card is None:
        return {"duplicate": True, "card": None}
    return {"duplicate": False, "card": card}


@router.delete("/srs/cards/{card_id}")
def api_srs_delete_card(card_id: str):
    from backend.learn_harness.srs_cards import srs_store

    if not srs_store.delete_card(card_id):
        raise HTTPException(status_code=404, detail="Card not found")
    return {"ok": True}


@router.post("/srs/generate")
async def api_srs_generate(body: GenerateSrsRequest):
    from backend.learn_harness.srs_cards import generate_cards_from_rag, srs_store

    return await generate_cards_from_rag(
        srs_store,
        tag=body.tag,
        note_path=body.note_path,
        topic=body.topic,
        kind=body.kind,
        count=body.count,
    )


class SyncNoteSrsRequest(BaseModel):
    path: str = ""


class SyncMathSrsRequest(BaseModel):
    topic: str = ""
    limit: int = Field(default=15, ge=1, le=60)


@router.post("/srs/sync-note")
def api_srs_sync_note(body: SyncNoteSrsRequest):
    from backend.learn_harness.srs_cards import srs_store, sync_note_to_srs

    return sync_note_to_srs(srs_store, body.path)


@router.post("/srs/sync-math")
def api_srs_sync_math(body: SyncMathSrsRequest):
    from backend.learn_harness.srs_cards import srs_store, sync_math_bank_to_srs

    return sync_math_bank_to_srs(srs_store, topic=body.topic, limit=body.limit)


@router.post("/srs/review/{card_id}")
def api_srs_review(card_id: str, body: ReviewSrsRequest):
    from backend.learn_harness.srs_cards import srs_store

    try:
        return srs_store.review_card(
            card_id,
            rating=body.rating,
            selected_option=body.selected_option,
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Card not found")
