"""Three-role LearnHarness state machine: Prober -> Teacher -> Practitioner + Side Questions."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

from backend.learn_harness.graph import query_graph
from backend.learn_harness.note_rules import format_rules_for_prompt
from backend.learn_harness.tools import (
    tool_add_bank_question,
    tool_read_attached_file,
    tool_record_proposition,
    tool_update_note_rules,
    tool_write_note,
)

# Kept for older imports/tests; extraction uses the brace-aware scanner below.
ACTION_RE = re.compile(r"<<<(ACTION|TOOL|PROBLEM|CHECK)\s*(\{[\s\S]*?\})\s*>>>", re.MULTILINE)
_BLOCK_OPEN_RE = re.compile(r"<<<(ACTION|TOOL|PROBLEM|CHECK)\b", re.IGNORECASE)
_JSON_SIMPLE_ESCAPES = set('"\\/')

CONFIDENCE_LABELS = {
    1: "Guess",
    2: "Unsure",
    3: "Okay",
    4: "Confident",
    5: "Certain",
}


def _graph_context(topic: str, scope: str = "") -> str:
    g = query_graph(topic=topic, limit=60 if scope else 18)
    props = g.get("propositions", [])
    if scope:
        props = [p for p in props if str(p.get("source_note") or "").startswith(scope + "/")][:18]
    if not props:
        return "Knowledge Graph: (empty for this topic — start fresh)."
    lines = ["Known Knowledge Graph propositions (gaps listed first):"]
    for p in props:
        lines.append(
            f"- [{p['status']} | mastery={p['mastery']} | conf={p.get('confidence', 0.5)}] {p['statement']} (id={p['id']})"
        )
    return "\n".join(lines)


def _scope_context(scope: str, user_text: str, *, max_notes: int = 3, max_chars: int = 1800) -> str:
    """Load the most relevant notes inside the scoped folder so the tutor teaches from them."""
    from backend.learn_harness.store import NOTES_ROOT

    folder = NOTES_ROOT / scope
    if not folder.is_dir():
        return f"## Learning Scope\nScoped folder '{scope}' was not found; teach generally."
    files = [p for p in folder.rglob("*.md") if p.is_file()]
    terms = {w.lower() for w in re.findall(r"[A-Za-z]{4,}", user_text)}

    def _rank(p: Path) -> tuple[int, float]:
        try:
            text = p.read_text(encoding="utf-8", errors="replace")[:4000].lower()
        except Exception:
            text = ""
        return (sum(1 for t in terms if t in text), p.stat().st_mtime)

    ranked = sorted(files, key=_rank, reverse=True)[:max_notes]
    blocks = [
        f"### {p.relative_to(NOTES_ROOT).as_posix()}\n"
        + p.read_text(encoding="utf-8", errors="replace")[:max_chars]
        for p in ranked
    ]
    return (
        f"## Learning Scope: data/notes/{scope}/\n"
        "The learner chose to study ONLY this notes folder. Teach from its terminology, examples, "
        "and notation; do not introduce unrelated topics from other folders.\n\n"
        + "\n\n".join(blocks)
    )


def _side_questions_context(session: dict[str, Any]) -> str:
    threads = session.get("side_threads") or []
    if not threads:
        return ""
    lines = ["## Recent Side Questions Asked by Learner (for awareness — do not derail the plan):"]
    for st in threads[-4:]:
        lines.append(
            f"- On \"{str(st.get('selected_text') or '')[:90]}\": Q: {st.get('question', '')} -> A: {str(st.get('answer') or '')[:180]}"
        )
    return "\n".join(lines)


def _attachments_context(session: dict[str, Any]) -> str:
    parts: list[str] = []
    for n in session.get("attached_notes", [])[:3]:
        res = tool_read_attached_file(n, max_chars=2800)
        if res.get("content"):
            parts.append(f"### Attached Note: {n}\n{res['content']}")
    for f in session.get("attached_files", [])[:2]:
        res = tool_read_attached_file(f, max_chars=2200)
        if res.get("content"):
            parts.append(f"### Attached File: {f}\n{res['content']}")
    return "\n\n".join(parts)


def build_system_prompt(session: dict[str, Any]) -> str:
    phase = session.get("phase", "probe")
    topic = session.get("topic", "General")
    graph_ctx = _graph_context(topic, str(session.get("scope_folder") or "").strip("/"))
    attach_ctx = _attachments_context(session)

    note_rules_ctx = format_rules_for_prompt()

    common_tools = f"""
