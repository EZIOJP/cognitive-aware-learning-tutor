"""Vector-backed Spaced Repetition (FSRS) for Flashcards & Quiz Questions.

Persists cards in the same SQLite vector DB (data/notes/.rag_index/notes_rag.db)
so every card & quiz question has:
  - FSRS spaced repetition state (stability, difficulty, due_date, lapses)
  - Note tags extracted from data/notes/
  - A vector embedding for semantic deduplication, search, and related-card lookup
  - Automatic RAG note-snippet remediation whenever a card is missed
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from backend.learn_harness.rag import RAG_DB_PATH, _cosine, _norm_tag, notes_rag
from backend.quiz import srs as srs_mod


def _now_iso() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _clean_tags(raw_tags: list[str] | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for t in raw_tags or []:
        nt = _norm_tag(str(t))
        if nt and nt not in seen:
            seen.add(nt)
            out.append(nt)
    return out[:16]


def _apply_rating(state: srs_mod.SrsState, rating: str) -> srs_mod.SrsState:
    """Apply 4-button FSRS rating: again | hard | good | easy."""
    r = (rating or "good").strip().lower()
    if r == "again":
        state = srs_mod.schedule_after_answer(state, correct=False, elapsed_ms=0)
        # Re-queue same day (in 10 minutes) on lapse so user sees it again soon
        state.interval_days = 0
        state.due_date = datetime.now(UTC) + timedelta(minutes=10)
        return state
    if r == "hard":
        state = srs_mod.schedule_after_answer(state, correct=True, elapsed_ms=60_000)
        state.difficulty = min(10.0, state.difficulty + 0.35)
        state.stability = max(0.6, state.stability * 0.78)
        state.interval_days = max(1, srs_mod.calc_interval_days(state))
        state.due_date = datetime.now(UTC) + timedelta(days=state.interval_days)
        return state
    if r == "easy":
        state = srs_mod.schedule_after_answer(state, correct=True, elapsed_ms=2_000)
        state.difficulty = max(1.0, state.difficulty - 0.3)
        state.stability = min(180.0, state.stability * 1.35 + 0.6)
        state.interval_days = max(2, srs_mod.calc_interval_days(state))
        state.due_date = datetime.now(UTC) + timedelta(days=state.interval_days)
        return state
    # Default: "good"
    return srs_mod.schedule_after_answer(state, correct=True, elapsed_ms=10_000)


def _preview_intervals(state: srs_mod.SrsState) -> dict[str, str]:
    """Return human-readable predicted interval labels for all 4 rating buttons."""
    out: dict[str, str] = {}
    for r in ("again", "hard", "good", "easy"):
        clone = srs_mod.srs_from_metadata(srs_mod.srs_to_metadata(state))
        nxt = _apply_rating(clone, r)
        if r == "again" or nxt.interval_days == 0:
            out[r] = "10m"
        elif nxt.interval_days == 1:
            out[r] = "1d"
        else:
            out[r] = f"{nxt.interval_days}d"
    return out


class SrsVectorStore:
    """SQLite vector-backed FSRS store for flashcards & quiz questions."""

    def __init__(self, db_path: Path = RAG_DB_PATH) -> None:
        self._db_path = db_path
        self._lock = threading.Lock()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self._db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS srs_cards (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    front TEXT NOT NULL,
                    back TEXT NOT NULL,
                    options_json TEXT NOT NULL DEFAULT '[]',
                    answer_index INTEGER NOT NULL DEFAULT 0,
                    hint TEXT NOT NULL DEFAULT '',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    source_note TEXT NOT NULL DEFAULT '',
                    source_snippet TEXT NOT NULL DEFAULT '',
                    vec_json TEXT NOT NULL,
                    srs_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_srs_cards_kind ON srs_cards(kind);
                CREATE TABLE IF NOT EXISTS srs_prefs (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    prefs_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                """
            )

    def _row_to_dict(self, r: sqlite3.Row, *, include_vec: bool = False) -> dict[str, Any]:
        srs_raw = json.loads(r["srs_json"] or "{}")
        state = srs_mod.srs_from_metadata(srs_raw)
        item: dict[str, Any] = {
            "id": r["id"],
            "kind": r["kind"],
            "front": r["front"],
            "back": r["back"],
            "options": json.loads(r["options_json"] or "[]"),
            "answer_index": int(r["answer_index"] or 0),
            "hint": r["hint"] or "",
            "tags": json.loads(r["tags_json"] or "[]"),
            "source_note": r["source_note"] or "",
            "source_snippet": r["source_snippet"] or "",
            "srs": srs_mod.srs_to_metadata(state),
            "is_due": srs_mod.is_due(state),
            "preview_intervals": _preview_intervals(state),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }
        if include_vec:
            item["_vec"] = json.loads(r["vec_json"] or "[]")
        return item

    def _is_semantic_duplicate(
        self, conn: sqlite3.Connection, vec: list[float], front: str, threshold: float = 0.90
    ) -> bool:
        norm_front = re.sub(r"\s+", " ", front.strip().lower())
        rows = conn.execute("SELECT front, vec_json FROM srs_cards").fetchall()
        for r in rows:
            if re.sub(r"\s+", " ", r["front"].strip().lower()) == norm_front:
                return True
            existing_vec = json.loads(r["vec_json"] or "[]")
            if existing_vec and _cosine(vec, existing_vec) >= threshold:
                return True
        return False

    def create_card(
        self,
        *,
        kind: str = "flashcard",
        front: str,
        back: str,
        options: list[str] | None = None,
        answer_index: int = 0,
        hint: str = "",
        tags: list[str] | None = None,
        source_note: str = "",
        source_snippet: str = "",
        dedupe: bool = True,
    ) -> dict[str, Any] | None:
        clean_front = (front or "").strip()
        clean_back = (back or "").strip()
        if not clean_front or not clean_back:
            raise ValueError("Both front and back are required")

        clean_kind = kind if kind in ("quiz", "math_problem") else "flashcard"
        clean_opts = [str(o).strip() for o in (options or []) if str(o).strip()][:6]
        if clean_kind == "quiz" and len(clean_opts) < 2:
            clean_kind = "flashcard"
            clean_opts = []
        ans_idx = max(0, min(int(answer_index or 0), max(0, len(clean_opts) - 1)))
        clean_tags = _clean_tags(tags)
        vec = notes_rag.embed_text(f"{clean_front}\n{clean_back[:160]}")
        now = _now_iso()
        card_id = f"card_{uuid.uuid4().hex[:12]}"
        srs_init = srs_mod.srs_to_metadata(srs_mod.SrsState())

        with self._lock, self._connect() as conn:
            if dedupe and self._is_semantic_duplicate(conn, vec, clean_front):
                return None
            conn.execute(
                """
                INSERT INTO srs_cards
                    (id, kind, front, back, options_json, answer_index, hint, tags_json,
                     source_note, source_snippet, vec_json, srs_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    card_id,
                    clean_kind,
                    clean_front[:1000],
                    clean_back[:2000],
                    json.dumps(clean_opts, ensure_ascii=False),
                    ans_idx,
                    (hint or "")[:400],
                    json.dumps(clean_tags, ensure_ascii=False),
                    (source_note or "")[:300],
                    (source_snippet or "")[:700],
                    json.dumps(vec),
                    json.dumps(srs_init),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM srs_cards WHERE id = ?", (card_id,)).fetchone()
        return self._row_to_dict(row)

    def delete_card(self, card_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM srs_cards WHERE id = ?", (card_id,))
            return cur.rowcount > 0

    def list_cards(
        self,
        *,
        tag: str | None = None,
        kind: str | None = None,
        source_note: str | None = None,
        q: str | None = None,
        due_only: bool = False,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        want_tag = _norm_tag(tag) if tag and tag.strip() else ""
        want_kind = (kind or "").strip().lower()
        want_note = (source_note or "").strip().replace("\\", "/").lower()
        query = (q or "").strip()

        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM srs_cards ORDER BY updated_at DESC").fetchall()

        q_vec = notes_rag.embed_text(query) if query else None
        q_tokens = set(re.findall(r"[a-z0-9_]+", query.lower())) if query else set()

        items: list[tuple[float, dict[str, Any]]] = []
        for r in rows:
            if want_kind in ("flashcard", "quiz", "math_problem") and r["kind"] != want_kind:
                continue
            item = self._row_to_dict(r, include_vec=bool(q_vec))
            if want_note and want_note not in (item["source_note"] or "").replace("\\", "/").lower():
                continue
            if want_tag and want_tag not in [_norm_tag(t) for t in item["tags"]]:
                continue
            if due_only and not item["is_due"]:
                continue

            if q_vec is not None:
                vec = item.pop("_vec", [])
                sim = _cosine(q_vec, vec)
                hay = (item["front"] + " " + item["back"] + " " + " ".join(item["tags"])).lower()
                lex = sum(1 for tok in q_tokens if len(tok) >= 2 and tok in hay)
                score = sim + 0.1 * min(lex, 4)
                if score < 0.08:
                    continue
                item["score"] = round(score, 4)
                items.append((score, item))
            else:
                item.pop("_vec", None)
                # Priority sort for due queue: lapsed/low mastery first, then new cards
                srs = item["srs"]
                priority = (
                    (100.0 if srs.get("lapses", 0) > 0 else 0.0)
                    + (50.0 if srs.get("times_asked", 0) > 0 else 10.0)
                    - float(srs.get("mastery", 0)) * 3.0
                )
                items.append((priority, item))

        items.sort(key=lambda pair: pair[0], reverse=True)
        return [it for _, it in items[:limit]]

    def related_cards(self, card_id: str, limit: int = 2) -> list[dict[str, Any]]:
        with self._connect() as conn:
            target = conn.execute("SELECT vec_json FROM srs_cards WHERE id = ?", (card_id,)).fetchone()
            if not target:
                return []
            t_vec = json.loads(target["vec_json"] or "[]")
            rows = conn.execute("SELECT * FROM srs_cards WHERE id != ?", (card_id,)).fetchall()
        scored: list[tuple[float, dict[str, Any]]] = []
        for r in rows:
            vec = json.loads(r["vec_json"] or "[]")
            sim = _cosine(t_vec, vec)
            if sim > 0.12:
                d = self._row_to_dict(r)
                d["similarity"] = round(sim, 4)
                scored.append((sim, d))
        scored.sort(key=lambda x: x[0], reverse=True)
        return [d for _, d in scored[:limit]]

    def review_card(
        self,
        card_id: str,
        *,
        rating: str | None = None,
        selected_option: int | None = None,
    ) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM srs_cards WHERE id = ?", (card_id,)).fetchone()
            if not row:
                raise KeyError("Card not found")

            item = self._row_to_dict(row)
            eff_rating = (rating or "").strip().lower()
            is_correct: bool | None = None

            if item["kind"] == "quiz" and selected_option is not None:
                is_correct = int(selected_option) == int(item["answer_index"])
                if not eff_rating:
                    eff_rating = "good" if is_correct else "again"
            if eff_rating not in ("again", "hard", "good", "easy"):
                eff_rating = "good"
            if is_correct is None:
                is_correct = eff_rating != "again"

            state = srs_mod.srs_from_metadata(item["srs"])
            next_state = _apply_rating(state, eff_rating)
            now = _now_iso()
            conn.execute(
                "UPDATE srs_cards SET srs_json = ?, updated_at = ? WHERE id = ?",
                (json.dumps(srs_mod.srs_to_metadata(next_state)), now, card_id),
            )
            updated = conn.execute("SELECT * FROM srs_cards WHERE id = ?", (card_id,)).fetchone()

        card_dict = self._row_to_dict(updated)
        remediation: dict[str, Any] | None = None
        if not is_correct:
            rag_hits = notes_rag.search(f"{card_dict['front']} {card_dict['back']}", limit=2).get("results", [])
            remediation = {
                "note_hits": rag_hits,
                "related_cards": self.related_cards(card_id, limit=2),
            }

        return {
            "card": card_dict,
            "rating": eff_rating,
            "correct": is_correct,
            "remediation": remediation,
        }

    def get_stats(self) -> dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute("SELECT kind, srs_json FROM srs_cards").fetchall()
        total = len(rows)
        flashcards = 0
        quizzes = 0
        math_problems = 0
        due_now = 0
        mastered = 0
        lapses = 0
        for r in rows:
            if r["kind"] == "quiz":
                quizzes += 1
            elif r["kind"] == "math_problem":
                math_problems += 1
            else:
                flashcards += 1
            st = srs_mod.srs_from_metadata(json.loads(r["srs_json"] or "{}"))
            if srs_mod.is_due(st):
                due_now += 1
            if st.mastery >= 4 and st.interval_days >= 7:
                mastered += 1
            lapses += int(st.lapses or 0)
        return {
            "total": total,
            "flashcards": flashcards,
            "quizzes": quizzes,
            "math_problems": math_problems,
            "due_now": due_now,
            "mastered": mastered,
            "lapses": lapses,
            "vector_engine": notes_rag._engine_name,
        }

    def list_tags_with_counts(self) -> list[dict[str, Any]]:
        """Merge note tags from RAG vector DB with SRS card counts & due counts."""
        note_tags = notes_rag.list_tags()
        merged: dict[str, dict[str, Any]] = {}
        for nt in note_tags:
            t = nt["tag"]
            merged[t] = {
                "tag": t,
                "note_count": nt["note_count"],
                "notes": nt["notes"],
                "card_count": 0,
                "due_count": 0,
            }
        with self._connect() as conn:
            rows = conn.execute("SELECT tags_json, srs_json FROM srs_cards").fetchall()
        for r in rows:
            tags = json.loads(r["tags_json"] or "[]")
            st = srs_mod.srs_from_metadata(json.loads(r["srs_json"] or "{}"))
            due = srs_mod.is_due(st)
            for t in tags:
                entry = merged.setdefault(
                    t,
                    {"tag": t, "note_count": 0, "notes": [], "card_count": 0, "due_count": 0},
                )
                entry["card_count"] += 1
                if due:
                    entry["due_count"] += 1
        out = list(merged.values())
        out.sort(key=lambda x: (-x["due_count"], -x["card_count"], -x["note_count"], x["tag"]))
        return out

    def get_prefs(self) -> dict[str, Any]:
        defaults: dict[str, Any] = {
            "streak_goal": "daily",  # "daily" | "5_per_week" | "3_per_week"
            "daily_card_target": 15,
            "time_per_question_sec": 30,
            "notify_srs": True,
            "notify_streak": True,
            "notify_challenge": False,
            "preferred_time": "09:00",
            "soft_block_weave": True,
            "soft_block_max_cards": 1,
        }
        with self._connect() as conn:
            row = conn.execute("SELECT prefs_json FROM srs_prefs WHERE id = 1").fetchone()
        if row and row["prefs_json"]:
            try:
                saved = json.loads(row["prefs_json"])
                if isinstance(saved, dict):
                    defaults.update(saved)
            except Exception:
                pass
        return defaults

    def update_prefs(self, patch: dict[str, Any]) -> dict[str, Any]:
        cur = self.get_prefs()
        for k in (
            "streak_goal",
            "daily_card_target",
            "time_per_question_sec",
            "notify_srs",
            "notify_streak",
            "notify_challenge",
            "preferred_time",
            "soft_block_weave",
            "soft_block_max_cards",
        ):
            if k in patch and patch[k] is not None:
                cur[k] = patch[k]
        cur["time_per_question_sec"] = max(0, min(300, int(cur.get("time_per_question_sec", 30))))
        cur["daily_card_target"] = max(1, min(200, int(cur.get("daily_card_target", 15))))
        cur["soft_block_max_cards"] = max(1, min(3, int(cur.get("soft_block_max_cards", 1))))
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO srs_prefs (id, prefs_json, updated_at) VALUES (1, ?, ?)",
                (json.dumps(cur), _now_iso()),
            )
        return cur


# ── Offline + LLM RAG Card & Quiz Generator ──


def _offline_extract_candidates(
    chunks: list[dict[str, Any]],
    *,
    kind: str,
    count: int,
    base_tags: list[str],
) -> list[dict[str, Any]]:
    """Deterministic offline extractor turning note headings, bullets, and definitions into cards + MCQs."""
    facts: list[tuple[str, str, str, str]] = []  # (term, definition, source_note, snippet)
    for ch in chunks:
        snip = ch.get("snippet") or ""
        src = ch.get("path") or ""
        cur_heading = ""
        for raw_line in snip.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("```") or line.startswith("| ---"):
                continue
            if line.startswith("#"):
                cur_heading = re.sub(r"^#+\s*", "", line).strip()
                continue
            # Match "**Term**: definition" or "- Term: definition" or "Term — definition"
            m = re.match(
                r"^(?:[-*•]\s*)?(?:\*\*([^*]{3,80})\*\*|`([^`]{2,60})`|([A-Za-z][A-Za-z0-9 _()/+-]{2,60}))\s*(?::|—|–|->)\s*(.{18,320})$",
                line,
            )
            if m:
                term = (m.group(1) or m.group(2) or m.group(3) or "").strip()
                defn = m.group(4).strip()
                if term and defn and not term.lower().startswith(("http", "note", "example")):
                    facts.append((term, defn, src, snip[:400]))
                    continue
            # Match heading + informative sentence
            if cur_heading and len(line) >= 35 and not line.startswith("|"):
                clean_line = re.sub(r"^[-*•]\s*", "", line)
                facts.append((cur_heading, clean_line[:320], src, snip[:400]))
                cur_heading = ""

    # Fallback: use chunk first lines if no structured bullets found
    if not facts:
        for ch in chunks:
            snip = (ch.get("snippet") or "").strip()
            if len(snip) < 40:
                continue
            lines = [ln.strip() for ln in snip.splitlines() if len(ln.strip()) > 12]
            if len(lines) >= 2:
                facts.append((lines[0][:90], " ".join(lines[1:3])[:320], ch.get("path", ""), snip[:400]))

    # Deduplicate by term
    uniq: list[tuple[str, str, str, str]] = []
    seen_terms: set[str] = set()
    for f in facts:
        k = f[0].lower()
        if k not in seen_terms:
            seen_terms.add(k)
            uniq.append(f)

    all_defs = [f[1] for f in uniq]
    candidates: list[dict[str, Any]] = []
    for idx, (term, defn, src, snip) in enumerate(uniq[: max(count * 2, 10)]):
        make_quiz = kind == "quiz" or (kind == "mixed" and idx % 2 == 1)
        if make_quiz and len(all_defs) >= 3:
            distractors = [d for d in all_defs if d != defn][:3]
            while len(distractors) < 3:
                distractors.append("None of the above statements from the notes.")
            opts = [defn[:160]] + [d[:160] for d in distractors[:3]]
            # Deterministic rotation so answer isn't always index 0
            rot = idx % len(opts)
            opts = opts[rot:] + opts[:rot]
            ans_idx = (len(opts) - rot) % len(opts)
            candidates.append(
                {
                    "kind": "quiz",
                    "front": f"Which statement best describes '{term}'?",
                    "back": defn,
                    "options": opts,
                    "answer_index": ans_idx,
                    "hint": f"Review {Path(src).name}" if src else "",
                    "tags": base_tags,
                    "source_note": src,
                    "source_snippet": snip,
                }
            )
        else:
            candidates.append(
                {
                    "kind": "flashcard",
                    "front": f"What is {term}?" if not term.endswith("?") else term,
                    "back": defn,
                    "options": [],
                    "answer_index": 0,
                    "hint": f"From {Path(src).name}" if src else "",
                    "tags": base_tags,
                    "source_note": src,
                    "source_snippet": snip,
                }
            )
        if len(candidates) >= count:
            break
    return candidates


async def generate_cards_from_rag(
    store: SrsVectorStore,
    *,
    tag: str = "",
    note_path: str = "",
    topic: str = "",
    kind: str = "mixed",
    count: int = 6,
) -> dict[str, Any]:
    """Retrieve chunks from notes_rag.db, generate flashcards/quizzes, and vector-dedupe."""
    clean_tag = _norm_tag(tag) if tag else ""
    clean_note = (note_path or "").replace("\\", "/").lstrip("/")
    clean_topic = (topic or "").strip()

    if clean_note:
        chunks = notes_rag.get_chunks_for_note(clean_note, limit=12)
    elif clean_tag:
        chunks = notes_rag.get_chunks_for_tag(clean_tag, limit=12)
    elif clean_topic:
        chunks = notes_rag.search(clean_topic, limit=10).get("results", [])
    else:
        chunks = notes_rag.search("summary concept definition formula", limit=10).get("results", [])

    if not chunks:
        return {
            "created": [],
            "skipped_duplicates": 0,
            "engine": "none",
            "message": "No indexed note chunks found for that selection. Try clicking Sync/Reindex first.",
        }

    # Collect tags to attach to generated cards
    base_tags: list[str] = []
    if clean_tag:
        base_tags.append(clean_tag)
    if clean_topic and len(clean_topic) <= 32:
        base_tags.append(clean_topic)
    # Pull file tags for matched source notes
    file_map = {f["path"]: f["tags"] for f in notes_rag.list_files()}
    for ch in chunks[:4]:
        for t in file_map.get(ch.get("path", ""), []):
            if t not in base_tags:
                base_tags.append(t)
    base_tags = _clean_tags(base_tags)

    candidates: list[dict[str, Any]] = []
    engine = "offline-rag"

    # Try LLM generation if a provider is configured
    try:
        from backend.learn_harness.providers import list_providers, resolve_provider, stream_chat

        configured = [p for p in list_providers() if p.get("configured")]
        if configured:
            provider, model = resolve_provider("auto", "")
            context_text = "\n\n---\n\n".join(
                f"[Source: {c.get('path', '')}]\n{c.get('snippet', '')}" for c in chunks[:8]
            )[:7000]
            kind_instr = (
                "Create ONLY flashcards (kind: 'flashcard')."
                if kind == "flashcard"
                else "Create ONLY 4-option multiple choice quiz questions (kind: 'quiz')."
                if kind == "quiz"
                else "Create an even mix of flashcards (kind: 'flashcard') and 4-option MCQ quiz questions (kind: 'quiz')."
            )
            prompt = (
                f"Generate exactly {count} high-signal spaced-repetition study items strictly grounded in the notes below.\n"
                f"{kind_instr}\n"
                "Return ONLY a valid JSON array with no markdown fences. Each object must have:\n"
                '{"kind":"flashcard"|"quiz","front":"question","back":"clear concise answer/explanation",'
                '"options":["opt1","opt2","opt3","opt4"],"answer_index":0,"hint":"short hint","source_note":"path"}\n'
                "For flashcards, set options to [] and answer_index to 0.\n\n"
                f"NOTES:\n{context_text}"
            )
            raw_parts: list[str] = []
            async for delta in stream_chat(
                provider,
                model,
                [
                    {"role": "system", "content": "You output strict JSON arrays of spaced-repetition cards."},
                    {"role": "user", "content": prompt},
                ],
                temperature=0.3,
            ):
                raw_parts.append(delta)
            raw_text = "".join(raw_parts).strip()
            m_json = re.search(r"\[.*\]", raw_text, re.DOTALL)
            if m_json:
                parsed = json.loads(m_json.group(0))
                if isinstance(parsed, list) and parsed:
                    default_src = chunks[0].get("path", "")
                    default_snip = chunks[0].get("snippet", "")[:400]
                    for item in parsed[:count]:
                        if not isinstance(item, dict):
                            continue
                        candidates.append(
                            {
                                "kind": "quiz" if item.get("kind") == "quiz" else "flashcard",
                                "front": str(item.get("front") or "").strip(),
                                "back": str(item.get("back") or "").strip(),
                                "options": item.get("options") if isinstance(item.get("options"), list) else [],
                                "answer_index": int(item.get("answer_index") or 0),
                                "hint": str(item.get("hint") or "").strip(),
                                "tags": base_tags,
                                "source_note": str(item.get("source_note") or default_src),
                                "source_snippet": default_snip,
                            }
                        )
                    if candidates:
                        engine = f"llm-rag:{provider}/{model}"
    except Exception:
        candidates = []

    if not candidates:
        candidates = _offline_extract_candidates(
            chunks, kind=kind, count=count, base_tags=base_tags
        )

    created: list[dict[str, Any]] = []
    skipped = 0
    for cand in candidates:
        try:
            saved = store.create_card(
                kind=cand["kind"],
                front=cand["front"],
                back=cand["back"],
                options=cand.get("options"),
                answer_index=cand.get("answer_index", 0),
                hint=cand.get("hint", ""),
                tags=cand.get("tags") or base_tags,
                source_note=cand.get("source_note", ""),
                source_snippet=cand.get("source_snippet", ""),
                dedupe=True,
            )
            if saved is None:
                skipped += 1
            else:
                created.append(saved)
        except ValueError:
            continue

    return {
        "created": created,
        "skipped_duplicates": skipped,
        "engine": engine,
        "chunks_used": len(chunks),
        "tags": base_tags,
    }


# ── Unified Note (`## Check Yourself` + Terms) & Math Bank -> FSRS Sync ──

_FRONTMATTER_TAGS_RE = re.compile(r"^tags\s*:\s*\[([^\]]*)\]", re.MULTILINE | re.IGNORECASE)
_MCQ_BLOCK_RE = re.compile(
    r"\*\*Q\d+\.?\*\*\s*(.+?)\n"
    r"\s*-\s*A\)\s*(.+?)\n"
    r"\s*-\s*B\)\s*(.+?)\n"
    r"\s*-\s*C\)\s*(.+?)\n"
    r"\s*-\s*D\)\s*(.+?)\n"
    r"\s*\*\*Answer\s*:\s*([A-D])\*\*\.?\s*(.*)",
    re.IGNORECASE,
)


def _extract_frontmatter_tags(md: str) -> list[str]:
    if not md.startswith("---"):
        return []
    end = md.find("\n---", 3)
    if end < 0:
        return []
    fm = md[3:end]
    m = _FRONTMATTER_TAGS_RE.search(fm)
    if not m:
        return []
    return _clean_tags([t.strip().strip("'\"") for t in m.group(1).split(",")])


def sync_note_to_srs(store: SrsVectorStore, note_path: str = "") -> dict[str, Any]:
    """Parse `## Check Yourself` MCQs and `**Term**: definition` lines from one note or all notes into FSRS."""
    from backend.learn_harness.store import NOTES_ROOT

    files: list[Path] = []
    if note_path.strip():
        cand = (NOTES_ROOT / note_path.strip().lstrip("/\\")).resolve()
        try:
            cand.relative_to(NOTES_ROOT.resolve())
            if cand.is_file():
                files = [cand]
        except ValueError:
            pass
    else:
        if NOTES_ROOT.is_dir():
            files = sorted(p for p in NOTES_ROOT.rglob("*.md") if "rules" not in p.parts)

    created_quiz = 0
    created_flash = 0
    skipped = 0

    for fp in files:
        try:
            md = fp.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        rel = fp.relative_to(NOTES_ROOT).as_posix()
        tags = _extract_frontmatter_tags(md) or _clean_tags([fp.stem.replace("_", "-")])

        # 1. Exact `## Check Yourself` MCQs
        for m in _MCQ_BLOCK_RE.finditer(md):
            q_text = m.group(1).strip()
            opts = [m.group(2).strip(), m.group(3).strip(), m.group(4).strip(), m.group(5).strip()]
            ans_letter = m.group(6).upper()
            ans_idx = max(0, min(3, ord(ans_letter) - ord("A")))
            expl = m.group(7).strip() or opts[ans_idx]
            try:
                saved = store.create_card(
                    kind="quiz",
                    front=q_text,
                    back=expl,
                    options=opts,
                    answer_index=ans_idx,
                    hint=f"From {fp.name}",
                    tags=tags,
                    source_note=rel,
                    source_snippet=q_text[:300],
                    dedupe=True,
                )
                if saved is None:
                    skipped += 1
                else:
                    created_quiz += 1
            except ValueError:
                continue

        # 2. Bold term definitions (`**Term**: definition`), capped at 6 per note
        term_count = 0
        for raw_line in md.splitlines():
            if term_count >= 6:
                break
            line = raw_line.strip()
            if line.startswith(("```", "|", "#", "**Q", "**Answer")):
                continue
            tm = re.match(r"^(?:[-*•]\s*)?\*\*([^*]{3,70})\*\*\s*(?::|—|–)\s*(.{20,300})$", line)
            if not tm:
                continue
            term, defn = tm.group(1).strip(), tm.group(2).strip()
            if term.lower().startswith(("q", "answer", "note", "example", "http")):
                continue
            try:
                saved = store.create_card(
                    kind="flashcard",
                    front=f"What is {term}?",
                    back=defn,
                    hint=f"From {fp.name}",
                    tags=tags,
                    source_note=rel,
                    source_snippet=line[:300],
                    dedupe=True,
                )
                if saved is None:
                    skipped += 1
                else:
                    created_flash += 1
                    term_count += 1
            except ValueError:
                continue

    return {
        "ok": True,
        "files_scanned": len(files),
        "created_quizzes": created_quiz,
        "created_flashcards": created_flash,
        "skipped_duplicates": skipped,
    }


def sync_math_bank_to_srs(store: SrsVectorStore, *, topic: str = "", limit: int = 15) -> dict[str, Any]:
    """Pull math problems from data/questions/math/ into the unified FSRS queue as `math_problem` cards."""
    from backend.learn_harness.store import STUDY_ROOT

    math_dir = STUDY_ROOT / "data" / "questions" / "math"
    if not math_dir.is_dir():
        return {"ok": True, "created": 0, "skipped_duplicates": 0, "files_scanned": 0}

    want = topic.strip().lower()
    json_files = sorted(p for p in math_dir.rglob("*.json") if p.name.lower() != "curriculum.json")
    created = 0
    skipped = 0
    scanned = 0

    for jf in json_files:
        if created >= limit:
            break
        try:
            doc = json.loads(jf.read_text(encoding="utf-8", errors="ignore"))
        except Exception:
            continue
        t_info = doc.get("topic") if isinstance(doc.get("topic"), dict) else {}
        t_title = str(t_info.get("title") or jf.stem)
        t_track = str(t_info.get("track") or jf.parent.name)
        if want and want not in f"{t_title} {t_track} {jf.stem}".lower():
            continue
        questions = doc.get("questions") if isinstance(doc.get("questions"), list) else []
        scanned += 1
        # Take up to 2 problems per file so one sync gives a balanced spread across topics
        per_file = 0
        for q in questions:
            if created >= limit or per_file >= 2:
                break
            if not isinstance(q, dict):
                continue
            prob = str(q.get("problem") or "").strip()
            ans = str(q.get("answer") or "").strip()
            if not prob or not ans:
                continue
            expl = str(q.get("explanation") or "").strip()
            steps = q.get("solution_steps") if isinstance(q.get("solution_steps"), list) else []
            back = f"Answer: {ans}"
            if steps:
                back += "\n" + "\n".join(f"• {s}" for s in steps[:4])
            elif expl:
                back += f"\n{expl}"
            tags = _clean_tags(["math", t_track, t_title.lower().replace(" ", "-")] + (q.get("tags") or []))
            try:
                saved = store.create_card(
                    kind="math_problem",
                    front=prob,
                    back=back,
                    hint=str(q.get("hint") or t_title),
                    tags=tags,
                    source_note=f"math:{jf.relative_to(math_dir).as_posix()}",
                    source_snippet=str(q.get("id") or ""),
                    dedupe=True,
                )
                if saved is None:
                    skipped += 1
                else:
                    created += 1
                    per_file += 1
            except ValueError:
                continue

    return {
        "ok": True,
        "created": created,
        "skipped_duplicates": skipped,
        "files_scanned": scanned,
    }


srs_store = SrsVectorStore()
