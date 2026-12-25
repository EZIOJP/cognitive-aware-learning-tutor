import io
import json
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from backend.core.auth import get_current_user, require_admin
from backend.db.session import get_db
from backend.math.skills import list_nodes_with_status, next_available_node
from backend.math.schemas import MathImportBundle, MathImportResult
from backend.math.services.import_questions import parse_import_payload, upsert_questions
from backend.math.services.randomizer import pick_from_bank
from backend.models import MathQuestion, User

router = APIRouter(prefix="/api/math", tags=["math"])


@router.get("/skills")
def math_skills(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Layer skill catalog with lock/progress status for the current user."""
    nodes = list_nodes_with_status(db, user_id=user.id)
    nxt = next_available_node(db, user_id=user.id)
    return {
        "nodes": nodes,
        "next_node_id": nxt["id"] if nxt else None,
    }


@router.post("/questions/import/json", response_model=MathImportResult)
def import_questions_json(
    body: dict[str, Any],
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Import question bank (draft format — see docs/MATH_QUESTION_IMPORT.md)."""
    items, parse_errors = parse_import_payload(body)
    if not items:
        raise HTTPException(status_code=400, detail=parse_errors or ["No valid questions"])
    result = upsert_questions(db, items, default_source=body.get("source") if isinstance(body, dict) else None)
    result.errors = parse_errors + result.errors
    return result


@router.post("/questions/import/file", response_model=MathImportResult)
async def import_questions_file(
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    raw = await file.read()
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=400, detail=f"Invalid JSON file: {e}") from e
    items, parse_errors = parse_import_payload(data)
    if not items:
        raise HTTPException(status_code=400, detail=parse_errors or ["No valid questions"])
    default_source = data.get("source") if isinstance(data, dict) else "file_import"
    result = upsert_questions(db, items, default_source=default_source)
    result.errors = parse_errors + result.errors
    return result


@router.post("/questions/import/preview")
def preview_import(
    body: dict[str, Any],
    _user: User = Depends(get_current_user),
):
    """Validate import without writing — use while finalizing file format."""
    items, errors = parse_import_payload(body)
    preview = [
        {
            "topic": i.topic,
            "prompt": (i.prompt or "")[:120],
            "expected_answer": i.expected_answer,
            "external_id": i.external_id,
        }
        for i in items[:20]
    ]
    return {
        "valid_count": len(items),
        "preview": preview,
        "errors": errors,
        "truncated": len(items) > 20,
    }


@router.get("/questions/export/json")
def export_questions_json(
    topic: str | None = None,
    include_inactive: bool = False,
    db: Session = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    q = db.query(MathQuestion)
    if not include_inactive:
        q = q.filter(MathQuestion.is_active == True)
    if topic:
        q = q.filter(MathQuestion.topic == topic)
    rows = q.order_by(MathQuestion.topic, MathQuestion.id).all()
    questions = [
        {
            "external_id": r.external_id,
            "topic": r.topic,
            "prompt": r.prompt,
            "expected_answer": r.expected_answer,
            "explanation": r.explanation,
            "latex": r.latex,
            "difficulty": r.difficulty,
            "answer_format": r.answer_format,
            "tags": json.loads(r.tags_json or "[]"),
            "metadata": json.loads(r.metadata_json or "{}"),
            "source": r.source,
            "is_active": r.is_active,
        }
        for r in rows
    ]
    return {
        "format_version": 1,
        "topic": topic,
        "questions": questions,
    }


@router.get("/questions/topics")
def list_question_topics(
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    from sqlalchemy import func

    rows = (
        db.query(MathQuestion.topic, func.count(MathQuestion.id))
        .filter(MathQuestion.is_active == True)
        .group_by(MathQuestion.topic)
        .order_by(MathQuestion.topic)
        .all()
    )
    return {"topics": [{"topic": t, "count": int(c)} for t, c in rows]}


@router.get("/questions")
def list_questions(
    topic: str | None = None,
    search: str | None = None,
    source: str | None = None,
    limit: int = Query(50, le=500),
    offset: int = 0,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    q = db.query(MathQuestion).filter(MathQuestion.is_active == True)
    if topic:
        q = q.filter(MathQuestion.topic == topic)
    if source:
        q = q.filter(MathQuestion.source == source)
    if search and search.strip():
        needle = f"%{search.strip()}%"
        q = q.filter(
            MathQuestion.prompt.ilike(needle)
            | MathQuestion.topic.ilike(needle)
            | MathQuestion.explanation.ilike(needle)
        )
    total = q.count()
    rows = q.order_by(MathQuestion.id.desc()).offset(offset).limit(limit).all()
    return {
        "questions": [
            {
                "id": r.id,
                "topic": r.topic,
                "prompt": r.prompt,
                "expected_answer": r.expected_answer,
                "explanation": r.explanation,
                "latex": r.latex,
                "difficulty": r.difficulty,
                "answer_format": r.answer_format,
                "tags": json.loads(r.tags_json or "[]"),
                "source": r.source,
                "external_id": r.external_id,
            }
            for r in rows
        ],
        "pagination": {"total": total, "offset": offset, "limit": limit},
    }


class CustomQuestionIn(BaseModel):
    topic: str = Field(..., min_length=1, max_length=120)
    prompt: str = Field(..., min_length=1)
    expected_answer: str = ""
    explanation: str | None = None
    latex: str | None = None
    difficulty: int = Field(default=1, ge=1, le=5)
    answer_format: str = "symbolic"
    tags: list[str] = Field(default_factory=list)
    source: str = "custom"


def _append_custom_bank_json(row: MathQuestion) -> None:
    """Mirror custom/agent-authored questions to data/questions/math/custom/custom_bank.json."""
    from pathlib import Path

    root = Path(__file__).resolve().parents[2] / "data" / "questions" / "math" / "custom"
    root.mkdir(parents=True, exist_ok=True)
    bank_file = root / "custom_bank.json"
    existing: dict[str, Any] = {"format_version": 1, "source": "custom", "questions": []}
    if bank_file.exists():
        try:
            loaded = json.loads(bank_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict) and isinstance(loaded.get("questions"), list):
                existing = loaded
        except Exception:
            pass
    entry = {
        "external_id": row.external_id or f"custom-{row.id}",
        "topic": row.topic,
        "prompt": row.prompt,
        "expected_answer": row.expected_answer,
        "explanation": row.explanation,
        "latex": row.latex,
        "difficulty": row.difficulty,
        "answer_format": row.answer_format,
        "tags": json.loads(row.tags_json or "[]"),
        "source": row.source or "custom",
    }
    qs = [q for q in existing["questions"] if q.get("external_id") != entry["external_id"]]
    qs.append(entry)
    existing["questions"] = qs
    bank_file.write_text(json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8")


@router.post("/questions")
def create_custom_question(
    body: CustomQuestionIn,
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Create a custom math question in the DB and mirror it to data/questions/math/custom/."""
    import uuid

    ext_id = f"custom-{uuid.uuid4().hex[:10]}"
    row = MathQuestion(
        external_id=ext_id,
        topic=body.topic.strip(),
        prompt=body.prompt.strip(),
        expected_answer=(body.expected_answer or "").strip(),
        explanation=(body.explanation or "").strip() or None,
        latex=(body.latex or "").strip() or None,
        difficulty=body.difficulty,
        answer_format=body.answer_format or "symbolic",
        tags_json=json.dumps(body.tags),
        metadata_json="{}",
        source=body.source or "custom",
        is_active=True,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    try:
        _append_custom_bank_json(row)
    except Exception:
        pass
    return {
        "question": {
            "id": row.id,
            "external_id": row.external_id,
            "topic": row.topic,
            "prompt": row.prompt,
            "expected_answer": row.expected_answer,
            "explanation": row.explanation,
            "latex": row.latex,
            "difficulty": row.difficulty,
            "answer_format": row.answer_format,
            "tags": body.tags,
            "source": row.source,
        }
    }


@router.put("/questions/{question_id}")
def update_custom_question(
    question_id: int,
    body: CustomQuestionIn,
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    row = db.get(MathQuestion, question_id)
    if not row or not row.is_active:
        raise HTTPException(status_code=404, detail="Question not found")
    row.topic = body.topic.strip()
    row.prompt = body.prompt.strip()
    row.expected_answer = (body.expected_answer or "").strip()
    row.explanation = (body.explanation or "").strip() or None
    row.latex = (body.latex or "").strip() or None
    row.difficulty = body.difficulty
    row.answer_format = body.answer_format or "symbolic"
    row.tags_json = json.dumps(body.tags)
    db.add(row)
    db.commit()
    db.refresh(row)
    try:
        if (row.source or "").startswith("custom") or (row.source or "").startswith("agent"):
            _append_custom_bank_json(row)
    except Exception:
        pass
    return {"question": {"id": row.id, "topic": row.topic, "prompt": row.prompt}}


@router.post("/questions/import/custom", response_model=MathImportResult)
def import_custom_questions_json(
    body: dict[str, Any],
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """User-accessible JSON import into the math question bank."""
    items, parse_errors = parse_import_payload(body)
    if not items:
        raise HTTPException(status_code=400, detail=parse_errors or ["No valid questions"])
    result = upsert_questions(
        db,
        items,
        default_source=(body.get("source") if isinstance(body, dict) else None) or "custom_import",
    )
    result.errors = parse_errors + result.errors
    return result


@router.delete("/questions/{question_id}")
def delete_question(
    question_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    row = db.get(MathQuestion, question_id)
    if not row:
        raise HTTPException(status_code=404, detail="Question not found")
    if not _user_is_admin(user) and not (row.source or "").startswith(("custom", "agent")):
        raise HTTPException(status_code=403, detail="Only admins can delete built-in questions")
    row.is_active = False
    db.commit()
    return {"deleted": question_id, "soft": True}


class TutorHintIn(BaseModel):
    canvas_image: str = ""
    prompt: str = ""
    topic: str = ""
    gamma: float = 0
    attention: float = 0


class TutorHintOut(BaseModel):
    hint: str
    question: str
    detected_concept: str
    use_llm: bool = False


@router.post("/tutor/hint", response_model=TutorHintOut)
def math_tutor_hint(
    body: TutorHintIn,
    user: User = Depends(get_current_user),
):
    """Rule-based coach by default; LLM gateway when OLLAMA_ENABLED=1 and reachable."""
    from backend.core.ollama_client import llm_reachable
    from backend.math.ollama_tutor import generate_tutor_hint
    from backend.math.rule_tutor import rule_based_hint

    ruled = rule_based_hint(
        prompt=body.prompt,
        topic=body.topic or "current problem",
        gamma=body.gamma,
        attention=body.attention,
    )

    if llm_reachable():
        llm = generate_tutor_hint(
            prompt=body.prompt,
            topic=ruled["detected_concept"],
            gamma=body.gamma,
            attention=body.attention,
            canvas_image=body.canvas_image,
        )
        if llm:
            return TutorHintOut(
                hint=llm["hint"],
                question=llm["question"],
                detected_concept=llm.get("detected_concept", ruled["detected_concept"]),
                use_llm=True,
            )
    return TutorHintOut(
        hint=ruled["hint"],
        question=ruled["question"],
        detected_concept=ruled["detected_concept"],
        use_llm=False,
    )


class MathOcrLineOut(BaseModel):
    latex: str
    bbox: dict[str, int]
    confidence: float
    structural_confidence: float = 1.0
    source: str = "texteller"


class MathOcrIn(BaseModel):
    canvas_image: str
    paths_json: str | None = None
    stroke_metrics_json: str | None = None
    ollama_vision_fallback: bool = True
    multiline: bool = True
    crop_bbox: dict[str, int] | None = None


class MathOcrOut(BaseModel):
    latex: str
    incomplete_step: bool
    confidence: float
    preprocess_applied: bool
    teacher_latex: str = ""
    needs_review: bool = False
    tier: str = "texteller"
    lines: list[MathOcrLineOut] = Field(default_factory=list)
    structural_confidence: float = 1.0


class MathEvalIn(BaseModel):
    expression: str


class MathEvalOut(BaseModel):
    result: str
    latex: str
    steps: list[str]
    ok: bool = True
    error: str | None = None


@router.post("/eval", response_model=MathEvalOut)
def math_eval(
    body: MathEvalIn,
    _user: User = Depends(get_current_user),
):
    """SymPy simplify / integrate / diff / solve — CPU only, for hub calculator widget."""
    from backend.math.eval_service import eval_expression

    expr = (body.expression or "").strip()
    if not expr:
        raise HTTPException(status_code=400, detail="expression is required")
    try:
        out = eval_expression(expr)
    except ValueError as e:
        return MathEvalOut(result="", latex="", steps=[], ok=False, error=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Eval failed: {e}") from e
    return MathEvalOut(**out)


class MathOcrStatusOut(BaseModel):
    texteller_available: bool
    unimernet_available: bool = False
    nim_teacher: bool
    ollama_vision: bool
    tier: str
    execution_provider: str | None = None
    active_model_id: str | None = None
    finetuned_model: bool = False
    primary_engine: str = "auto"
    engines: list[str] = []


@router.get("/ocr/status", response_model=MathOcrStatusOut)
def math_ocr_status(
    _user: User = Depends(get_current_user),
):
    """OCR engine health — lets the UI show 'ready' vs 'install OCR deps'."""
    import os

    from backend.integrations.nim_client import nim_available
    from backend.math.onnx_providers import active_execution_provider, primary_onnx_provider
    from backend.math.ocr_service import texteller_available
    from backend.math.ollama_tutor import ollama_available
    from backend.math.unimernet_onnx import unimernet_available as uni_avail

    from backend.math.texteller_onnx import active_model_id

    tex = texteller_available()
    uni = uni_avail()
    nim = nim_available()
    ollama_vis = bool(ollama_available() and os.getenv("OLLAMA_VISION_MODEL", "").strip())
    primary = os.getenv("OCR_PRIMARY_ENGINE", "auto").strip().lower()
    engines: list[str] = []
    if tex:
        engines.append("texteller")
    if uni:
        engines.append("unimernet")
    tier = "dual" if len(engines) > 1 else (engines[0] if engines else ("ollama_vision" if ollama_vis else "unavailable"))
    provider = active_execution_provider() or (primary_onnx_provider() if tex or uni else None)
    mid = active_model_id()
    return MathOcrStatusOut(
        texteller_available=tex,
        unimernet_available=uni,
        nim_teacher=nim,
        ollama_vision=ollama_vis,
        tier=tier,
        execution_provider=provider,
        active_model_id=mid if tex else None,
        finetuned_model=bool(os.getenv("TEXTELLER_FINETUNED_MODEL", "").strip()),
        primary_engine=primary,
        engines=engines,
    )


@router.post("/ocr", response_model=MathOcrOut)
def math_ocr(
    body: MathOcrIn,
    _user: User = Depends(get_current_user),
):
    """Handwritten math → LaTeX via TexTeller ONNX (CPU); SymPy marks incomplete steps."""
    from backend.math.ocr_service import recognize_canvas

    try:
        result = recognize_canvas(
            body.canvas_image,
            paths_json=body.paths_json,
            stroke_metrics_json=body.stroke_metrics_json,
            ollama_vision_fallback=body.ollama_vision_fallback,
            multiline=body.multiline,
            crop_bbox=body.crop_bbox,
        )
    except ImportError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"OCR failed: {e}") from e

    lines_out = [
        MathOcrLineOut(
            latex=ln.latex,
            bbox=ln.bbox,
            confidence=ln.confidence,
            structural_confidence=ln.structural_confidence,
            source=ln.source,
        )
        for ln in (result.lines or [])
    ]
    return MathOcrOut(
        latex=result.latex,
        incomplete_step=result.incomplete_step,
        confidence=result.confidence,
        preprocess_applied=result.preprocess_applied,
        teacher_latex=result.teacher_latex,
        needs_review=result.needs_review,
        tier=result.tier,
        lines=lines_out,
        structural_confidence=result.structural_confidence,
    )


class MathInterventionIn(BaseModel):
    canvas_image: str = ""
    paths_json: str | None = None
    stroke_metrics_json: str | None = None
    prompt: str = ""
    topic: str = ""
    gamma: float = 55.0
    attention: float = 60.0
    canvas_idle_seconds: float = 0.0
    eraser_events: int = 0
    idle_seconds: float = 0.0
    eraser_strokes: int = 0


class MathInterventionOut(BaseModel):
    session_snapshot_id: str
    latex: str
    incomplete_step: bool
    confidence: float
    stuckness: float
    triggered: bool
    hint: str
    question: str
    detected_concept: str
    use_llm: bool = False
    structural_confidence: float = 1.0
    tutor_silent: bool = False


class InterventionPatchIn(BaseModel):
    notes: str = ""
    learner_recovered: bool = True


class InterventionCorrectIn(BaseModel):
    correct_latex: str
    notes: str = ""


class InterventionPatchOut(BaseModel):
    session_snapshot_id: str
    status: str
    ok: bool = True


@router.post("/intervention", response_model=MathInterventionOut)
def math_intervention(
    body: MathInterventionIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """OCR + stuckness score → Socratic hint; logs DSC_interventions CSV + PNG; struggle → SRS."""
    from backend.math.intervention_handler import build_intervention
    from backend.math.intervention_log import log_intervention, new_snapshot_id

    if not (body.canvas_image or "").strip():
        raise HTTPException(status_code=400, detail="canvas_image is required")

    snapshot_id = new_snapshot_id()
    idle = body.canvas_idle_seconds or body.idle_seconds
    erasers = body.eraser_events or body.eraser_strokes
    try:
        result = build_intervention(
            canvas_image=body.canvas_image,
            paths_json=body.paths_json,
            stroke_metrics_json=body.stroke_metrics_json,
            prompt=body.prompt,
            topic=body.topic,
            gamma=body.gamma,
            attention=body.attention,
            canvas_idle_seconds=idle,
            eraser_events=erasers,
            snapshot_id=snapshot_id,
        )
    except ImportError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Intervention failed: {e}") from e

    if body.stroke_metrics_json:
        from backend.math.training_log import log_kinematics

        log_kinematics(
            sample_id=result.session_snapshot_id,
            user_id=user.id,
            context="intervention",
            stroke_metrics_json=body.stroke_metrics_json,
        )

    log_intervention(
        user_id=user.id,
        canvas_image=body.canvas_image,
        snapshot_id=result.session_snapshot_id,
        topic=body.topic,
        latex=result.latex,
        teacher_latex=result.teacher_latex,
        needs_review=result.needs_review,
        incomplete_step=result.incomplete_step,
        stuckness=result.stuckness,
        confidence=result.confidence,
        structural_confidence=result.structural_confidence,
        tutor_silent=result.tutor_silent,
        gamma=body.gamma,
        attention=body.attention,
        idle_seconds=idle,
        eraser_events=erasers,
        hint=result.hint,
        question=result.question,
        detected_concept=result.detected_concept,
        use_llm=result.use_llm,
        status="spawned" if result.triggered else "low_signal",
    )

    # Struggle → SRS (incorrect) when intervention fired and OCR was reliable enough.
    if result.triggered and result.latex and not result.tutor_silent:
        from backend.math.srs_bridge import enqueue_math_review

        enqueue_math_review(
            db,
            user_id=user.id,
            latex=result.latex,
            topic=body.topic or result.detected_concept,
            prompt=body.prompt,
            snapshot_id=result.session_snapshot_id,
            correct=False,
            confidence=result.confidence,
            structural_confidence=result.structural_confidence,
            tutor_silent=result.tutor_silent,
        )

    return MathInterventionOut(
        session_snapshot_id=result.session_snapshot_id,
        latex=result.latex,
        incomplete_step=result.incomplete_step,
        confidence=result.confidence,
        stuckness=result.stuckness,
        triggered=result.triggered,
        hint=result.hint,
        question=result.question,
        detected_concept=result.detected_concept,
        use_llm=result.use_llm,
        structural_confidence=result.structural_confidence,
        tutor_silent=result.tutor_silent,
    )


@router.patch("/intervention/{snapshot_id}/recover", response_model=InterventionPatchOut)
def math_intervention_recover(
    snapshot_id: str,
    body: InterventionPatchIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Student dismissed hint or resumed work — schedule SRS success when OCR was reliable."""
    from backend.math.intervention_log import _find_snapshot_row, update_intervention_status
    from backend.math.srs_bridge import enqueue_math_review

    ok = update_intervention_status(
        snapshot_id,
        "recovered",
        body.notes,
        learner_recovered=body.learner_recovered,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Intervention snapshot not found")

    row = _find_snapshot_row(snapshot_id) or {}
    latex = (row.get("latex") or "").strip()
    topic = (row.get("topic") or "").strip()
    try:
        conf = float(row.get("confidence") or 1.0)
    except (TypeError, ValueError):
        conf = 1.0
    try:
        struct_c = float(row.get("structural_confidence") or 1.0)
    except (TypeError, ValueError):
        struct_c = 1.0
    silent = str(row.get("tutor_silent") or "").lower() in ("true", "1", "yes")
    if latex and body.learner_recovered:
        enqueue_math_review(
            db,
            user_id=user.id,
            latex=latex,
            topic=topic,
            prompt="",
            snapshot_id=snapshot_id,
            correct=True,
            confidence=conf,
            structural_confidence=struct_c,
            tutor_silent=silent,
        )
    return InterventionPatchOut(session_snapshot_id=snapshot_id, status="recovered")


@router.patch("/intervention/{snapshot_id}/correct", response_model=InterventionPatchOut)
def math_intervention_correct(
    snapshot_id: str,
    body: InterventionCorrectIn,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Admin/human correct LaTeX label → handwriting dataset + SRS success on confirmed latex."""
    from backend.math.intervention_log import (
        _find_snapshot_row,
        log_intervention_correction,
        update_intervention_status,
    )
    from backend.math.srs_bridge import enqueue_math_review

    latex = (body.correct_latex or "").strip()
    if not latex:
        raise HTTPException(status_code=400, detail="correct_latex is required")
    ok = update_intervention_status(snapshot_id, "correct", body.notes, learner_recovered=True)
    if not ok:
        raise HTTPException(status_code=404, detail="Intervention snapshot not found")
    log_intervention_correction(
        snapshot_id=snapshot_id,
        correct_latex=latex,
        user_id=user.id,
    )
    row = _find_snapshot_row(snapshot_id) or {}
    enqueue_math_review(
        db,
        user_id=user.id,
        latex=latex,
        topic=(row.get("topic") or "").strip(),
        prompt=row.get("prompt") or "",
        snapshot_id=snapshot_id,
        correct=True,
        confidence=1.0,
        structural_confidence=1.0,
        tutor_silent=False,
    )
    return InterventionPatchOut(session_snapshot_id=snapshot_id, status="correct")


class TrainSampleIn(BaseModel):
    tier: str
    prompt_id: str
    prompt_text: str = ""
    canvas_image: str
    predicted_latex: str = ""
    confirmed_latex: str | None = None
    action: str  # confirm | correct
    paths_json: str | None = None
    stroke_metrics_json: str | None = None
    target_latex: str = ""


class TrainSampleOut(BaseModel):
    sample_id: str
    confirmed_latex: str
    teacher_latex: str = ""
    agree: str


class TrainSampleItem(BaseModel):
    sample_id: str
    timestamp: str = ""
    tier: str = ""
    prompt_id: str = ""
    prompt_text: str = ""
    predicted_latex: str = ""
    confirmed_latex: str = ""
    teacher_latex: str = ""
    agree: str = ""
    png_path: str = ""
    has_paths_json: bool = False
    has_png: bool = False
    action: str = ""
    target_latex: str = ""
    user_id: str = ""


class TrainSampleListOut(BaseModel):
    total: int
    limit: int
    offset: int
    items: list[TrainSampleItem]


class TrainSampleUpdateIn(BaseModel):
    confirmed_latex: str | None = None
    prompt_text: str | None = None
    tier: str | None = None
    prompt_id: str | None = None


class TrainSampleDeleteOut(BaseModel):
    ok: bool
    reason: str = ""
    sample_id: str = ""


class TrainImportIn(BaseModel):
    max_samples: int = 100
    skip_duplicates: bool = True
    data_dir: str | None = None


class TrainImportOut(BaseModel):
    imported: int
    skipped: int
    skip_reasons: dict[str, int] = {}
    sample_ids: list[str] = []
    source: str = ""


class TrainDuplicatesOut(BaseModel):
    total_groups: int
    groups: list[dict] = []


class TrainDuplicateCleanupOut(BaseModel):
    ok: bool
    deleted: int = 0
    groups_cleaned: int = 0
    sample_ids: list[str] = []


class TrainReloadModelOut(BaseModel):
    model_id: str
    finetuned: bool


@router.get("/train/curriculum")
def train_curriculum(user: User = Depends(get_current_user)):
    from backend.math.training_service import curriculum_with_progress

    return curriculum_with_progress(user.id)


@router.get("/train/progress")
def train_progress(user: User = Depends(get_current_user)):
    from backend.math.training_log import training_progress

    return training_progress(user.id)


@router.post("/train/sample", response_model=TrainSampleOut)
async def train_sample(body: TrainSampleIn, user: User = Depends(get_current_user)):
    from backend.integrations.nim_client import nim_available, nim_vision_latex
    from backend.math.training_log import log_training_sample

    if body.action not in ("confirm", "correct"):
        raise HTTPException(status_code=400, detail="action must be confirm or correct")
    if not (body.canvas_image or "").strip():
        raise HTTPException(status_code=400, detail="canvas_image is required")

    predicted = (body.predicted_latex or "").strip()
    if body.action == "confirm":
        confirmed = predicted
    else:
        confirmed = (body.confirmed_latex or "").strip()
        if not confirmed:
            raise HTTPException(status_code=400, detail="confirmed_latex required for correct action")

    teacher_latex = ""
    if body.action == "correct" and nim_available():
        try:
            teacher_latex = await nim_vision_latex(body.canvas_image)
        except Exception:
            teacher_latex = ""

    sample_id = log_training_sample(
        user_id=user.id,
        tier=body.tier,
        prompt_id=body.prompt_id,
        prompt_text=body.prompt_text,
        canvas_image=body.canvas_image,
        predicted_latex=predicted,
        confirmed_latex=confirmed,
        teacher_latex=teacher_latex,
        action=body.action,
        paths_json=body.paths_json,
        stroke_metrics_json=body.stroke_metrics_json,
        target_latex=body.target_latex,
    )

    agree = "true" if predicted == confirmed else ("teacher_match" if teacher_latex == confirmed else "corrected")
    return TrainSampleOut(
        sample_id=sample_id,
        confirmed_latex=confirmed,
        teacher_latex=teacher_latex,
        agree=agree,
    )


@router.post("/train/retrain")
def train_retrain(
    mode: str = Query("export", pattern="^(export|train)$"),
    min_samples: int | None = Query(None, ge=1, le=10_000),
    _user: User = Depends(get_current_user),
    _admin: User = Depends(require_admin),
):
    """Export confirmed handwriting samples → TexTeller train layout; optional GPU fine-tune."""
    from backend.math.retrain_service import run_retrain_job

    return run_retrain_job(mode=mode, min_samples=min_samples)


@router.post("/train/retrain-stroke-symbol")
def train_retrain_stroke_symbol(
    min_samples: int = Query(3, ge=1, le=500),
    synth_per_class: int = Query(15, ge=0, le=200),
    include_synthetic: bool = Query(True),
    _user: User = Depends(get_current_user),
):
    """Retrain stroke-symbol disambiguator from confirmed paths_json in handwriting CSV."""
    from backend.math.stroke_symbol import train_from_handwriting_dataset

    return train_from_handwriting_dataset(
        min_real_samples=min_samples,
        include_synthetic=include_synthetic,
        synth_per_class=synth_per_class,
    )


@router.post("/train/recalibrate-structure")
def train_recalibrate_structure(
    min_samples: int = Query(5, ge=1, le=500),
    min_real_samples: int | None = Query(None, ge=0, le=500),
    include_synthetic: bool = Query(True),
    exclude_holdout: bool = Query(True),
    _user: User = Depends(get_current_user),
):
    """Tune structure_verify geometry thresholds from handwriting CSV + fixtures."""
    from backend.math.structure_calibrate import calibrate_structure_thresholds

    result = calibrate_structure_thresholds(
        min_samples=min_samples,
        min_real_samples=min_real_samples,
        include_synthetic=include_synthetic,
        exclude_holdout=exclude_holdout,
    )
    return result.to_dict()


@router.get("/train/holdout")
def train_holdout_status(user: User = Depends(get_current_user)):
    """Size of the frozen evaluation split that retrains must never see."""
    from backend.math.holdout import holdout_status

    return holdout_status(user_id=user.id)


@router.post("/train/holdout/freeze")
def train_holdout_freeze(
    fraction: float | None = Query(None, gt=0.0, lt=1.0),
    _user: User = Depends(get_current_user),
    _admin: User = Depends(require_admin),
):
    """
    Write the holdout manifest for auditing.

    Membership is already stable — it is derived from sample_id — so this records the
    split rather than creating it. Changing ``fraction`` reassigns samples and
    invalidates any baseline measured under the old value.
    """
    from backend.math.holdout import freeze_holdout

    return freeze_holdout(fraction=fraction)


def _user_is_admin(user: User) -> bool:
    return bool(getattr(user, "is_admin", False) or getattr(user, "role", "") == "admin")


@router.get("/train/samples", response_model=TrainSampleListOut)
def train_list_samples(
    user: User = Depends(get_current_user),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    tier: str | None = Query(None),
    all_users: bool = Query(False),
    has_paths_json: bool | None = Query(None),
):
    """List handwriting training samples (editable dataset). Admin may set all_users=true."""
    from backend.math.training_log import list_samples

    uid = None if (all_users and _user_is_admin(user)) else user.id
    return list_samples(uid, limit=limit, offset=offset, tier=tier, has_paths_json=has_paths_json)


@router.get("/train/samples/{sample_id}", response_model=TrainSampleItem)
def train_get_sample(sample_id: str, user: User = Depends(get_current_user)):
    from backend.math.training_log import get_sample_row, sample_to_dict

    row = get_sample_row(sample_id)
    if not row:
        raise HTTPException(status_code=404, detail="sample not found")
    if not _user_is_admin(user) and str(row.get("user_id")) != str(user.id):
        raise HTTPException(status_code=403, detail="forbidden")
    return sample_to_dict(row)


@router.get("/train/samples/{sample_id}/image")
def train_sample_image(sample_id: str, user: User = Depends(get_current_user)):
    from backend.math.training_log import sample_png_path

    path = sample_png_path(sample_id, user_id=user.id, is_admin=_user_is_admin(user))
    if not path:
        raise HTTPException(status_code=404, detail="image not found")
    return FileResponse(path, media_type="image/png")


@router.patch("/train/samples/{sample_id}", response_model=TrainSampleItem)
def train_update_sample(
    sample_id: str,
    body: TrainSampleUpdateIn,
    user: User = Depends(get_current_user),
):
    from backend.math.training_log import update_sample

    updated = update_sample(
        sample_id,
        user_id=user.id,
        is_admin=_user_is_admin(user),
        confirmed_latex=body.confirmed_latex,
        prompt_text=body.prompt_text,
        tier=body.tier,
        prompt_id=body.prompt_id,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="sample not found or forbidden")
    return updated


@router.delete("/train/samples/{sample_id}", response_model=TrainSampleDeleteOut)
def train_delete_sample(sample_id: str, user: User = Depends(get_current_user)):
    from backend.math.training_log import delete_sample

    result = delete_sample(sample_id, user_id=user.id, is_admin=_user_is_admin(user))
    if not result.get("ok"):
        code = 403 if result.get("reason") == "forbidden" else 404
        raise HTTPException(status_code=code, detail=result.get("reason", "failed"))
    return result


@router.post("/train/import", response_model=TrainImportOut)
def train_import_mathwriting(
    body: TrainImportIn,
    user: User = Depends(get_current_user),
):
    """Bulk import MathWriting InkML excerpt into training CSV."""
    from pathlib import Path

    from backend.math.mathwriting_import import import_mathwriting_samples

    data_dir = Path(body.data_dir) if body.data_dir else None
    result = import_mathwriting_samples(
        user_id=user.id,
        data_dir=data_dir,
        max_samples=body.max_samples,
        skip_duplicates=body.skip_duplicates,
    )
    return TrainImportOut(**result.to_dict())


@router.get("/train/duplicates", response_model=TrainDuplicatesOut)
def train_list_duplicates(user: User = Depends(get_current_user)):
    from backend.math.training_log import find_duplicates

    data = find_duplicates(user.id)
    return TrainDuplicatesOut(**data)


@router.post("/train/duplicates/cleanup", response_model=TrainDuplicateCleanupOut)
def train_cleanup_duplicates(user: User = Depends(get_current_user)):
    from backend.math.training_log import cleanup_duplicates

    result = cleanup_duplicates(user_id=user.id, is_admin=_user_is_admin(user))
    return TrainDuplicateCleanupOut(**result)


@router.post("/train/reload-model", response_model=TrainReloadModelOut)
def train_reload_model(
    _user: User = Depends(get_current_user),
    _admin: User = Depends(require_admin),
):
    """Hot-reload TexTeller ONNX after setting TEXTELLER_FINETUNED_MODEL."""
    from backend.math.texteller_onnx import reload_texteller_stack

    info = reload_texteller_stack()
    finetuned = bool(info.get("finetuned"))
    return TrainReloadModelOut(model_id=str(info["model_id"]), finetuned=finetuned)


# --- Consolidated /api/math/* aliases for legacy /math/* routes in backend/vocab/routes.py ---

@router.get("/mastery")
def api_math_mastery(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    from backend.vocab.routes import math_mastery

    return math_mastery(db=db, user=user)


@router.get("/sessions")
def api_math_sessions(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    from backend.vocab.routes import math_sessions

    return math_sessions(db=db, user=user)


@router.get("/practice/next")
def api_math_practice_next(
    topic: str | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from backend.vocab.routes import next_math_problem

    return next_math_problem(topic=topic, db=db, user=user)


@router.post("/practice/submit")
def api_math_practice_submit(
    body: dict[str, Any],
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    from backend.vocab.routes import MathAttemptBody, submit_math_attempt

    parsed = MathAttemptBody.model_validate(body)
    return submit_math_attempt(body=parsed, db=db, user=user)

