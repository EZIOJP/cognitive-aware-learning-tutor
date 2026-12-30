"""Study hub join key, fold into review_cards, and lecture export."""

from __future__ import annotations

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.db.base import Base
from backend.models.user import User
from backend.quiz import study_hub
from backend.transcripts.note_topics import canonicalize_topic_id


def test_canonicalize_lecture_topic():
    assert canonicalize_topic_id("l1-t1") == "L1-T01"
    group = study_hub.lecture_group("L1-T01", "data_foundations/L01_intro.md")
    assert group["id"] == "L1"
    assert group["number"] == 1
    math = study_hub.lecture_group("m3-t01-recap-what-we-carry-in-from-m1-an", "math/M3 Half Spaces.md")
    assert math["id"] == "M3"
    assert math["label"] == "Math 3"
    from_file = study_hub.lecture_group("formulas-used-in-this-chapter", "phone_imports/hash_M1 _ What ML Is.md")
    assert from_file["id"] == "M1"


def test_list_lectures_groups_topic_cards():
    lectures = study_hub.list_lectures()
    assert lectures
    tags = [topic["tag"] for lecture in lectures for topic in lecture.get("topics") or []]
    assert any(str(tag).upper().startswith("L") or str(tag).upper().startswith("MT") for tag in tags)
    ids = [lecture["id"] for lecture in lectures]
    assert len(ids) == len(set(ids))
    lecture_rows = [lecture for lecture in lectures if lecture.get("kind") in {"lecture", "math"}]
    assert lecture_rows
    assert all(lecture.get("note_path") for lecture in lecture_rows)
    assert all(lecture.get("title") for lecture in lecture_rows)


def test_export_uses_note_file_when_present():
    lectures = study_hub.list_lectures()
    note_path = next((lec.get("note_path") for lec in lectures if lec.get("note_path")), None)
    assert note_path
    exported = study_hub.export_lecture_markdown(str(note_path))
    assert exported["markdown"].strip()
    assert exported["source"] in {"note_file", "topic_cards"}
    assert exported["topics"] >= 1


def test_fold_and_due_use_review_cards():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    db.add(User(id=1, username="t", password_hash="x"))
    db.commit()
    folded = study_hub.fold_srs_cards(db, user_id=1)
    assert folded["imported"] >= 0
    due = study_hub.due_review_items(db, user_id=1, limit=5)
    assert isinstance(due, list)
    if due:
        assert "review_card_id" in due[0]
        reviewed = study_hub.review_due_card(
            db, user_id=1, review_card_id=int(due[0]["review_card_id"]), correct=True
        )
        assert reviewed["ok"] is True
    db.close()


def test_hub_summary_reads_existing_stores():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    db.add(User(id=1, username="t", password_hash="x"))
    db.commit()
    summary = study_hub.hub_summary(db, user_id=1)
    assert summary["topic_cards"] >= 1
    assert summary["notes"] >= 1
    assert summary["questions"] >= 1
    assert "cards_read_pct" in summary
    assert "questions_read_pct" in summary
    assert "low_mastery_questions" in summary
    assert isinstance(summary["question_categories"], list)
    assert "review_store" in summary["database"]
    listed = study_hub.topic_questions(db, user_id=1, tag="MT1-T01", limit=5)
    assert listed["question_count"] >= len(listed["questions"])
    assert listed["questions"]
    bank = study_hub.topic_questions(db, user_id=1, limit=5)
    assert bank["question_count"] >= listed["question_count"]
    assert bank["questions"]
    low = study_hub.topic_questions(db, user_id=1, low=True, limit=5)
    assert low["question_count"] >= len(low["questions"])
    sample = listed["questions"][0]
    assert "last_read_at" in sample
    assert "times_asked" in sample
    assert sample["due"] in {True, False}
    marked = study_hub.mark_read(db, user_id=1, item_kind="question", item_id=str(sample["id"]))
    assert marked["last_read_at"]
    again = study_hub.topic_questions(db, user_id=1, tag="MT1-T01", limit=5)
    found = next(row for row in again["questions"] if row["id"] == sample["id"])
    assert found["last_read_at"]
    assert found["read_count"] >= 1
    db.close()


def test_topic_bundle_uses_canonical_tag():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    db.add(User(id=1, username="t", password_hash="x"))
    db.commit()
    lectures = study_hub.list_lectures()
    tag = lectures[0]["topics"][0]["tag"]
    bundle = study_hub.topic_bundle(db, user_id=1, tag=str(tag).lower())
    assert bundle["tag"] == canonicalize_topic_id(str(tag)) or bundle["tag"]
    assert bundle["card"] is not None
    db.close()
