"""Persistent Final Note Generation Rules shared by Transcript Studio & LearnHarness Agent.

Editable by the user (UI), AI refinement endpoint, or the LearnHarness agent (`update_note_rules` tool).
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any

from backend.learn_harness.store import HARNESS_DIR

RULES_PATH = HARNESS_DIR / "note_generation_rules.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def default_note_rules() -> dict[str, Any]:
    return {
        "version": 1,
        "updated_by": "default",
        "updated_at": _now_iso(),
        "last_change_note": "Initial default rules",
        "style_preset": "exam_rigorous",
        "required_sections": [
            "Core Concepts & Definitions",
            "Key Formulas & Derivations",
            "Visual Concept Map (Mermaid)",
            "Worked Examples / Pitfalls",
            "Self-Check Questions",
        ],
        "rules": [
            "Stay strictly grounded in the source transcript or lesson — do not invent unverified facts.",
            "Format all math using KaTeX-compatible LaTeX ($...$ inline, $$...$$ display).",
            "Include at least one compact ```mermaid``` graph TD diagram showing how concepts connect.",
            "Use scannable structure: bold lead-ins, concise bullets, and comparison tables where helpful.",
            "End with 3–5 active-recall Self-Check Questions (with brief collapsible or inline answer hints).",
        ],
        "custom_instructions": "",
        "history": [],
    }


def load_note_rules() -> dict[str, Any]:
    HARNESS_DIR.mkdir(parents=True, exist_ok=True)
    if not RULES_PATH.exists():
        data = default_note_rules()
        _write_raw(data)
        return data
    try:
        data = json.loads(RULES_PATH.read_text(encoding="utf-8"))
        base = default_note_rules()
        for k, v in base.items():
            data.setdefault(k, v)
        return data
    except Exception:
        return default_note_rules()


def _write_raw(data: dict[str, Any]) -> dict[str, Any]:
    HARNESS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = RULES_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, RULES_PATH)
    return data


def update_note_rules(
    *,
    rules: list[str] | None = None,
    add_rules: list[str] | None = None,
    remove_rules: list[str] | None = None,
    required_sections: list[str] | None = None,
    style_preset: str | None = None,
    custom_instructions: str | None = None,
    updated_by: str = "user",
    change_note: str = "",
) -> dict[str, Any]:
    """Update final note generation rules while keeping a bounded version history."""
    current = load_note_rules()
    snapshot = {
        "version": current.get("version", 1),
        "updated_by": current.get("updated_by", "default"),
        "updated_at": current.get("updated_at"),
        "last_change_note": current.get("last_change_note", ""),
        "style_preset": current.get("style_preset", "exam_rigorous"),
        "required_sections": list(current.get("required_sections", [])),
        "rules": list(current.get("rules", [])),
        "custom_instructions": current.get("custom_instructions", ""),
    }

    next_rules = list(current.get("rules", []))
    if rules is not None:
        next_rules = [r.strip() for r in rules if isinstance(r, str) and r.strip()]
    if add_rules:
        existing_lower = {r.lower() for r in next_rules}
        for r in add_rules:
            cleaned = str(r).strip()
            if cleaned and cleaned.lower() not in existing_lower:
                next_rules.append(cleaned)
                existing_lower.add(cleaned.lower())
    if remove_rules:
        rem_lower = [str(r).strip().lower() for r in remove_rules if str(r).strip()]
        next_rules = [
            r for r in next_rules if not any(rem in r.lower() for rem in rem_lower)
        ]

    current["rules"] = next_rules
    if required_sections is not None:
        current["required_sections"] = [
            s.strip() for s in required_sections if isinstance(s, str) and s.strip()
        ]
    if style_preset is not None and style_preset.strip():
        current["style_preset"] = style_preset.strip()[:60]
    if custom_instructions is not None:
        current["custom_instructions"] = custom_instructions.strip()[:3000]

    history = list(current.get("history", []))
    history.insert(0, snapshot)
    current["history"] = history[:15]
    current["version"] = int(current.get("version", 1)) + 1
    current["updated_by"] = updated_by
    current["updated_at"] = _now_iso()
    current["last_change_note"] = change_note.strip()[:240] or f"Updated by {updated_by}"
    return _write_raw(current)


def reset_note_rules() -> dict[str, Any]:
    current = load_note_rules()
    fresh = default_note_rules()
    fresh["version"] = int(current.get("version", 1)) + 1
    fresh["updated_by"] = "user"
    fresh["last_change_note"] = "Reset to default rules"
    fresh["history"] = list(current.get("history", []))[:14]
    return _write_raw(fresh)


def format_rules_for_prompt(rules_doc: dict[str, Any] | None = None) -> str:
    doc = rules_doc or load_note_rules()
    sections = doc.get("required_sections") or []
    rules = doc.get("rules") or []
    custom = (doc.get("custom_instructions") or "").strip()

    lines = [
        f"Style preset: {doc.get('style_preset', 'exam_rigorous')} (rules v{doc.get('version', 1)}, last updated by {doc.get('updated_by', 'default')})",
    ]
    if sections:
        lines.append("Required sections (in order): " + " → ".join(sections))
    if rules:
        lines.append("Final Note Generation Rules:")
        for idx, r in enumerate(rules, 1):
            lines.append(f"  {idx}. {r}")
    if custom:
        lines.append(f"Additional custom instructions:\n{custom}")
    return "\n".join(lines)