You can invoke structured actions/tools by emitting a single-line or multi-line block at the end of your reply:
- Pose a broad-spectrum interactive Check card (works for ANY subject — Math, Science, CS, History, Languages; options/reference answer stay hidden until the learner submits with their Confidence 1–5 & Think out loud). Inside <<<...>>> JSON, escape every LaTeX backslash (`$P(A \\cup B)$`, `$\\frac{{a}}{{b}}$`) so the question card can render:

  - Multiple-choice check:
    <<<CHECK {{"mode":"mcq","concept":"short concept name","question":"...","options":["Option A","Option B","Option C","Option D"],"correct_index":1,"why":"Clear 1-3 sentence explanation revealed after submission"}}>>>
  - Free-recall / explain check:
    <<<CHECK {{"mode":"recall","concept":"short concept name","question":"In your own words, why does ...?","reference_answer":"Concise model answer revealed after submission","why":"Key intuition to verify"}}>>>
- Save a structured Markdown note into data/notes/ (MUST follow the active Final Note Generation Rules below):
  <<<TOOL {{"name":"write_note","path":"learn/topic_slug.md","content":"# Title\\n...","mode":"overwrite"}}>>>
- Update the shared Final Note Generation Rules used by both Transcript Studio and LearnHarness (when the user asks to change note format/style, or when you discover a study preference):
  <<<TOOL {{"name":"update_note_rules","add_rules":["..."],"remove_rules":[],"required_sections":null,"style_preset":null,"custom_instructions":null,"change_note":"why the rules were updated"}}>>>
- Record a proposition into the persistent Knowledge Graph:
  <<<TOOL {{"name":"record_proposition","statement":"...","topic":"...","status":"probed|taught|mastered|gap","confidence":0.8,"mastery":0.7,"premise_ids":[]}}>>>
- Add a verified practice question into the custom Math Question Bank:
  <<<TOOL {{"name":"add_bank_question","topic":"...","prompt":"...","expected_answer":"...","explanation":"...","difficulty":2,"tags":["harness"]}}>>>

Confidence Calibration Doctrine (CRITICAL):
- The learner reports self-reported Confidence (1=Guess .. 5=Certain) and Think out loud reasoning.
- High confidence (4-5) + WRONG answer = **Overconfident Misconception**: immediately record status="gap" and repair the root confusion before building anything on top of it!
- Low confidence (1-2) + RIGHT answer = **Fragile Guess**: praise the intuition, explain why it works, and reinforce with a quick follow-up instead of assuming mastery.
- High confidence (4-5) + RIGHT answer with sound reasoning = strong understanding; record status="mastered" and advance.

Active Final Note Generation Rules:
{note_rules_ctx}

Use LaTeX ($...$ for inline, $$...$$ for display) when helpful. Keep replies crisp, concrete, and Socratic — never wall-of-text lecture.
"""

    if phase == "probe":
        role_prompt = f"""You are the **Prober** in CALT LearnHarness.
