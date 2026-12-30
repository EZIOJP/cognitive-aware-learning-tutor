"""One Study hub over existing topic cards, question packs, and ReviewCard FSRS.

No second card database. A card is a lecture topic such as L1-T01. Questions
join that topic through note_topic_ids or tags. Generated srs_cards rows are
folded into review_cards so due review has one queue.
"""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from backend import paths
from backend.learn_harness.rag import RAG_DB_PATH
from backend.models.learning_read import LearningRead
from backend.models.quiz import QuizSession
from backend.models.study_loop import StudyLoopSession
from backend.quiz import read_cards as rc
from backend.quiz import review_cards as rcards
from backend.quiz import srs as srs_mod
from backend.quiz.question_crud import list_questions
from backend.transcripts.note_topics import canonicalize_topic_id

_TOPIC_LECTURE = re.compile(r"^(MT|M|L)(\d+)-(?:T|C|F|Q)\d+$", re.IGNORECASE)
_SLUG_LECTURE = re.compile(r"^(mt|m|l)(\d+)[-_](?:t|c|f|q)\d+", re.IGNORECASE)
_FILE_LECTURE = re.compile(
    r"(?:^|[/\\_\s.-])(?:L0*(\d+)|MT0*(\d+)|M(\d+))(?=$|[/\\_\s.-])",
    re.IGNORECASE,
)


def _lecture_identity(prefix: str, number: int) -> dict[str, Any]:
    upper = (prefix or "L").upper()
    math = upper != "L"
    ident_prefix = "L" if not math else ("MT" if upper == "MT" else "M")
    return {
        "id": f"{ident_prefix}{number}",
        "kind": "math" if math else "lecture",
        "number": number,
        "label": f"{'Math' if math else 'Lecture'} {number}",
    }


def lecture_group(topic_id: str, note_path: str) -> dict[str, Any]:
    raw = (topic_id or "").strip().strip("`")
    canon = canonicalize_topic_id(raw) or ""
    for text in (canon, raw, raw.upper()):
        if not text:
            continue
        match = _TOPIC_LECTURE.match(text.replace(" ", ""))
        if match:
            return _lecture_identity(match.group(1), int(match.group(2)))
        slug = _SLUG_LECTURE.match(text)
        if slug:
            return _lecture_identity(slug.group(1), int(slug.group(2)))
    file_match = _FILE_LECTURE.search((note_path or "").replace("\\", "/"))
    if file_match:
        if file_match.group(1):
            return _lecture_identity("L", int(file_match.group(1)))
        if file_match.group(2):
            return _lecture_identity("MT", int(file_match.group(2)))
        if file_match.group(3):
            return _lecture_identity("M", int(file_match.group(3)))
    folder = Path(note_path or "notes").parts[0] if note_path else "notes"
    return {"id": f"note:{note_path or folder}", "kind": "note", "number": 9999, "label": folder}


def _note_heading(note_path: str) -> str:
    rel = (note_path or "").replace("\\", "/").lstrip("/")
    fallback = Path(rel).stem.replace("_", " ").strip() or rel or "Note"
    if not rel:
        return fallback
    path = Path(paths.NOTES_DIR) / rel
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return fallback
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            text = text[end + 4 :]
    for line in text.splitlines():
        if line.startswith("# "):
            heading = line[2:].strip()
            if heading:
                return heading
    return fallback


