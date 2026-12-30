"""Regression tests for LearnHarness confidence calibration, CHECK cards, unified graph indexer, and export."""

from __future__ import annotations

import json

from backend.learn_harness.agents import apply_structured_blocks, build_chat_messages
from backend.learn_harness.graph import _extract_note_into_graph, index_all_to_graph, query_graph
from backend.learn_harness.store import export_session_markdown


def test_note_extraction_skips_code_fences():
    graph = {"propositions": [], "chains": []}
    md = """# Cell Biology

- **Mitochondria**: Generates ATP via oxidative phosphorylation.

```figure
# Not a heading inside figure fence
- **Fake**: should never be indexed
```

## Check Yourself
1. **Which organelle synthesizes most cellular ATP?**
"""
    added_p, added_c = _extract_note_into_graph(graph, "bio/cell.md", md)
    assert added_p >= 2
    assert added_c >= 1
    stmts = [p["statement"] for p in graph["propositions"]]
    assert any("Mitochondria" in s for s in stmts)
    assert not any("Fake" in s or "Not a heading" in s for s in stmts)


def test_latex_check_and_problem_blocks_survive_raw_backslashes():
    sess = {"id": "lh_latex", "topic": "Bayes", "phase": "probe", "turns": []}
    raw = (
        "Take a look at this quick check:\n"
        '<<<CHECK {"mode":"recall","concept":"union","question":"What does $P(A \\cup B)$ mean?",'
        '"reference_answer":"$P(A \\cup B)=P(A)+P(B)-P(A \\cap B)$","why":"union"}>>>'
    )
    clean, actions, _ = apply_structured_blocks(sess, raw)
    assert clean == "Take a look at this quick check:"
    assert sess["active_check"]["question"] == "What does $P(A \\cup B)$ mean?"
    assert "\\cup" in sess["active_check"]["reference_answer"]
    assert any(a["type"] == "check" for a in actions)

    problem = (
        "Here is your first problem:\n"
        '<<<PROBLEM {"prompt":"A test has sensitivity $\\frac{P(A \\cap B)}{P(B)}$. Find $P(B|A)$.",'
        '"expected_answer":"Bayes","solution_steps":"Use $\\frac{P(A|B)P(B)}{P(A)}$",'
        '"topic":"Bayes","hint":"Condition on the evidence","use_canvas":false}>>>'
    )
    apply_structured_blocks(sess, problem)
    assert sess["active_problem"]["prompt"].startswith("A test has sensitivity")
    assert "\\frac" in sess["active_problem"]["prompt"]
    assert sess["active_check"] is None


def test_unreadable_block_stays_visible_instead_of_vanishing():
    sess = {"id": "lh_keep", "topic": "Bayes", "phase": "practice", "turns": []}
    raw = 'Here is your first problem:\n<<<PROBLEM {"prompt": "unterminated}>>>'
    clean, actions, _ = apply_structured_blocks(sess, raw)
    assert "unterminated" in clean
    assert actions == []
    assert sess.get("active_problem") is None


def test_check_and_committed_problem_blocks():
    sess = {
        "id": "lh_test",
        "topic": "Cell Biology",
        "phase": "probe",
        "turns": [],
        "side_threads": [
            {
                "selected_text": "ATP synthase",
                "question": "Why does it spin?",
                "answer": "Proton gradient drives rotation.",
            }
        ],
    }
    chk_payload = json.dumps(
        {
            "mode": "mcq",
            "concept": "Mitochondria",
            "question": "Main ATP production organelle?",
            "options": ["Nucleus", "Mitochondria", "Golgi"],
            "correct_index": 1,
            "why": "Oxidative phosphorylation happens across the inner mitochondrial membrane.",
        }
    )
    clean, actions, _ = apply_structured_blocks(sess, f"Quick check!\n<<<CHECK {chk_payload}>>>")
    assert clean == "Quick check!"
    assert sess["active_check"]["mode"] == "mcq"
    assert sess["active_check"]["correct_index"] == 1
    assert any(a["type"] == "check" for a in actions)

    msgs = build_chat_messages(
        sess,
        "Selected Nucleus",
        think_out_loud="I guessed Nucleus because of DNA",
        confidence=5,
        calibration="Overconfident miss",
    )
    assert "Why does it spin?" in msgs[0]["content"]
    assert "Self-reported confidence: 5/5 (Certain)" in msgs[-1]["content"]
    assert "Overconfident miss" in msgs[-1]["content"]

    prob_payload = json.dumps(
        {
            "prompt": "Explain what happens if the inner mitochondrial membrane becomes leaky to H+.",
            "expected_answer": "ATP synthesis drops while heat rises (uncoupling).",
            "solution_steps": "1. Proton gradient dissipates. 2. ATP synthase loses PMF.",
            "use_canvas": False,
        }
    )
    apply_structured_blocks(sess, f"Try this:\n<<<PROBLEM {prob_payload}>>>")
    assert sess["active_problem"]["revealed"] is False
    assert sess["active_problem"]["use_canvas"] is False

    apply_structured_blocks(sess, 'Great work! <<<ACTION {"type":"conclude","summary":"done"}>>>')
    assert sess["active_problem"]["revealed"] is True


def test_export_session_markdown():
    md = export_session_markdown(
        {
            "id": "lh_exp",
            "title": "Cell Bio Session",
            "topic": "Cell Biology",
            "phase": "teach",
            "plan_mermaid": "graph TD\n  A[Membrane] --> B[ATP]",
            "calibration_stats": {
                "total_rated": 2,
                "well_calibrated": 1,
                "overconfident_misses": 1,
                "underconfident_hits": 0,
            },
            "turns": [
                {
                    "role": "user",
                    "phase": "probe",
                    "content": "Nucleus",
                    "think_out_loud": "DNA control center",
                    "confidence": 5,
                    "calibration": "Overconfident miss",
                }
            ],
            "side_threads": [
                {"selected_text": "PMF", "question": "What is PMF?", "answer": "Proton motive force."}
            ],
        }
    )
    assert "Confidence 5/5 (Certain)" in md
    assert "Overconfident miss" in md
    assert "```mermaid" in md
    assert "Proton motive force." in md


def test_index_all_to_graph_runs_cleanly():
    res = index_all_to_graph()
    assert res["notes_scanned"] >= 1
    assert res["total_propositions"] >= 1
    g = query_graph(limit=10)
    assert "status_counts" in g
    assert g["total_propositions"] == res["total_propositions"]


def test_scope_folder_limits_context_and_lists_folders():
    from backend.learn_harness.agents import build_system_prompt
    from backend.learn_harness.store import (
        NOTES_ROOT,
        create_session,
        delete_session,
        list_note_folders,
        normalize_scope_folder,
    )

    assert normalize_scope_folder("../etc") == ""
    assert normalize_scope_folder("rules/x") == ""
    assert normalize_scope_folder("/data_foundations/") == "data_foundations"

    folders = {f["path"] for f in list_note_folders()}
    assert "data_foundations" in folders and "math" in folders

    rec = create_session("NumPy broadcasting", scope_folder="data_foundations")
    try:
        assert rec["scope_folder"] == "data_foundations"
        prompt = build_system_prompt(rec)
        assert "Learning Scope: data/notes/data_foundations/" in prompt
        assert (NOTES_ROOT / "data_foundations").is_dir()
    finally:
        delete_session(rec["id"])