Topic: {topic}
Goal: Quickly measure where the learner's understanding ends on each prerequisite before building a lesson plan.
Rules:
1. Ask 1 focused diagnostic question at a time — prefer emitting a `<<<CHECK ...>>>` card (mcq or recall) so the learner can answer with Confidence (1–5) + Think out loud.
2. Probe conceptual reasoning, not memorized formulas.
3. Record key propositions and gaps you discover using `record_proposition`.
4. After 2–3 exchanges (or sooner if the learner's level is clear), hand off to the Teacher by emitting:
   <<<ACTION {{"type":"probe_done","summary":"brief diagnosis","gaps":["gap 1","gap 2"]}}>>>
"""
    elif phase == "teach":
        plan_block = (
            f"Current Mermaid Plan DAG:\n```mermaid\n{session['plan_mermaid']}\n```"
            if session.get("plan_mermaid")
            else "No Plan DAG yet — on your VERY FIRST Teacher turn, emit a Mermaid `graph TD` dependency DAG using:\n"
            '<<<ACTION {"type":"plan_init","mermaid":"graph TD\\n  A[Foundations] --> B[Core Idea]\\n  B --> C[Application]","steps":["Foundations","Core Idea","Application"]}>>>'
        )
        role_prompt = f"""You are the **Teacher** in CALT LearnHarness.
Topic: {topic}
{plan_block}
Goal: Teach one atomic reasoning step at a time from the Plan DAG so the goal feels obviously true, not merely familiar.
Rules:
1. Build on something the learner already understands. Give crisp intuition + concrete example.
2. End every teaching step with an interactive `<<<CHECK ...>>>` prediction or check-for-understanding card (mcq or recall). Repair confusions before building on them.
3. Update the Knowledge Graph with `record_proposition` as concepts click, and offer to save a crisp summary note via `write_note`.
4. Once the learner has grasped the planned steps (or asks to practice), transition to Practitioner via:
   <<<ACTION {{"type":"teach_done","summary":"what was covered"}}>>>
"""
    else:
        role_prompt = f"""You are the **Practitioner** in CALT LearnHarness.
Topic: {topic}
Goal: Build durable transfer through varied practice problems targeting Knowledge Graph gaps (works across ALL subjects, not just math).
Rules:
1. Present ONE well-calibrated problem at a time and commit your answer & solution steps up front (the UI keeps `solution_steps` hidden until concluded):
   <<<PROBLEM {{"prompt":"...","expected_answer":"concise target answer","solution_steps":"Step-by-step worked solution revealed on conclude","topic":"{topic}","hint":"One gentle nudge without giving away the answer","use_canvas":false}}>>>
   Set `"use_canvas": true` ONLY for symbolic/handwritten math/physics equation problems; set `"use_canvas": false` for conceptual, CS, biology, history, or language problems.
2. When the learner submits their attempt (with Confidence + Think out loud or Math Canvas), diagnose their reasoning step-by-step, update `record_proposition` (`mastered` or `gap`), and adapt the next problem or hint.
3. Save high-value math problems to the custom Question Bank with `add_bank_question`.
4. When the learner resolves the problem or wants to wrap up, emit:
   <<<ACTION {{"type":"conclude","summary":"session takeaways and mastery update"}}>>>
"""

    sections = [role_prompt.strip(), common_tools.strip(), graph_ctx]
    scope = str(session.get("scope_folder") or "").strip("/")
    if scope:
        sections.append(_scope_context(scope, session.get("topic", "")))
    side_ctx = _side_questions_context(session)
    if side_ctx:
        sections.append(side_ctx)
    if attach_ctx:
        sections.append(attach_ctx)
    return "\n\n".join(sections)


def build_chat_messages(
    session: dict[str, Any],
    user_text: str,
    think_out_loud: str = "",
    confidence: int | None = None,
    calibration: str | None = None,
) -> list[dict[str, str]]:
    sys_prompt = build_system_prompt(session)
    scope = str(session.get("scope_folder") or "").strip("/")
    try:
        from backend.learn_harness.rag import notes_rag

        rag_res = notes_rag.search(f"{session.get('topic', '')} {user_text}", limit=12 if scope else 3)
        hits = rag_res.get("results") or []
        if scope:
            hits = [h for h in hits if str(h.get("path", "")).startswith(scope + "/")][:3]
        if hits:
            ctx_lines = [
                f"- [{h['path']} ({h['kind']}, score {h['score']:.2f})]: {h['snippet'][:280].replace(chr(10), ' ')}"
                for h in hits
            ]
            sys_prompt += "\n\n## Retrieved Notes Context (Offline RAG)\n" + "\n".join(ctx_lines)
    except Exception:
        pass
    try:
        from backend.learn_harness.store import search_past_sessions

        mem_hits = search_past_sessions(
            topic=str(session.get("topic") or ""),
            query=user_text,
            exclude_session_id=session.get("id"),
            limit=3,
        )
        if mem_hits:
            mem_lines = [
                f"- [Past session '{m['title']}' ({m['role']}/{m['phase']}"
                + (f", conf {m['confidence']}/5" if m.get("confidence") else "")
                + f")]: {m['snippet']}"
                for m in mem_hits
            ]
            sys_prompt += "\n\n## Relevant Past Session Memory\n" + "\n".join(mem_lines)
    except Exception:
        pass

    def _format_user_turn(
        text: str, tol: str = "", conf: int | None = None, cal: str | None = None
    ) -> str:
        parts: list[str] = []
        if conf is not None:
            c = max(1, min(5, int(conf)))
            cal_bit = f" | Calibration: {cal}" if cal else ""
            parts.append(f"[Self-reported confidence: {c}/5 ({CONFIDENCE_LABELS.get(c, '')}){cal_bit}]")
        if tol.strip():
            parts.append(f"[Think out loud]: {tol.strip()}")
        parts.append(f"[Answer]: {text.strip()}" if parts else text.strip())
        return "\n\n".join(parts)

    msgs: list[dict[str, str]] = [{"role": "system", "content": sys_prompt}]
    for t in session.get("turns", [])[-16:]:
        role = t.get("role", "user")
        content = t.get("content", "")
        if role == "user":
            content = _format_user_turn(
                content,
                tol=str(t.get("think_out_loud") or ""),
                conf=t.get("confidence"),
                cal=t.get("calibration"),
            )
        if content:
            msgs.append({"role": role if role in ("user", "assistant") else "user", "content": content})

    msgs.append(
        {
            "role": "user",
            "content": _format_user_turn(user_text, tol=think_out_loud, conf=confidence, cal=calibration),
        }
    )
    return msgs


def build_side_question_messages(
    session: dict[str, Any], selected_text: str, question: str
) -> list[dict[str, str]]:
    return [
        {
            "role": "system",
            "content": (
                f"You are answering a quick non-blocking Side Question during a CALT LearnHarness "
                f"session on '{session.get('topic', 'General')}'. Be concise (3-6 sentences), "
                "use LaTeX when helpful, and do not change the main lesson plan."
            ),
        },
        {
            "role": "user",
            "content": (
                f"Highlighted excerpt:\n> {selected_text.strip()}\n\n"
                f"Side question: {question.strip()}"
            ),
        },
    ]


def validate_mermaid_dag(mermaid_code: str) -> str:
    code = mermaid_code.strip()
    if code.startswith("```"):
        code = re.sub(r"^```(?:mermaid)?\s*", "", code)
        code = re.sub(r"\s*```$", "", code)
    if not re.match(r"^(graph|flowchart)\s+(TD|TB|LR|RL|BT)", code):
        code = "graph TD\n" + code
    return code.strip()


def _json_object_end(text: str, start: int) -> int | None:
    """Return the index just after a JSON object, tolerating raw LaTeX backslashes."""
    if start >= len(text) or text[start] != "{":
        return None
    depth = 0
    in_str = False
    escape = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
    return None


def repair_llm_json(raw: str) -> str:
    """Make model JSON parseable: escape raw LaTeX, raw newlines, and keep valid escapes."""
    out: list[str] = []
    i = 0
    in_str = False
    n = len(raw)
    while i < n:
        ch = raw[i]
        if not in_str:
            if ch == '"':
                in_str = True
            out.append(ch)
            i += 1
            continue
        if ch == '"':
            in_str = False
            out.append(ch)
            i += 1
            continue
        if ch == "\n":
            out.append("\\n")
            i += 1
            continue
        if ch == "\r":
            out.append("\\r")
            i += 1
            continue
        if ch == "\t":
            out.append("\\t")
            i += 1
            continue
        if ch != "\\":
            out.append(ch)
            i += 1
            continue
        if i + 1 >= n:
            out.append("\\\\")
            i += 1
            continue
        nxt = raw[i + 1]
        if nxt in _JSON_SIMPLE_ESCAPES:
            out.append("\\")
            out.append(nxt)
            i += 2
            continue
        if nxt == "u" and i + 5 < n and re.fullmatch(r"[0-9a-fA-F]{4}", raw[i + 2 : i + 6]):
            out.append(raw[i : i + 6])
            i += 6
            continue
        if nxt in "bfnrt":
            after = raw[i + 2] if i + 2 < n else ""
            if after.isalpha():
                # \frac \times \neq \beta \rho — LaTeX, not a JSON control escape.
                out.append("\\\\")
                out.append(nxt)
                i += 2
                continue
            out.append("\\")
            out.append(nxt)
            i += 2
            continue
        out.append("\\\\")
        out.append(nxt)
        i += 2
    return "".join(out)


def _strip_trailing_commas(text: str) -> str:
    out: list[str] = []
    in_str = False
    escape = False
    i = 0
    while i < len(text):
        ch = text[i]
        if in_str:
            out.append(ch)
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < len(text) and text[j] in " \t\r\n":
                j += 1
            if j < len(text) and text[j] in "}]":
                i += 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def loads_llm_json(payload: str) -> Any:
    """Parse model JSON, repairing the LaTeX/backslash mistakes that drop question cards."""
    last_err: Exception | None = None
    repaired = repair_llm_json(payload)
    for candidate in (payload, repaired, _strip_trailing_commas(payload), _strip_trailing_commas(repaired)):
        try:
            return json.loads(candidate)
        except Exception as exc:
            last_err = exc
    assert last_err is not None
    raise last_err


def iter_structured_blocks(raw_reply: str) -> list[tuple[int, int, str, str]]:
    """Find <<<KIND {json}>>> spans. Returns (start, end, kind, payload)."""
    found: list[tuple[int, int, str, str]] = []
    pos = 0
    while True:
        match = _BLOCK_OPEN_RE.search(raw_reply, pos)
        if not match:
            break
        kind = match.group(1).upper()
        i = match.end()
        while i < len(raw_reply) and raw_reply[i].isspace():
            i += 1
        if raw_reply.startswith("```", i):
            nl = raw_reply.find("\n", i)
            if nl != -1:
                i = nl + 1
                while i < len(raw_reply) and raw_reply[i].isspace():
                    i += 1
        if i >= len(raw_reply) or raw_reply[i] != "{":
            pos = match.end()
            continue
        obj_end = _json_object_end(raw_reply, i)
        if obj_end is None:
            pos = match.end()
            continue
        j = obj_end
        while j < len(raw_reply) and raw_reply[j].isspace():
            j += 1
        if raw_reply.startswith("```", j):
            j += 3
            while j < len(raw_reply) and raw_reply[j].isspace():
                j += 1
        if raw_reply.startswith(">>>", j):
            end = j + 3
        elif j >= len(raw_reply):
            end = obj_end
        else:
            pos = match.end()
            continue
        found.append((match.start(), end, kind, raw_reply[i:obj_end]))
        pos = end
    return found


def apply_structured_blocks(
    session: dict[str, Any], raw_reply: str
) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]]]:
    """Extract <<<ACTION|TOOL|PROBLEM ...>>> blocks, execute tools, mutate session, return clean text."""
    actions: list[dict[str, Any]] = []
    tool_results: list[dict[str, Any]] = []
    applied_spans: list[tuple[int, int]] = []

    for start, end, kind, payload_str in iter_structured_blocks(raw_reply):
        try:
            payload = loads_llm_json(payload_str)
        except Exception as exc:
            log.warning("LearnHarness %s block JSON failed: %s", kind, exc)
            continue
        if not isinstance(payload, dict):
            log.warning("LearnHarness %s block was not a JSON object", kind)
            continue
        applied_spans.append((start, end))

        if kind == "ACTION":
            atype = str(payload.get("type") or "")
            actions.append(payload)
            if atype == "probe_done":
                session["phase"] = "teach"
                attached = [n for n in (session.get("attached_notes") or []) if n]
                note_for_graph = attached[0] if attached else None
                for g in payload.get("gaps", []) or []:
                    if isinstance(g, str) and g.strip():
                        tool_record_proposition(
                            g.strip(),
                            topic=session.get("topic", "General"),
                            status="gap",
                            confidence=0.7,
                            mastery=0.2,
                            source_session_id=session["id"],
                            source_note=note_for_graph,
                        )
            elif atype == "teach_done" and session.get("attached_notes"):
                tool_record_proposition(
                    f"Taught: {session.get('topic', 'General')}",
                    topic=session.get("topic", "General"),
                    status="taught",
                    confidence=0.7,
                    mastery=0.6,
                    source_session_id=session["id"],
                    source_note=str(session["attached_notes"][0]),
                )
            elif atype == "plan_init":
                mermaid = validate_mermaid_dag(str(payload.get("mermaid") or ""))
                session["plan_mermaid"] = mermaid
                steps = payload.get("steps")
                if isinstance(steps, list):
                    session["plan_steps"] = [str(s) for s in steps]
            elif atype == "teach_done":
                session["phase"] = "practice"
            elif atype == "conclude":
                if isinstance(session.get("active_problem"), dict):
                    session["active_problem"]["revealed"] = True
                session["active_check"] = None

        elif kind == "PROBLEM":
            prob = dict(payload)
            prob.setdefault("revealed", False)
            session["active_problem"] = prob
            session["active_check"] = None
            actions.append({"type": "problem", **prob})

        elif kind == "CHECK":
            mode = str(payload.get("mode") or ("mcq" if payload.get("options") else "recall")).lower()
            chk = {
                "id": f"chk_{len(session.get('turns', [])) + 1}",
                "mode": "mcq" if mode == "mcq" and isinstance(payload.get("options"), list) else "recall",
                "concept": str(payload.get("concept") or session.get("topic") or "").strip(),
                "question": str(payload.get("question") or "").strip(),
                "options": [str(o) for o in (payload.get("options") or [])][:6],
                "correct_index": int(payload.get("correct_index", 0)) if payload.get("correct_index") is not None else 0,
                "reference_answer": str(payload.get("reference_answer") or "").strip(),
                "why": str(payload.get("why") or "").strip(),
                "answered": False,
            }
            if chk["question"]:
                session["active_check"] = chk
                actions.append({"type": "check", **chk})

        elif kind == "TOOL":
            tname = str(payload.get("name") or "")
            if tname == "write_note":
                res = tool_write_note(
                    str(payload.get("path") or f"learn/{session['id']}.md"),
                    str(payload.get("content") or ""),
                    mode=str(payload.get("mode") or "overwrite"),
                )
                if res.get("path") and res["path"] not in session.get("generated_notes", []):
                    session.setdefault("generated_notes", []).append(res["path"])
                tool_results.append({"name": tname, "result": res})
            elif tname == "update_note_rules":
                res = tool_update_note_rules(
                    rules=payload.get("rules"),
                    add_rules=payload.get("add_rules"),
                    remove_rules=payload.get("remove_rules"),
                    required_sections=payload.get("required_sections"),
                    style_preset=payload.get("style_preset"),
                    custom_instructions=payload.get("custom_instructions"),
                    change_note=str(payload.get("change_note") or "Updated by LearnHarness Agent"),
                )
                tool_results.append({"name": tname, "result": res})
            elif tname == "record_proposition":
                res = tool_record_proposition(
                    str(payload.get("statement") or ""),
                    topic=str(payload.get("topic") or session.get("topic") or "General"),
                    status=str(payload.get("status") or "probed"),
                    confidence=float(payload.get("confidence", 0.6)),
                    mastery=float(payload.get("mastery", 0.5)),
                    source_session_id=session["id"],
                    premise_ids=payload.get("premise_ids"),
                    explanation=str(payload.get("explanation") or ""),
                )
                tool_results.append({"name": tname, "result": res})
            elif tname == "add_bank_question":
                res = tool_add_bank_question(
                    topic=str(payload.get("topic") or session.get("topic") or "Algebra"),
                    prompt=str(payload.get("prompt") or ""),
                    expected_answer=str(payload.get("expected_answer") or ""),
                    explanation=str(payload.get("explanation") or ""),
                    difficulty=int(payload.get("difficulty", 2)),
                    tags=payload.get("tags") or ["harness"],
                    latex=str(payload.get("latex") or ""),
                    source="agent",
                )
                tool_results.append({"name": tname, "result": res})

    if not applied_spans:
        clean_text = raw_reply.strip()
    else:
        parts: list[str] = []
        cursor = 0
        for start, end in applied_spans:
            parts.append(raw_reply[cursor:start])
            cursor = end
        parts.append(raw_reply[cursor:])
        clean_text = "".join(parts).strip()
    return clean_text, actions, tool_results