def list_lectures() -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for card in rc.list_read_cards():
        group = lecture_group(str(card.get("tag") or ""), str(card.get("note_path") or ""))
        bucket = groups.get(group["id"])
        if bucket is None:
            bucket = {
                **group,
                "note_path": card.get("note_path"),
                "topics": [],
            }
            groups[group["id"]] = bucket
        bucket["topics"].append(
            {
                "tag": card.get("tag"),
                "title": card.get("title"),
                "card_id": card.get("card_id"),
                "note_path": card.get("note_path"),
                "char_count": card.get("char_count"),
            }
        )
    out: list[dict[str, Any]] = []
    for bucket in groups.values():
        by_path: dict[str, list[dict[str, Any]]] = {}
        for topic in bucket["topics"]:
            by_path.setdefault(str(topic.get("note_path") or ""), []).append(topic)
        if by_path:
            best = max(by_path, key=lambda path: (len(by_path[path]), -len(path), path))
            bucket["note_path"] = best
            bucket["topics"] = by_path[best]
        bucket["topic_count"] = len(bucket.get("topics") or [])
        bucket["title"] = _note_heading(str(bucket.get("note_path") or ""))
        if bucket.get("kind") == "note":
            bucket["label"] = bucket["title"]
        out.append(bucket)
    out.sort(key=lambda row: (0 if row["kind"] == "lecture" else 1 if row["kind"] == "math" else 2, row["number"], row["label"]))
    return out


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _review_index(db: Session, user_id: int) -> dict[str, dict[str, Any]]:
    """Question state keyed only by the question id. Topic tags are not copied onto every question."""
    rows = db.query(rcards.ReviewCard).filter(rcards.ReviewCard.user_id == user_id).all()
    index: dict[str, dict[str, Any]] = {}
    for row in rows:
        state = srs_mod.srs_from_metadata(json.loads(row.srs_json or "{}"))
        payload = json.loads(row.payload_json or "{}")
        info = {
            "review_card_id": row.id,
            "mastery": int(state.mastery),
            "due": srs_mod.is_due(state),
            "owes_corrects": int(state.owes_corrects or 0),
            "due_date": _iso(state.due_date),
            "times_asked": int(state.times_asked or 0),
            "times_correct": int(state.times_correct or 0),
            "lapses": int(state.lapses or 0),
            "last_reviewed_at": _iso(row.updated_at) if int(state.times_asked or 0) else None,
        }
        for raw in (payload.get("id"), payload.get("question_id"), payload.get("item_id")):
            qid = str(raw or "").strip()
            if qid:
                index[qid] = info
    return index


def _attempt_index(db: Session, user_id: int) -> dict[str, dict[str, Any]]:
    index: dict[str, dict[str, Any]] = {}
    rows = db.query(QuizSession).filter(QuizSession.user_id == user_id).all()
    for row in rows:
        when = row.completed_at or row.started_at
        try:
            attempts = json.loads(row.attempts_json or "[]")
        except json.JSONDecodeError:
            attempts = []
        if not isinstance(attempts, list):
            continue
        for attempt in attempts:
            if not isinstance(attempt, dict):
                continue
            qid = str(attempt.get("item_id") or "").strip()
            if not qid:
                continue
            prev = index.get(qid)
            stamp = _iso(when)
            if prev and str(prev.get("last_attempted_at") or "") >= str(stamp or ""):
                continue
            index[qid] = {
                "last_attempted_at": stamp,
                "last_correct": bool(attempt.get("correct")),
            }
    return index


def _read_index(db: Session, user_id: int, item_kind: str) -> dict[str, dict[str, Any]]:
    rows = (
        db.query(LearningRead)
        .filter(LearningRead.user_id == user_id, LearningRead.item_kind == item_kind)
        .all()
    )
    return {
        row.item_id: {"last_read_at": _iso(row.last_read_at), "read_count": int(row.read_count or 0)}
        for row in rows
    }


def _topic_read_index(db: Session, user_id: int) -> dict[str, str]:
    latest: dict[str, str] = {}
    rows = db.query(StudyLoopSession).filter(StudyLoopSession.user_id == user_id).all()
    for row in rows:
        tag = (canonicalize_topic_id(row.tag) or row.tag or "").upper()
        stamp = _iso(row.updated_at)
        if not tag or not stamp:
            continue
        if stamp >= latest.get(tag, ""):
            latest[tag] = stamp
    return latest


def mark_read(db: Session, *, user_id: int, item_kind: str, item_id: str) -> dict[str, Any]:
    kind = (item_kind or "").strip().lower()
    ident = (item_id or "").strip()
    if kind not in {"card", "question"} or not ident:
        raise ValueError("item_kind and item_id are required")
    if kind == "card":
        ident = canonicalize_topic_id(ident) or ident
    now = datetime.now(UTC)
    row = (
        db.query(LearningRead)
        .filter(
            LearningRead.user_id == user_id,
            LearningRead.item_kind == kind,
            LearningRead.item_id == ident,
        )
        .one_or_none()
    )
    if row is None:
        row = LearningRead(
            user_id=user_id,
            item_kind=kind,
            item_id=ident,
            last_read_at=now,
            read_count=1,
        )
        db.add(row)
    else:
        row.last_read_at = now
        row.read_count = int(row.read_count or 0) + 1
    db.commit()
    db.refresh(row)
    return {
        "item_kind": kind,
        "item_id": ident,
        "last_read_at": _iso(row.last_read_at),
        "read_count": int(row.read_count or 0),
    }


