"""Durable local storage for LearnHarness sessions and unified data/notes/."""

from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STUDY_ROOT = Path(__file__).resolve().parents[2]
HARNESS_DIR = STUDY_ROOT / "data" / "learn_harness"
SESSIONS_DIR = HARNESS_DIR / "sessions"
NOTES_ROOT = STUDY_ROOT / "data" / "notes"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _ensure_dirs() -> None:
    SESSIONS_DIR.mkdir(parents=True, exist_ok=True)
    NOTES_ROOT.mkdir(parents=True, exist_ok=True)


def _session_path(session_id: str) -> Path:
    safe = re.sub(r"[^a-zA-Z0-9_-]", "", session_id)
    if not safe:
        raise ValueError("Invalid session_id")
    return SESSIONS_DIR / f"{safe}.json"


def list_sessions() -> list[dict[str, Any]]:
    _ensure_dirs()
    out: list[dict[str, Any]] = []
    for p in sorted(SESSIONS_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            out.append(
                {
                    "id": data.get("id", p.stem),
                    "title": data.get("title") or data.get("topic") or "Untitled session",
                    "topic": data.get("topic", ""),
                    "phase": data.get("phase", "probe"),
                    "provider": data.get("provider", "auto"),
                    "model": data.get("model", ""),
                    "turn_count": len(data.get("turns", [])),
                    "side_count": len(data.get("side_threads", [])),
                    "has_plan": bool(data.get("plan_mermaid")),
                    "created_at": data.get("created_at"),
                    "updated_at": data.get("updated_at"),
                }
            )
        except Exception:
            continue
    return out


def get_session(session_id: str) -> dict[str, Any] | None:
    _ensure_dirs()
    p = _session_path(session_id)
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def save_session(record: dict[str, Any]) -> dict[str, Any]:
    _ensure_dirs()
    record["updated_at"] = _now_iso()
    p = _session_path(record["id"])
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)
    return record


def normalize_scope_folder(folder: str | None) -> str:
    """Return a safe relative folder inside data/notes/ ('' means whole library)."""
    cleaned = (folder or "").replace("\\", "/").strip().strip("/")
    if not cleaned or ".." in cleaned.split("/") or cleaned.lower().startswith("rules"):
        return ""
    return cleaned


def list_note_folders() -> list[dict[str, Any]]:
    """Every folder under data/notes/ (excluding hidden and rules/) with its Markdown note count."""
    _ensure_dirs()
    out: list[dict[str, Any]] = []
    for d in sorted(NOTES_ROOT.rglob("*")):
        if not d.is_dir():
            continue
        rel = d.relative_to(NOTES_ROOT).as_posix()
        parts = rel.split("/")
        if any(p.startswith(".") or p.lower() == "rules" for p in parts):
            continue
        count = sum(1 for f in d.iterdir() if f.is_file() and f.suffix.lower() in (".md", ".markdown"))
        out.append({"path": rel, "name": d.name, "depth": len(parts) - 1, "notes": count})
    return out


def create_session(
    topic: str,
    *,
    title: str | None = None,
    phase: str = "probe",
    provider: str = "auto",
    model: str = "",
    attached_notes: list[str] | None = None,
    attached_files: list[str] | None = None,
    scope_folder: str | None = None,
) -> dict[str, Any]:
    _ensure_dirs()
    sid = f"lh_{uuid.uuid4().hex[:10]}"
    now = _now_iso()
    rec: dict[str, Any] = {
        "id": sid,
        "title": (title or topic or "New Learning Session").strip()[:120],
        "topic": topic.strip(),
        "phase": phase if phase in ("probe", "teach", "practice") else "probe",
        "provider": provider or "auto",
        "model": model or "",
        "scope_folder": normalize_scope_folder(scope_folder),
        "plan_mermaid": "",
        "plan_steps": [],
        "active_problem": None,
        "active_check": None,
        "attached_notes": list(attached_notes or []),
        "attached_files": list(attached_files or []),
        "generated_notes": [],
        "turns": [],
        "side_threads": [],
        "calibration_stats": {
            "total_rated": 0,
            "overconfident_misses": 0,
            "underconfident_hits": 0,
            "well_calibrated": 0,
        },
        "usage": {"turns": 0, "approx_chars": 0},
        "created_at": now,
        "updated_at": now,
    }
    return save_session(rec)


def search_past_sessions(
    topic: str = "",
    query: str = "",
    *,
    exclude_session_id: str | None = None,
    limit: int = 4,
) -> list[dict[str, Any]]:
    """Lightweight cross-session memory: find relevant past learner turns & diagnoses."""
    _ensure_dirs()
    terms = [
        w.lower()
        for w in re.findall(r"[A-Za-z0-9]{3,}", f"{topic} {query}")
        if w.lower() not in {"the", "and", "for", "with", "that", "this", "what", "how", "why", "from"}
    ]
    if not terms:
        return []
    hits: list[tuple[int, dict[str, Any]]] = []
    for p in sorted(SESSIONS_DIR.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True)[:35]:
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        sid = data.get("id", p.stem)
        if exclude_session_id and sid == exclude_session_id:
            continue
        s_topic = str(data.get("topic") or "")
        s_title = str(data.get("title") or s_topic)
        topic_bonus = 3 if any(t in s_topic.lower() for t in terms[:4]) else 0
        for turn in data.get("turns", [])[-12:]:
            blob = " ".join(
                filter(
                    None,
                    [
                        str(turn.get("content") or ""),
                        str(turn.get("think_out_loud") or ""),
                    ],
                )
            )
            low = blob.lower()
            score = topic_bonus + sum(1 for t in set(terms) if t in low)
            if score >= 2:
                snippet = re.sub(r"\s+", " ", blob).strip()[:240]
                hits.append(
                    (
                        score,
                        {
                            "session_id": sid,
                            "title": s_title,
                            "topic": s_topic,
                            "role": turn.get("role", "user"),
                            "phase": turn.get("phase", ""),
                            "confidence": turn.get("confidence"),
                            "calibration": turn.get("calibration"),
                            "snippet": snippet,
                        },
                    )
                )
    hits.sort(key=lambda x: x[0], reverse=True)
    return [h[1] for h in hits[:limit]]


