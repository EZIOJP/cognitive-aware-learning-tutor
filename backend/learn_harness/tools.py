"""Agent tools for LearnHarness: notes, custom question bank, file reading, Knowledge Graph, Math OCR/SymPy."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from backend.db.base import SessionLocal
from backend.learn_harness.graph import (
    add_reasoning_chain,
    import_markdown_note,
    query_graph,
    upsert_proposition,
)
from backend.learn_harness.note_rules import update_note_rules as _update_note_rules
from backend.learn_harness.rag import NOTES_DIR as RAG_NOTES_DIR, notes_rag
from backend.learn_harness.store import STUDY_ROOT, read_note_file, write_note_file
from backend.models.math_question import MathQuestion

CUSTOM_BANK_FILE = STUDY_ROOT / "data" / "questions" / "math" / "custom" / "custom_bank.json"


def tool_write_note(rel_path: str, content: str, mode: str = "overwrite") -> dict[str, Any]:
    res = write_note_file(rel_path, content, mode=mode)
    # Auto-ingest propositions into Knowledge Graph and update offline RAG index
    ingest = import_markdown_note(res["path"], content)
    try:
        notes_rag.index_file(RAG_NOTES_DIR / res["path"], RAG_NOTES_DIR)
    except Exception:
        pass
    return {**res, "graph_ingest": ingest}


def tool_semantic_search_notes(query: str, limit: int = 5) -> dict[str, Any]:
    """Offline semantic search across Markdown notes, PDFs, and diagrams in data/notes/."""
    return notes_rag.search(query, limit=limit)


def tool_update_note_rules(
    *,
    rules: list[str] | None = None,
    add_rules: list[str] | None = None,
    remove_rules: list[str] | None = None,
    required_sections: list[str] | None = None,
    style_preset: str | None = None,
    custom_instructions: str | None = None,
    change_note: str = "",
) -> dict[str, Any]:
    """Allow the LearnHarness agent to update shared Final Note Generation Rules."""
    updated = _update_note_rules(
        rules=rules,
        add_rules=add_rules,
        remove_rules=remove_rules,
        required_sections=required_sections,
        style_preset=style_preset,
        custom_instructions=custom_instructions,
        updated_by="agent",
        change_note=change_note or "Updated by LearnHarness Agent",
    )
    return {
        "version": updated["version"],
        "updated_by": updated["updated_by"],
        "last_change_note": updated["last_change_note"],
        "rules_count": len(updated.get("rules", [])),
    }


def tool_read_attached_file(path_str: str, max_chars: int = 8000) -> dict[str, Any]:
    """Read an attached local file (note, txt, json, code, or PDF) without copying it."""
    raw = path_str.strip()
    if not raw:
        return {"error": "Empty path"}

    # Try as relative data/notes/ path first
    try:
        note = read_note_file(raw)
        return {"path": note["path"], "kind": "note", "content": note["content"][:max_chars]}
    except Exception:
        pass

    p = Path(raw)
    if not p.is_absolute():
        p = (STUDY_ROOT / raw).resolve()
    if not p.exists() or not p.is_file():
        return {"error": f"File not found: {raw}"}

    suffix = p.suffix.lower()
    if suffix == ".pdf":
        text = ""
        try:
            import pypdf  # type: ignore

            reader = pypdf.PdfReader(str(p))
            chunks = []
            for page in reader.pages[:25]:
                chunks.append(page.extract_text() or "")
                if sum(len(c) for c in chunks) >= max_chars:
                    break
            text = "\n\n".join(chunks)
        except Exception:
            try:
                import fitz  # type: ignore

                doc = fitz.open(str(p))
                text = "\n\n".join(page.get_text() for page in doc[:25])
            except Exception as exc:
                return {"error": f"PDF reader unavailable: {exc}"}
        return {"path": str(p), "kind": "pdf", "content": text[:max_chars]}

    if suffix in (".md", ".txt", ".json", ".csv", ".py", ".ts", ".tsx", ".tex", ".yaml", ".yml"):
        text = p.read_text(encoding="utf-8", errors="replace")
        return {"path": str(p), "kind": suffix.lstrip("."), "content": text[:max_chars]}

    return {"path": str(p), "kind": suffix.lstrip(".") or "binary", "content": f"[Binary file attached: {p.name}, {p.stat().st_size} bytes]"}


def tool_add_bank_question(
    topic: str,
    prompt: str,
    expected_answer: str,
    *,
    explanation: str = "",
    difficulty: int = 2,
    tags: list[str] | None = None,
    latex: str = "",
    source: str = "agent",
) -> dict[str, Any]:
    """Insert a math problem into DB and mirror into data/questions/math/custom/custom_bank.json."""
    topic_clean = (topic or "Algebra").strip()[:80]
    prompt_clean = prompt.strip()
    ans_clean = expected_answer.strip()
    if not prompt_clean or not ans_clean:
        return {"error": "Both prompt and expected_answer are required"}

    db = SessionLocal()
    try:
        q = MathQuestion(
            topic=topic_clean,
            difficulty=max(1, min(5, int(difficulty))),
            prompt=prompt_clean,
            latex=latex.strip() or None,
            expected_answer=ans_clean,
            explanation=explanation.strip() or None,
            tags=list(tags or []),
            source=source,
        )
        db.add(q)
        db.commit()
        db.refresh(q)
        qid = q.id
    finally:
        db.close()

    # Mirror into JSON bank
    try:
        CUSTOM_BANK_FILE.parent.mkdir(parents=True, exist_ok=True)
        existing: list[dict[str, Any]] = []
        if CUSTOM_BANK_FILE.exists():
            raw = json.loads(CUSTOM_BANK_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                existing = raw
        existing.append(
            {
                "id": qid,
                "topic": topic_clean,
                "difficulty": max(1, min(5, int(difficulty))),
                "prompt": prompt_clean,
                "latex": latex.strip() or None,
                "expected_answer": ans_clean,
                "explanation": explanation.strip() or None,
                "tags": list(tags or []),
                "source": source,
            }
        )
        CUSTOM_BANK_FILE.write_text(
            json.dumps(existing, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    except Exception:
        pass

    return {"id": qid, "topic": topic_clean, "prompt": prompt_clean, "expected_answer": ans_clean}


def tool_query_graph(query: str = "", topic: str = "", limit: int = 20) -> dict[str, Any]:
    return query_graph(query=query, topic=topic, limit=limit)


def tool_record_proposition(
    statement: str,
    *,
    topic: str = "General",
    status: str = "probed",
    confidence: float = 0.6,
    mastery: float = 0.5,
    source_session_id: str | None = None,
    premise_ids: list[str] | None = None,
    explanation: str = "",
    source_note: str | None = None,
) -> dict[str, Any]:
    prop = upsert_proposition(
        statement,
        topic=topic,
        status=status,
        confidence=confidence,
        mastery=mastery,
        source_session_id=source_session_id,
        source_note=source_note,
    )
    chain = None
    if premise_ids:
        try:
            chain = add_reasoning_chain(premise_ids, prop["id"], explanation=explanation)
        except Exception:
            chain = None
    return {"proposition": prop, "chain": chain}


def _clean_math_str(s: str) -> str:
    t = s.strip()
    t = re.sub(r"^\$+|\$+$", "", t).strip()
    t = t.replace("\\left", "").replace("\\right", "")
    t = t.replace("\\cdot", "*").replace("\\times", "*")
    t = re.sub(r"\\frac\{([^{}]+)\}\{([^{}]+)\}", r"((\1)/(\2))", t)
    t = re.sub(r"\\sqrt\{([^{}]+)\}", r"sqrt(\1)", t)
    t = t.replace("^", "**")
    return t


def tool_verify_math_answer(
    expected_answer: str,
    *,
    user_answer: str = "",
    canvas_image: str | None = None,
    paths_json: str | None = None,
) -> dict[str, Any]:
    """Verify typed or Math Canvas answer via ONNX OCR + SymPy equivalence."""
    recognized = user_answer.strip()
    ocr_engine = "typed"

    if canvas_image:
        try:
            from backend.math.ocr_service import recognize_canvas

            ocr_res = recognize_canvas(canvas_image=canvas_image, paths_json=paths_json)
            latex = str(ocr_res.get("latex") or ocr_res.get("text") or "").strip()
            if latex:
                recognized = latex
                ocr_engine = str(ocr_res.get("engine") or "onnx_ocr")
        except Exception as exc:
            return {
                "correct": False,
                "recognized": recognized,
                "expected": expected_answer,
                "engine": "ocr_error",
                "detail": str(exc),
            }

    if not recognized:
        return {
            "correct": False,
            "recognized": "",
            "expected": expected_answer,
            "engine": ocr_engine,
            "detail": "No answer detected.",
        }

    # Direct normalized string match first
    exp_clean = _clean_math_str(expected_answer)
    rec_clean = _clean_math_str(recognized)
    if rec_clean.replace(" ", "").lower() == exp_clean.replace(" ", "").lower():
        return {
            "correct": True,
            "recognized": recognized,
            "expected": expected_answer,
            "engine": ocr_engine,
            "detail": "Exact match",
        }

    # SymPy symbolic equivalence check
    try:
        import sympy as sp

        def _parse(expr_s: str):
            if "=" in expr_s:
                lhs, rhs = expr_s.split("=", 1)
                return sp.simplify(sp.sympify(lhs) - sp.sympify(rhs))
            return sp.sympify(expr_s)

        e1 = _parse(exp_clean)
        e2 = _parse(rec_clean)
        diff = sp.simplify(e1 - e2)
        is_eq = bool(diff == 0)
        if not is_eq and "=" in exp_clean and "=" in rec_clean:
            # e.g. x=4 vs 4=x
            is_eq = bool(sp.simplify(e1 + e2) == 0)
        return {
            "correct": is_eq,
            "recognized": recognized,
            "expected": expected_answer,
            "engine": f"{ocr_engine}+sympy",
            "detail": "Symbolically equivalent" if is_eq else f"Simplified diff: {diff}",
        }
    except Exception as exc:
        return {
            "correct": False,
            "recognized": recognized,
            "expected": expected_answer,
            "engine": ocr_engine,
            "detail": f"Could not symbolically verify ({exc}); pass to agent for grading.",
        }