def annotate_lectures(db: Session, *, user_id: int, lectures: list[dict[str, Any]]) -> list[dict[str, Any]]:
    reads = _read_index(db, user_id, "card")
    history = _topic_read_index(db, user_id)
    for lecture in lectures:
        stamps: list[str] = []
        for topic in lecture.get("topics") or []:
            tag = str(topic.get("tag") or "")
            card_id = str(topic.get("card_id") or "")
            stamp = (reads.get(tag) or reads.get(card_id) or {}).get("last_read_at")
            if not stamp:
                stamp = history.get((canonicalize_topic_id(tag) or tag).upper())
            topic["last_read_at"] = stamp
            topic["read_count"] = int((reads.get(tag) or {}).get("read_count") or 0)
            if stamp:
                stamps.append(str(stamp))
        lecture_id = str(lecture.get("id") or "")
        lecture_read = reads.get(lecture_id) or {}
        if lecture_read.get("last_read_at"):
            stamps.append(str(lecture_read["last_read_at"]))
        lecture["last_read_at"] = max(stamps) if stamps else None
        lecture["read_count"] = int(lecture_read.get("read_count") or 0)
        lecture["topic_count"] = int(lecture.get("topic_count") or len(lecture.get("topics") or []))
    return lectures


def _annotate_question(
    item: dict[str, Any],
    *,
    reviews: dict[str, dict[str, Any]],
    attempts: dict[str, dict[str, Any]],
    reads: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    prompt = str(item.get("prompt") or item.get("question") or item.get("front") or "")
    qid = str(item.get("id") or "")
    state = reviews.get(qid)
    attempt = attempts.get(qid) or {}
    read = reads.get(qid) or {}
    return {
        "id": qid,
        "kind": item.get("content_kind") or item.get("kind") or "mcq",
        "prompt": prompt,
        "note_topic_ids": item.get("note_topic_ids") or [],
        "mastery": None if not state else state["mastery"],
        "due": bool(state and state["due"]),
        "due_date": None if not state else state.get("due_date"),
        "times_asked": 0 if not state else state.get("times_asked") or 0,
        "times_correct": 0 if not state else state.get("times_correct") or 0,
        "lapses": 0 if not state else state.get("lapses") or 0,
        "last_reviewed_at": None if not state else state.get("last_reviewed_at"),
        "last_attempted_at": attempt.get("last_attempted_at"),
        "last_correct": attempt.get("last_correct"),
        "last_read_at": read.get("last_read_at"),
        "read_count": int(read.get("read_count") or 0),
    }


def _is_low_mastery(state: dict[str, Any] | None) -> bool:
    if not state:
        return False
    return int(state.get("mastery") or 0) < 3 or int(state.get("owes_corrects") or 0) > 0


def _active_pack_question(payload: dict[str, Any], times_asked: int = 0) -> dict[str, Any] | None:
    questions = payload.get("questions")
    if not isinstance(questions, list) or not questions:
        return None
    picked = questions[int(times_asked or 0) % len(questions)]
    return picked if isinstance(picked, dict) else None


def _linked_questions(db: Session, *, user_id: int, tag: str | None, query: str = "") -> list[dict[str, Any]]:
    tid = canonicalize_topic_id(tag) or (tag or "").strip() if tag else ""
    questions = list_questions(tag=tid or None, kind=None)
    needle = (query or "").strip().lower()
    reviews = _review_index(db, user_id)
    attempts = _attempt_index(db, user_id)
    reads = _read_index(db, user_id, "question")
    linked = []
    for item in questions:
        prompt = str(item.get("prompt") or item.get("question") or item.get("front") or "")
        if needle and needle not in prompt.lower() and needle not in str(item.get("id") or "").lower():
            continue
        linked.append(_annotate_question(item, reviews=reviews, attempts=attempts, reads=reads))
    return linked


def _review_question_rows(
    db: Session,
    *,
    user_id: int,
    query: str = "",
    low: bool = False,
    due_only: bool = False,
) -> list[dict[str, Any]]:
    """Low-mastery and due lists come from review_cards, not a page of the catalog."""
    reviews = _review_index(db, user_id)
    attempts = _attempt_index(db, user_id)
    reads = _read_index(db, user_id, "question")
    needle = (query or "").strip().lower()
    wanted: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
    rows = db.query(rcards.ReviewCard).filter(rcards.ReviewCard.user_id == user_id).all()
    for row in rows:
        if (row.format or "") == "flashcard":
            continue
        payload = json.loads(row.payload_json or "{}")
        qid = ""
        for raw in (payload.get("id"), payload.get("question_id"), payload.get("item_id")):
            qid = str(raw or "").strip()
            if qid:
                break
        if not qid:
            qid = str(row.id)
        state = reviews.get(qid)
        if low and not _is_low_mastery(state):
            continue
        if due_only and not (state and state.get("due")):
            continue
        wanted.append((qid, payload, {"kind": row.format or "mcq", "note_topic_ids": [row.topic] if row.topic else [], "times_asked": int((reviews.get(qid) or {}).get("times_asked") or 0)}))
    from backend.quiz.content_bank import get_questions

    found = {str(item.get("id") or ""): item for item in get_questions(question_ids=[qid for qid, _, _ in wanted])}
    linked = []
    for qid, payload, fallback in wanted:
        pack_q = _active_pack_question(payload, int(fallback.get("times_asked") or 0))
        item = pack_q or found.get(qid) or {
            "id": qid,
            "prompt": payload.get("prompt") or payload.get("front") or payload.get("question") or "",
            "kind": fallback["kind"],
            "note_topic_ids": payload.get("note_topic_ids") or fallback["note_topic_ids"],
        }
        prompt = str(item.get("prompt") or item.get("question") or item.get("front") or "")
        question_id = str(item.get("id") or qid)
        if needle and needle not in prompt.lower() and needle not in qid.lower() and needle not in question_id.lower():
            continue
        annotated = _annotate_question({**item, "id": qid}, reviews=reviews, attempts=attempts, reads=reads)
        annotated["id"] = question_id
        read = reads.get(question_id) or {}
        if read:
            annotated["last_read_at"] = read.get("last_read_at")
            annotated["read_count"] = int(read.get("read_count") or 0)
        linked.append(annotated)
    return linked


def topic_questions(
    db: Session,
    *,
    user_id: int,
    tag: str | None = None,
    query: str = "",
    limit: int = 40,
    low: bool = False,
    due_only: bool = False,
) -> dict[str, Any]:
    cap = min(max(limit, 1), 40)
    if low or due_only:
        linked = _review_question_rows(db, user_id=user_id, query=query, low=low, due_only=due_only)
        return {
            "tag": canonicalize_topic_id(tag) or (tag or "").strip() if tag else "",
            "questions": linked[:cap],
            "question_count": len(linked),
        }
    tid = canonicalize_topic_id(tag) or (tag or "").strip() if tag else ""
    questions = list_questions(tag=tid or None, kind=None)
    needle = (query or "").strip().lower()
    matched = []
    for item in questions:
        prompt = str(item.get("prompt") or item.get("question") or item.get("front") or "")
        if needle and needle not in prompt.lower() and needle not in str(item.get("id") or "").lower():
            continue
        matched.append(item)
    reviews = _review_index(db, user_id)
    attempts = _attempt_index(db, user_id)
    reads = _read_index(db, user_id, "question")
    page = [
        _annotate_question(item, reviews=reviews, attempts=attempts, reads=reads)
        for item in matched[:cap]
    ]
    return {
        "tag": tid,
        "questions": page,
        "question_count": len(matched),
    }


def _rag_counts() -> dict[str, int]:
    counts = {"srs_cards": 0, "notes": 0}
    if not Path(RAG_DB_PATH).is_file():
        return counts
    conn = sqlite3.connect(str(RAG_DB_PATH))
    try:
        for table, key in (("srs_cards", "srs_cards"), ("rag_files", "notes")):
            try:
                row = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()
                counts[key] = int(row[0] if row else 0)
            except sqlite3.Error:
                counts[key] = 0
    finally:
        conn.close()
    return counts


def hub_summary(db: Session, *, user_id: int) -> dict[str, Any]:
    """Counts for the one learning page. Reads existing stores only."""
    fold_srs_cards(db, user_id=user_id)
    rows = db.query(rcards.ReviewCard).filter(rcards.ReviewCard.user_id == user_id).all()
    due_now = 0
    mastered = 0
    for row in rows:
        state = srs_mod.srs_from_metadata(json.loads(row.srs_json or "{}"))
        if srs_mod.is_due(state):
            due_now += 1
        if state.mastery >= 4 and state.interval_days >= 7:
            mastered += 1
    lectures = list_lectures()
    topic_cards = sum(len(lecture.get("topics") or []) for lecture in lectures)
    note_paths = {str(lecture.get("note_path") or "") for lecture in lectures if lecture.get("note_path")}
    from backend.quiz.content_bank import load_catalog
    from backend.quiz.question_crud import QUESTIONS_DIR

    catalog = load_catalog(root=QUESTIONS_DIR, refresh=False)
    question_count = sum(len(topic.items) for topic in catalog.topics)
    rag = _rag_counts()
    annotated = annotate_lectures(db, user_id=user_id, lectures=lectures)
    cards_read = sum(
        1
        for lecture in annotated
        for topic in lecture.get("topics") or []
        if topic.get("last_read_at")
    )
    questions_read = (
        db.query(LearningRead)
        .filter(LearningRead.user_id == user_id, LearningRead.item_kind == "question")
        .count()
    )
    due_cards = 0
    due_questions = 0
    low_mastery_questions = 0
    mastery_total = 0
    mastery_n = 0
    for row in rows:
        state = srs_mod.srs_from_metadata(json.loads(row.srs_json or "{}"))
        is_card = (row.format or "") == "flashcard"
        if srs_mod.is_due(state):
            if is_card:
                due_cards += 1
            else:
                due_questions += 1
        if not is_card:
            mastery_total += int(state.mastery)
            mastery_n += 1
            if int(state.mastery) < 3 or int(state.owes_corrects or 0) > 0:
                low_mastery_questions += 1
    categories = []
    for kind, count in sorted((catalog.to_dict().get("kinds") or {}).items()):
        categories.append({"kind": kind, "count": int(count)})
    return {
        "due_now": due_now,
        "due_cards": due_cards,
        "due_questions": due_questions,
        "total_cards": len(rows),
        "mastered": mastered,
        "topic_cards": topic_cards,
        "cards_read": cards_read,
        "cards_read_pct": round((100 * cards_read) / topic_cards) if topic_cards else 0,
        "notes": len(note_paths),
        "lectures": len(lectures),
        "questions": question_count,
        "questions_read": min(questions_read, question_count),
        "questions_read_pct": round((100 * min(questions_read, question_count)) / question_count) if question_count else 0,
        "questions_mastery_avg": round(mastery_total / mastery_n, 1) if mastery_n else None,
        "low_mastery_questions": low_mastery_questions,
        "question_categories": categories,
        "database": {
            "review_cards": len(rows),
            "topic_cards": topic_cards,
            "notes": len(note_paths),
            "questions": question_count,
            "notes_rag": rag["notes"],
            "generated_srs_cards": rag["srs_cards"],
            "review_store": str(paths.DB_PATH),
            "notes_store": str(paths.NOTES_DIR),
            "questions_store": str(paths.QUESTIONS_DIR),
            "rag_store": str(RAG_DB_PATH),
        },
    }


def topic_bundle(db: Session, *, user_id: int, tag: str) -> dict[str, Any]:
    tid = canonicalize_topic_id(tag) or (tag or "").strip()
    cards = rc.list_read_cards(tag=tid)
    linked = _linked_questions(db, user_id=user_id, tag=tid)
    can_quiz = False
    quiz_reason = "no_practice_content"
    try:
        from backend.quiz.study_loop import resolve_practice_route

        route = resolve_practice_route(tid, count=5)
        can_quiz = True
        quiz_reason = route.reason
    except ValueError as exc:
        quiz_reason = str(exc)
    return {
        "tag": tid,
        "cards": cards,
        "card": cards[0] if cards else None,
        "questions": linked[:40],
        "question_count": len(linked),
        "can_quiz": can_quiz,
        "quiz_reason": quiz_reason,
        "lecture": lecture_group(tid, str((cards[0] or {}).get("note_path") or "") if cards else ""),
    }


def fold_srs_cards(db: Session, *, user_id: int) -> dict[str, int]:
    """Copy generated srs_cards into review_cards once. Notes RAG stays for search."""
    imported = 0
    skipped = 0
    if not Path(RAG_DB_PATH).is_file():
        return {"imported": 0, "skipped": 0}
    conn = sqlite3.connect(str(RAG_DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT * FROM srs_cards").fetchall()
    except sqlite3.Error:
        conn.close()
        return {"imported": 0, "skipped": 0}
    conn.close()
    for row in rows:
        item_id = str(row["id"])
        key = rcards._item_key("study", item_id, str(row["source_note"] or ""))
        existing = (
            db.query(rcards.ReviewCard)
            .filter(rcards.ReviewCard.user_id == user_id, rcards.ReviewCard.item_key == key)
            .first()
        )
        if existing:
            skipped += 1
            continue
        tags = json.loads(row["tags_json"] or "[]")
        topic = ""
        for tag in tags:
            canon = canonicalize_topic_id(str(tag))
            if canon:
                topic = canon
                break
        payload = {
            "id": item_id,
            "prompt": row["front"],
            "front": row["front"],
            "back": row["back"],
            "expected_answer": row["back"],
            "options": json.loads(row["options_json"] or "[]"),
            "answer_index": int(row["answer_index"] or 0),
            "hint": row["hint"] or "",
            "tags": tags,
            "note_topic_ids": [topic] if topic else [],
            "source_note": row["source_note"] or "",
            "kind": row["kind"],
        }
        card = rcards.ReviewCard(
            user_id=user_id,
            domain="study",
            item_key=key,
            label=str(row["front"] or "")[:300],
            topic=topic or None,
            note_path=str(row["source_note"] or "") or None,
            format="mcq" if row["kind"] == "quiz" else "flashcard",
            payload_json=json.dumps(payload, ensure_ascii=False),
            srs_json=row["srs_json"] or json.dumps(srs_mod.srs_to_metadata(srs_mod.SrsState())),
        )
        db.add(card)
        imported += 1
    if imported:
        db.commit()
    return {"imported": imported, "skipped": skipped}


def due_review_items(db: Session, *, user_id: int, limit: int = 20) -> list[dict[str, Any]]:
    fold_srs_cards(db, user_id=user_id)
    items = []
    for card in rcards.list_due_cards(db, user_id=user_id, limit=limit):
        payload = json.loads(card.payload_json or "{}")
        state = srs_mod.srs_from_metadata(json.loads(card.srs_json or "{}"))
        pack_q = _active_pack_question(payload, int(state.times_asked or 0))
        source = pack_q or payload
        front = source.get("front") or source.get("prompt") or source.get("question") or card.label
        back = source.get("back") or source.get("expected_answer") or source.get("explanation") or source.get("answer") or ""
        items.append(
            {
                "id": str(source.get("id") or payload.get("id") or card.id),
                "review_card_id": card.id,
                "kind": "flashcard" if (card.format or "") == "flashcard" else "quiz",
                "front": front,
                "back": back,
                "options": source.get("options") or [],
                "answer_index": int(source.get("answer_index") or 0),
                "hint": source.get("hint") or "",
                "topic": card.topic,
                "note_path": card.note_path,
                "mastery": int(state.mastery),
                "due": True,
                "source_note": card.note_path or payload.get("source_note") or "",
            }
        )
    return items


def review_due_card(db: Session, *, user_id: int, review_card_id: int, correct: bool) -> dict[str, Any]:
    row = (
        db.query(rcards.ReviewCard)
        .filter(rcards.ReviewCard.user_id == user_id, rcards.ReviewCard.id == review_card_id)
        .first()
    )
    if row is None:
        raise KeyError("review card not found")
    payload = json.loads(row.payload_json or "{}")
    updated = rcards.upsert_review_card(
        db,
        user_id=user_id,
        domain=row.domain,
        item_id=str(payload.get("id") or row.id),
        label=row.label,
        payload=payload,
        correct=correct,
        topic=row.topic,
        note_path=row.note_path,
        fmt=row.format,
    )
    state = srs_mod.srs_from_metadata(json.loads(updated.srs_json or "{}"))
    return {"ok": True, "review_card_id": updated.id, "mastery": int(state.mastery), "due": srs_mod.is_due(state)}


def export_lecture_markdown(note_path: str) -> dict[str, Any]:
    rel = (note_path or "").replace("\\", "/").lstrip("/")
    root = Path(paths.NOTES_DIR).resolve()
    target = (root / rel).resolve()
    if root not in target.parents and target != root:
        raise ValueError("note path is outside the notes folder")
    if target.is_file():
        text = target.read_text(encoding="utf-8")
        topics = [card for card in rc.list_read_cards() if card.get("note_path") == rel]
        return {"note_path": rel, "markdown": text, "source": "note_file", "topics": len(topics)}
    cards = [card for card in rc.list_read_cards() if card.get("note_path") == rel]
    if not cards:
        raise FileNotFoundError(rel)
    parts = [f"# {rel}", ""]
    for card in cards:
        parts.append(f"## `{card.get('tag')}` — {card.get('title') or card.get('tag')}")
        parts.append("")
        parts.append(str(card.get("body_markdown") or "").rstrip())
        parts.append("")
    return {"note_path": rel, "markdown": "\n".join(parts).rstrip() + "\n", "source": "topic_cards", "topics": len(cards)}
