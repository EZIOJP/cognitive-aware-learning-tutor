"""Unified controller & bridge for sharp-volta MathCanvas Tutor (http://127.0.0.1:8080),
shared Notes library (data/notes/), OCR/Tutor Settings, and Question Bank Import/Export."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, File, HTTPException, Response, UploadFile
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/learn/math-canvas", tags=["math-canvas-host"])

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
SHARP_VOLTA_DIR = Path(
    os.getenv("SHARP_VOLTA_DIR", r"C:\Users\Lenovo\Documents\antigravity\sharp-volta")
)
SHARP_VOLTA_PORT = int(os.getenv("SHARP_VOLTA_PORT", "8080"))
SHARP_VOLTA_URL = f"http://127.0.0.1:{SHARP_VOLTA_PORT}"
SHARED_NOTES_DIR = DATA_DIR / "notes"
CUSTOM_BANK_FILE = DATA_DIR / "questions" / "math" / "custom.json"

_PROC: subprocess.Popen[Any] | None = None


def _pick_python() -> str:
    """Prefer sharp-volta's own venv, then system python if it has fastapi+sympy, else current python."""
    for candidate in (
        SHARP_VOLTA_DIR / ".venv" / "Scripts" / "python.exe",
        SHARP_VOLTA_DIR / "venv" / "Scripts" / "python.exe",
    ):
        if candidate.exists():
            return str(candidate)

    sys_py = shutil.which("python")
    if sys_py:
        try:
            chk = subprocess.run(
                [sys_py, "-c", "import fastapi, uvicorn, PIL, sympy"],
                capture_output=True,
                timeout=6,
            )
            if chk.returncode == 0:
                return sys_py
        except Exception:
            pass
    return sys.executable


async def _is_alive() -> bool:
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            r = await client.get(f"{SHARP_VOLTA_URL}/")
            return r.status_code < 500
    except Exception:
        return False


def _count_shared_notes() -> int:
    if not SHARED_NOTES_DIR.is_dir():
        return 0
    return sum(1 for _ in SHARED_NOTES_DIR.rglob("*.md"))