def export_session_markdown(session: dict[str, Any]) -> str:
    """Export a readable Markdown transcript (answers, think-out-loud, confidence, plan, checks)."""
    lines: list[str] = [
        f"# {session.get('title') or session.get('topic') or 'LearnHarness Session'}",
        "",
        f"- **Topic:** {session.get('topic', '')}",
        f"- **Phase:** {session.get('phase', 'probe')}",
        f"- **Updated:** {session.get('updated_at', '')}",
    ]
    cal = session.get("calibration_stats") or {}
    if cal.get("total_rated"):
        lines.append(
            f"- **Confidence Calibration:** {cal.get('total_rated', 0)} rated · "
            f"{cal.get('well_calibrated', 0)} calibrated · "
            f"{cal.get('overconfident_misses', 0)} overconfident misses · "
            f"{cal.get('underconfident_hits', 0)} fragile guesses"
        )
    lines.append("")

    if session.get("plan_mermaid"):
        lines.extend(["## Lesson Plan DAG", "", "```mermaid", session["plan_mermaid"], "```", ""])

    lines.extend(["## Transcript", ""])
    conf_names = {1: "Guess", 2: "Unsure", 3: "Okay", 4: "Confident", 5: "Certain"}
    for t in session.get("turns", []):
        role = "Learner" if t.get("role") == "user" else f"Tutor ({t.get('phase', '')})"
        meta_bits: list[str] = []
        if t.get("confidence"):
            c = int(t["confidence"])
            meta_bits.append(f"Confidence {c}/5 ({conf_names.get(c, '')})")
        if t.get("calibration"):
            meta_bits.append(str(t["calibration"]))
        meta = f" — {' · '.join(meta_bits)}" if meta_bits else ""
        lines.append(f"### {role}{meta}")
        lines.append("")
        if t.get("think_out_loud"):
            lines.append(f"> **Think out loud:** {t['think_out_loud']}")
            lines.append("")
        lines.append(str(t.get("content") or "").strip())
        lines.append("")

    if session.get("side_threads"):
        lines.extend(["## Side Questions", ""])
        for sq in session["side_threads"]:
            lines.append(f"- **Excerpt:** _{sq.get('selected_text', '')}_")
            lines.append(f"  - **Q:** {sq.get('question', '')}")
            lines.append(f"  - **A:** {sq.get('answer', '')}")
        lines.append("")

    return "\n".join(lines).strip() + "\n"


def delete_session(session_id: str) -> bool:
    p = _session_path(session_id)
    if p.exists():
        p.unlink()
        return True
    return False


# ── Unified data/notes/ helpers (shared with wearables_hub.py & Android) ──


def resolve_note_path(rel_path: str) -> Path:
    """Resolve a relative path safely inside data/notes/."""
    _ensure_dirs()
    cleaned = rel_path.replace("\\", "/").lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise ValueError("Invalid note path")
    target = (NOTES_ROOT / cleaned).resolve()
    root_resolved = NOTES_ROOT.resolve()
    if target != root_resolved and root_resolved not in target.parents:
        raise ValueError("Path escapes data/notes/")
    return target


def list_notes_tree() -> list[dict[str, Any]]:
    """Return nested folder/file tree matching wearables_hub /notes/tree."""
    _ensure_dirs()

    def _walk(folder: Path, prefix: str) -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = []
        items = sorted(folder.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower()))
        for item in items:
            if item.name.startswith("."):
                continue
            rel = f"{prefix}/{item.name}" if prefix else item.name
            if item.is_dir():
                children = _walk(item, rel)
                entries.append(
                    {"name": item.name, "path": rel, "type": "dir", "children": children}
                )
            elif item.suffix.lower() in (".md", ".txt", ".markdown"):
                entries.append(
                    {
                        "name": item.name,
                        "path": rel,
                        "type": "file",
                        "size": item.stat().st_size,
                        "mtime": int(item.stat().st_mtime),
                    }
                )
        return entries

    return _walk(NOTES_ROOT, "")


def read_note_file(rel_path: str) -> dict[str, Any]:
    target = resolve_note_path(rel_path)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(rel_path)
    content = target.read_text(encoding="utf-8", errors="replace")
    return {
        "path": rel_path.replace("\\", "/").lstrip("/"),
        "name": target.name,
        "content": content,
        "mtime": int(target.stat().st_mtime),
    }


def write_note_file(rel_path: str, content: str, *, mode: str = "overwrite") -> dict[str, Any]:
    rel = rel_path.replace("\\", "/").lstrip("/")
    if not rel.lower().endswith((".md", ".txt", ".markdown")):
        rel = f"{rel}.md"
    target = resolve_note_path(rel)
    target.parent.mkdir(parents=True, exist_ok=True)
    if mode == "append" and target.exists():
        existing = target.read_text(encoding="utf-8", errors="replace")
        final = existing.rstrip() + "\n\n" + content.lstrip()
    else:
        final = content
    target.write_text(final, encoding="utf-8")
    return {
        "path": rel,
        "name": target.name,
        "bytes": len(final.encode("utf-8")),
        "mtime": int(target.stat().st_mtime),
    }