def _mirror_to_custom_bank(items: list[dict[str, Any]]) -> int:
    """Also persist imported questions into Study's custom.json so LearnHarness & Question Bank see them."""
    if not items:
        return 0
    CUSTOM_BANK_FILE.parent.mkdir(parents=True, exist_ok=True)
    existing: list[dict[str, Any]] = []
    if CUSTOM_BANK_FILE.is_file():
        try:
            raw = json.loads(CUSTOM_BANK_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                existing = raw
            elif isinstance(raw, dict) and isinstance(raw.get("questions"), list):
                existing = raw["questions"]
        except Exception:
            existing = []

    seen = {(q.get("prompt") or q.get("question") or "").strip().lower() for q in existing}
    added = 0
    diff_map = {"easy": 1, "medium": 2, "hard": 4}
    for q in items:
        prompt = str(q.get("question") or q.get("prompt") or "").strip()
        if not prompt or prompt.lower() in seen:
            continue
        seen.add(prompt.lower())
        raw_diff = q.get("difficulty", 2)
        if isinstance(raw_diff, str):
            diff_num = diff_map.get(raw_diff.strip().lower(), 2)
        else:
            try:
                diff_num = int(raw_diff)
            except Exception:
                diff_num = 2
        existing.append(
            {
                "topic": str(q.get("topic") or "Math").strip() or "Math",
                "prompt": prompt,
                "expected_answer": str(q.get("answer") or q.get("expected_answer") or "").strip(),
                "explanation": str(q.get("solution") or q.get("explanation") or "").strip(),
                "difficulty": max(1, min(5, diff_num)),
                "tags": q.get("tips") if isinstance(q.get("tips"), list) else [],
                "source": "custom_import",
            }
        )
        added += 1

    if added > 0:
        CUSTOM_BANK_FILE.write_text(
            json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    return added


@router.get("/status")
async def api_math_canvas_status():
    alive = await _is_alive()
    return {
        "running": alive,
        "url": SHARP_VOLTA_URL,
        "port": SHARP_VOLTA_PORT,
        "dir": str(SHARP_VOLTA_DIR),
        "dir_exists": SHARP_VOLTA_DIR.is_dir() and (SHARP_VOLTA_DIR / "server.py").is_file(),
        "managed_pid": _PROC.pid if (_PROC and _PROC.poll() is None) else None,
        "shared_notes_dir": str(SHARED_NOTES_DIR),
        "shared_notes_count": _count_shared_notes(),
    }


@router.get("/full-status")
async def api_math_canvas_full_status():
    """Combined status for Focus Settings -> Learning: MathCanvas host + GPU/OCR + AI Tutor + shared Notes."""
    base = await api_math_canvas_status()
    ocr_status: dict[str, Any] | None = None
    tutor_status: dict[str, Any] | None = None
    question_count = 0

    qfile = SHARP_VOLTA_DIR / "data" / "questions.json"
    if qfile.is_file():
        try:
            qs = json.loads(qfile.read_text(encoding="utf-8"))
            if isinstance(qs, list):
                question_count = len(qs)
        except Exception:
            pass

    if base["running"]:
        async def _fetch(path: str, timeout: float = 2.5) -> dict[str, Any] | None:
            try:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    r = await client.get(f"{SHARP_VOLTA_URL}{path}")
                    if r.status_code == 200:
                        return r.json()
            except Exception:
                return None
            return None

        ocr_status, tutor_status = await asyncio.gather(
            _fetch("/api/status", 3.0),
            _fetch("/api/tutor/status", 2.5),
        )

    return {
        **base,
        "ocr_status": ocr_status,
        "tutor_status": tutor_status,
        "sharp_volta_question_count": question_count,
    }


@router.post("/start")
async def api_math_canvas_start():
    global _PROC
    if not (SHARP_VOLTA_DIR / "server.py").is_file():
        raise HTTPException(
            status_code=404,
            detail=f"sharp-volta server.py not found at {SHARP_VOLTA_DIR}",
        )

    if await _is_alive():
        return {"ok": True, "running": True, "url": SHARP_VOLTA_URL, "already_running": True}

    py_exe = _pick_python()
    env = os.environ.copy()
    env["HOST"] = "127.0.0.1"
    env["PORT"] = str(SHARP_VOLTA_PORT)
    env["MATHCANVAS_RELOAD"] = "0"
    env["PYTHONUTF8"] = "1"
    env["CALT_NOTES_DIR"] = str(SHARED_NOTES_DIR)

    creationflags = 0
    if os.name == "nt":
        creationflags = subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS  # type: ignore[attr-defined]

    log_path = SHARP_VOLTA_DIR / "data" / "focus_host.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_file = open(log_path, "ab")

    _PROC = subprocess.Popen(
        [py_exe, "server.py"],
        cwd=str(SHARP_VOLTA_DIR),
        env=env,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        creationflags=creationflags,
    )

    for _ in range(30):
        if await _is_alive():
            return {"ok": True, "running": True, "url": SHARP_VOLTA_URL, "pid": _PROC.pid}
        if _PROC.poll() is not None:
            tail = ""
            try:
                tail = log_path.read_text(encoding="utf-8", errors="replace")[-600:]
            except Exception:
                pass
            raise HTTPException(
                status_code=500,
                detail=f"sharp-volta exited early (code {_PROC.returncode}): {tail}",
            )
        await asyncio.sleep(0.4)

    raise HTTPException(
        status_code=504,
        detail=f"Timed out waiting for sharp-volta MathCanvas on {SHARP_VOLTA_URL}",
    )


@router.post("/stop")
async def api_math_canvas_stop():
    global _PROC
    stopped = False
    if _PROC is not None and _PROC.poll() is None:
        try:
            _PROC.terminate()
            _PROC.wait(timeout=4)
            stopped = True
        except Exception:
            try:
                _PROC.kill()
                stopped = True
            except Exception:
                pass
        _PROC = None
    return {"ok": True, "stopped": stopped, "running": await _is_alive()}


class OcrLoadRequest(BaseModel):
    engine: str = "xiaomi"


@router.post("/ocr/load")
async def api_math_canvas_ocr_load(body: OcrLoadRequest):
    if not await _is_alive():
        await api_math_canvas_start()
    async with httpx.AsyncClient(timeout=120.0) as client:
        r = await client.post(f"{SHARP_VOLTA_URL}/api/model/load", json={"engine": body.engine})
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        return r.json()


@router.post("/ocr/unload")
async def api_math_canvas_ocr_unload():
    if not await _is_alive():
        return {"ok": True, "message": "MathCanvas is not running."}
    async with httpx.AsyncClient(timeout=15.0) as client:
        r = await client.post(f"{SHARP_VOLTA_URL}/api/model/unload")
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        return r.json()


class TutorProbeRequest(BaseModel):
    gemini_api_key: str = ""
    openai_api_key: str = ""
    nvidia_api_key: str = ""


@router.post("/tutor/probe")
async def api_math_canvas_tutor_probe(body: TutorProbeRequest):
    if not await _is_alive():
        await api_math_canvas_start()
    async with httpx.AsyncClient(timeout=25.0) as client:
        r = await client.post(
            f"{SHARP_VOLTA_URL}/api/tutor/probe",
            json=body.model_dump(),
        )
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        return r.json()


class SyncQuestionRequest(BaseModel):
    topic: str = "Algebra"
    difficulty: str = "Medium"
    question: str = Field(..., min_length=2)
    answer: str = ""
    solution: str = ""
    tips: list[str] = Field(default_factory=list)


@router.post("/sync-question")
async def api_sync_question_to_sharp_volta(body: SyncQuestionRequest):
    """Push a single question from Study's 57 banks / Custom Bank / LearnHarness into sharp-volta."""
    if not await _is_alive():
        await api_math_canvas_start()

    payload = {
        "topic": body.topic.strip() or "Algebra",
        "difficulty": body.difficulty.strip() or "Medium",
        "question": body.question.strip(),
        "tips": body.tips,
        "solution": body.solution.strip(),
        "answer": body.answer.strip(),
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.post(f"{SHARP_VOLTA_URL}/api/questions", json=payload)
            if r.status_code >= 400:
                raise HTTPException(status_code=r.status_code, detail=r.text[:300])
            return {"ok": True, "sharp_volta": r.json()}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to sync to sharp-volta: {exc}")


class BulkSyncRequest(BaseModel):
    questions: list[SyncQuestionRequest] = Field(default_factory=list)


@router.post("/sync-bulk")
async def api_sync_bulk_to_sharp_volta(body: BulkSyncRequest):
    """Push multiple questions into sharp-volta while skipping duplicates."""
    if not body.questions:
        return {"ok": True, "added": 0, "skipped": 0}
    if not await _is_alive():
        await api_math_canvas_start()

    added = 0
    skipped = 0
    async with httpx.AsyncClient(timeout=20.0) as client:
        existing_prompts: set[str] = set()
        try:
            r = await client.get(f"{SHARP_VOLTA_URL}/api/questions")
            if r.status_code == 200:
                data = r.json()
                qs = data.get("questions") if isinstance(data, dict) else data
                if isinstance(qs, list):
                    for q in qs:
                        p = str(q.get("question") or "").strip().lower()
                        if p:
                            existing_prompts.add(p)
        except Exception:
            pass

        for item in body.questions:
            qtext = item.question.strip()
            if not qtext or qtext.lower() in existing_prompts:
                skipped += 1
                continue
            existing_prompts.add(qtext.lower())
            r = await client.post(
                f"{SHARP_VOLTA_URL}/api/questions",
                json={
                    "topic": item.topic.strip() or "Algebra",
                    "difficulty": item.difficulty.strip() or "Medium",
                    "question": qtext,
                    "tips": item.tips,
                    "solution": item.solution.strip(),
                    "answer": item.answer.strip(),
                },
            )
            if r.status_code < 400:
                added += 1

    return {"ok": True, "added": added, "skipped": skipped}


class UnifiedImportTextRequest(BaseModel):
    content: str = Field(..., min_length=1)
    filename: str = "import.txt"
    mirror_to_study: bool = True


@router.post("/import")
async def api_unified_import_text(body: UnifiedImportTextRequest):
    """Import JSON / CSV / Markdown / plaintext questions into sharp-volta AND Study custom bank."""
    if not await _is_alive():
        await api_math_canvas_start()

    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            f"{SHARP_VOLTA_URL}/api/questions/import",
            json={"content": body.content, "filename": body.filename},
        )
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        out = r.json()

    mirrored = 0
    if body.mirror_to_study and isinstance(out.get("questions"), list):
        mirrored = _mirror_to_custom_bank(out["questions"])
    return {**out, "mirrored_to_study_bank": mirrored}


@router.post("/import-file")
async def api_unified_import_file(file: UploadFile = File(...)):
    """Drag-and-drop .json/.csv/.txt/.md importer into BOTH sharp-volta and Study custom bank."""
    raw = await file.read()
    text = raw.decode("utf-8", errors="replace")
    return await api_unified_import_text(
        UnifiedImportTextRequest(
            content=text,
            filename=file.filename or "import.txt",
            mirror_to_study=True,
        )
    )


@router.get("/export/{fmt}")
async def api_unified_export(fmt: str):
    """Download combined MathCanvas questions as JSON or CSV."""
    fmt_clean = fmt.lower().strip()
    if fmt_clean not in ("json", "csv"):
        raise HTTPException(status_code=400, detail="Supported formats: json, csv")
    if not await _is_alive():
        await api_math_canvas_start()

    async with httpx.AsyncClient(timeout=15.0) as client:
        r = await client.get(f"{SHARP_VOLTA_URL}/api/questions/export/{fmt_clean}")
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        media = "application/json" if fmt_clean == "json" else "text/csv"
        return Response(
            content=r.content,
            media_type=media,
            headers={
                "Content-Disposition": f"attachment; filename=calt_math_questions_export.{fmt_clean}"
            },
        )


@router.get("/templates/{fmt}")
async def api_unified_templates(fmt: str):
    """Download sample JSON or CSV template for dumb-proof question imports."""
    fmt_clean = fmt.lower().strip()
    if fmt_clean not in ("json", "csv"):
        raise HTTPException(status_code=400, detail="Supported formats: json, csv")
    if not await _is_alive():
        await api_math_canvas_start()

    async with httpx.AsyncClient(timeout=10.0) as client:
        r = await client.get(f"{SHARP_VOLTA_URL}/api/questions/templates/{fmt_clean}")
        if r.status_code >= 400:
            raise HTTPException(status_code=r.status_code, detail=r.text[:300])
        media = "application/json" if fmt_clean == "json" else "text/csv"
        return Response(
            content=r.content,
            media_type=media,
            headers={
                "Content-Disposition": f"attachment; filename=sample_math_questions.{fmt_clean}"
            },
        )
