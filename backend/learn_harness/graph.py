"""Persistent Proposition & Reasoning Knowledge Graph for LearnHarness."""

from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.learn_harness.store import HARNESS_DIR

GRAPH_PATH = HARNESS_DIR / "knowledge_graph.json"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _default_graph() -> dict[str, Any]:
    return {"propositions": [], "chains": [], "indexed_note_mtimes": {}, "updated_at": _now_iso()}


def load_graph() -> dict[str, Any]:
    HARNESS_DIR.mkdir(parents=True, exist_ok=True)
    if not GRAPH_PATH.exists():
        return _default_graph()
    try:
        data = json.loads(GRAPH_PATH.read_text(encoding="utf-8"))
        data.setdefault("propositions", [])
        data.setdefault("chains", [])
        data.setdefault("indexed_note_mtimes", {})
        return data
    except Exception:
        return _default_graph()


def save_graph(graph: dict[str, Any]) -> dict[str, Any]:
    HARNESS_DIR.mkdir(parents=True, exist_ok=True)
    graph["updated_at"] = _now_iso()
    tmp = GRAPH_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(graph, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, GRAPH_PATH)
    return graph


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip().lower())


def _upsert_in_graph(
    graph: dict[str, Any],
    statement: str,
    *,
    topic: str = "General",
    status: str = "probed",
    confidence: float = 0.5,
    mastery: float = 0.5,
    source_session_id: str | None = None,
    source_note: str | None = None,
    source_kind: str | None = None,
    preserve_stronger_status: bool = False,
) -> tuple[dict[str, Any], bool]:
    """Mutate `graph` in memory. Returns (prop, created_new)."""
    stmt = statement.strip()
    if not stmt:
        raise ValueError("Empty proposition statement")
    key = _norm(stmt)
    valid_status = status if status in ("probed", "taught", "mastered", "gap") else "probed"
    for p in graph["propositions"]:
        if _norm(p.get("statement", "")) == key:
            p["topic"] = topic or p.get("topic", "General")
            if not (preserve_stronger_status and p.get("status") in ("mastered", "gap")):
                p["status"] = valid_status
                p["confidence"] = round(max(0.0, min(1.0, float(confidence))), 3)
                p["mastery"] = round(max(0.0, min(1.0, float(mastery))), 3)
            if source_session_id:
                p["source_session_id"] = source_session_id
            if source_note:
                p["source_note"] = source_note
            if source_kind:
                p["source_kind"] = source_kind
            p["updated_at"] = _now_iso()
            return p, False

    prop = {
        "id": f"prop_{uuid.uuid4().hex[:8]}",
        "statement": stmt,
        "topic": (topic or "General").strip(),
        "status": valid_status,
        "confidence": round(max(0.0, min(1.0, float(confidence))), 3),
        "mastery": round(max(0.0, min(1.0, float(mastery))), 3),
        "source_session_id": source_session_id,
        "source_note": source_note,
        "source_kind": source_kind or ("note" if source_note else "session"),
        "created_at": _now_iso(),
        "updated_at": _now_iso(),
    }
    graph["propositions"].append(prop)
    return prop, True


def _add_chain_in_graph(
    graph: dict[str, Any],
    premise_ids: list[str],
    claim_id: str,
    explanation: str = "",
) -> tuple[dict[str, Any] | None, bool]:
    """Mutate `graph` in memory with deduplication. Returns (chain, created_new)."""
    known = {p["id"] for p in graph["propositions"]}
    valid_premises = [pid for pid in premise_ids if pid in known and pid != claim_id]
    if claim_id not in known:
        raise ValueError(f"Unknown claim_id: {claim_id}")
    prem_set = set(valid_premises)
    for existing in graph["chains"]:
        if existing.get("claim_id") == claim_id and set(existing.get("premises", [])) == prem_set:
            return existing, False
    chain = {
        "id": f"chain_{uuid.uuid4().hex[:8]}",
        "premises": valid_premises,
        "claim_id": claim_id,
        "explanation": explanation.strip(),
        "created_at": _now_iso(),
    }
    graph["chains"].append(chain)
    return chain, True


def upsert_proposition(
    statement: str,
    *,
    topic: str = "General",
    status: str = "probed",
    confidence: float = 0.5,
    mastery: float = 0.5,
    source_session_id: str | None = None,
    source_note: str | None = None,
    source_kind: str | None = None,
) -> dict[str, Any]:
    graph = load_graph()
    prop, _ = _upsert_in_graph(
        graph,
        statement,
        topic=topic,
        status=status,
        confidence=confidence,
        mastery=mastery,
        source_session_id=source_session_id,
        source_note=source_note,
        source_kind=source_kind,
    )
    save_graph(graph)
    return prop


def add_reasoning_chain(
    premise_ids: list[str],
    claim_id: str,
    explanation: str = "",
) -> dict[str, Any]:
    graph = load_graph()
    chain, _ = _add_chain_in_graph(graph, premise_ids, claim_id, explanation)
    save_graph(graph)
    return chain or {}


def delete_proposition(prop_id: str) -> bool:
    graph = load_graph()
    before = len(graph["propositions"])
    graph["propositions"] = [p for p in graph["propositions"] if p.get("id") != prop_id]
    if len(graph["propositions"]) == before:
        return False
    graph["chains"] = [
        c
        for c in graph["chains"]
        if c.get("claim_id") != prop_id and prop_id not in c.get("premises", [])
    ]
    save_graph(graph)
    return True


def sync_new_notes_if_needed() -> int:
    """Fast mtime check: auto-index any newly added or edited Markdown notes in data/notes/."""
    from backend.learn_harness.store import NOTES_ROOT

    if not NOTES_ROOT.exists():
        return 0
    graph = load_graph()
    known_mtimes: dict[str, int] = graph.setdefault("indexed_note_mtimes", {})
    changed: list[tuple[Path, str, int]] = []
    for md_path in sorted(NOTES_ROOT.rglob("*.md")):
        try:
            rel = md_path.relative_to(NOTES_ROOT).as_posix()
            parts = rel.split("/")
            if any(part.startswith(".") or part.lower() == "rules" for part in parts):
                continue
            mtime = int(md_path.stat().st_mtime)
        except Exception:
            continue
        if known_mtimes.get(rel) != mtime:
            changed.append((md_path, rel, mtime))

    if not changed:
        return 0

    for md_path, rel, mtime in changed:
        try:
            text = md_path.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        _extract_note_into_graph(graph, rel, text)
        known_mtimes[rel] = mtime
        # Also keep FSRS cards & offline RAG in sync for newly added notes
        try:
            from backend.learn_harness.srs_cards import srs_store
            from backend.learn_harness.rag import NOTES_DIR as RAG_NOTES_DIR, notes_rag

            srs_store.sync_note_to_srs(rel, text)
            notes_rag.index_file(md_path, RAG_NOTES_DIR)
        except Exception:
            pass

    save_graph(graph)
    return len(changed)


def query_graph(
    query: str = "",
    topic: str = "",
    status: str = "",
    source_kind: str = "",
    limit: int = 40,
) -> dict[str, Any]:
    sync_new_notes_if_needed()
    graph = load_graph()
    raw_props = graph.get("propositions", [])
    q = query.strip().lower()
    t = topic.strip().lower()
    st = status.strip().lower()
    sk = source_kind.strip().lower()
    # Keep only topics, notes, and taught sessions unless a specific source_kind is requested
    allowed_kinds = {"", "note", "topic", "session"}
    props = (
        raw_props
        if sk
        else [p for p in raw_props if str(p.get("source_kind") or "").lower() in allowed_kinds]
    )
    matched: list[dict[str, Any]] = []
    for p in props:
        if st and (p.get("status") or "").lower() != st:
            continue
        if sk and (p.get("source_kind") or "").lower() != sk:
            continue
        if t and t not in (p.get("topic") or "").lower() and t not in (p.get("statement") or "").lower():
            continue
        if q and q not in (p.get("statement") or "").lower() and q not in (p.get("topic") or "").lower():
            continue
        matched.append(p)
    # Prioritize gaps first, then most recently updated
    status_rank = {"gap": 0, "probed": 1, "taught": 2, "mastered": 3}
    matched.sort(
        key=lambda p: (status_rank.get(str(p.get("status") or ""), 2), -(len(str(p.get("updated_at") or "")))),
    )
    matched = matched[:limit]
    matched_ids = {p["id"] for p in matched}
    chains = [
        c
        for c in graph.get("chains", [])
        if c.get("claim_id") in matched_ids or any(pid in matched_ids for pid in c.get("premises", []))
    ]
    status_counts = {"gap": 0, "probed": 0, "taught": 0, "mastered": 0}
    for p in props:
        s = str(p.get("status") or "probed")
        if s in status_counts:
            status_counts[s] += 1
    return {
        "propositions": matched,
        "chains": chains,
        "total_propositions": len(props),
        "total_chains": len(graph.get("chains", [])),
        "status_counts": status_counts,
    }


def _map_label(statement: str) -> str:
    """Readable, Mermaid-safe label: drop LaTeX, math-only fragments, and punctuation that breaks rendering."""
    s = re.sub(r"\$[^$]*\$", " ", statement)
    s = re.sub(r"[^A-Za-z0-9 ,.'()\-:]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:44]


def _is_map_worthy(prop: dict[str, Any]) -> bool:
    sk = str(prop.get("source_kind") or "").lower()
    if sk not in ("", "note", "topic", "session"):
        return False
    stmt = str(prop.get("statement") or "")
    if stmt.startswith("["):
        return False
    label = _map_label(stmt)
    return len(re.findall(r"[A-Za-z]", label)) >= 8


def build_graph_map(limit_edges: int = 25) -> dict[str, Any]:
    """Readable subgraph of recent reasoning chains (premise -> claim) for the visual map."""
    graph = load_graph()
    by_id = {p["id"]: p for p in graph.get("propositions", []) if _is_map_worthy(p)}
    chains = sorted(graph.get("chains", []), key=lambda c: str(c.get("created_at") or ""), reverse=True)
    nodes: dict[str, dict[str, str]] = {}
    edges: list[dict[str, str]] = []
    seen_edges: set[tuple[str, str]] = set()
    for c in chains:
        claim = by_id.get(c.get("claim_id"))
        if not claim:
            continue
        for pid in c.get("premises", []):
            prem = by_id.get(pid)
            if not prem or pid == claim["id"] or (pid, claim["id"]) in seen_edges:
                continue
            seen_edges.add((pid, claim["id"]))
            for node in (prem, claim):
                nodes.setdefault(node["id"], {"id": node["id"], "label": _map_label(node["statement"]), "status": node.get("status", "")})
            edges.append({"from": pid, "to": claim["id"]})
            if len(edges) >= limit_edges:
                break
        if len(edges) >= limit_edges:
            break
    return {"nodes": list(nodes.values()), "edges": edges, "total_chains": len(graph.get("chains", []))}


def _extract_note_into_graph(
    graph: dict[str, Any],
    rel_path: str,
    markdown: str,
    *,
    topic: str | None = None,
) -> tuple[int, int]:
    """Extract headings, definitions/formulas, and Check Yourself concepts from Markdown, skipping code fences."""
    inferred_topic = topic or Path(rel_path).stem.replace("_", " ").replace("-", " ").title()
    current_heading = inferred_topic
    heading_prop_id: str | None = None
    in_fence = False
    added_props = 0
    added_chains = 0
    seen_in_note = 0

    for raw_line in markdown.splitlines():
        line = raw_line.strip()
        if line.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or not line:
            continue

        if line.startswith("#"):
            title = re.sub(r"^[#\s]+", "", line).strip()
            title = re.sub(r"\s*\{#.*\}$", "", title).strip()
            if len(title) >= 3 and title.lower() not in ("check yourself", "summary", "references"):
                current_heading = title[:80]
                p, created = _upsert_in_graph(
                    graph,
                    title[:180],
                    topic=inferred_topic,
                    status="taught",
                    confidence=0.6,
                    mastery=0.5,
                    source_note=rel_path,
                    source_kind="note",
                    preserve_stronger_status=True,
                )
                heading_prop_id = p["id"]
                if created:
                    added_props += 1
                seen_in_note += 1
            continue

        # Bullet points with definitions/formulas, or numbered Check Yourself stems
        is_bullet = line.startswith(("- ", "* ", "+ "))
        is_check_q = bool(re.match(r"^\d+\.\s+\*\*.+\*\*", line))
        text = line[2:].strip() if is_bullet else re.sub(r"^\d+\.\s+", "", line).strip()
        if len(text) < 14 or len(text) > 260:
            continue
        if (is_bullet and (":" in text or "**" in text or "$" in text or "->" in text or "⇒" in text)) or is_check_q:
            clean = re.sub(r"\*\*(.+?)\*\*", r"\1", text).strip()
            clean = re.sub(r"`([^`]+)`", r"\1", clean).strip()
            p, created = _upsert_in_graph(
                graph,
                clean[:220],
                topic=current_heading[:60],
                status="taught",
                confidence=0.55,
                mastery=0.45,
                source_note=rel_path,
                source_kind="note",
                preserve_stronger_status=True,
            )
            if created:
                added_props += 1
            seen_in_note += 1
            if heading_prop_id and heading_prop_id != p["id"]:
                _, chain_created = _add_chain_in_graph(
                    graph, [heading_prop_id], p["id"], explanation=f"From {rel_path}"
                )
                if chain_created:
                    added_chains += 1
            if seen_in_note >= 28:
                break

    return added_props, added_chains


def import_markdown_note(rel_path: str, markdown: str, *, topic: str | None = None) -> dict[str, Any]:
    """Extract key propositions and heading-to-claim reasoning chains from a Markdown note."""
    inferred_topic = topic or Path(rel_path).stem.replace("_", " ").replace("-", " ").title()
    graph = load_graph()
    props_added, chains_added = _extract_note_into_graph(graph, rel_path, markdown, topic=inferred_topic)
    save_graph(graph)
    return {
        "note": rel_path,
        "topic": inferred_topic,
        "propositions_imported": props_added,
        "chains_added": chains_added,
    }


def index_all_to_graph() -> dict[str, Any]:
    """Index Markdown notes and topics into knowledge_graph.json (no quizzes/flashcards/raw problems)."""
    from backend.learn_harness.store import NOTES_ROOT

    graph = load_graph()
    # Prune any previously indexed quiz, flashcard, or raw math-problem entries
    allowed_kinds = {"", "note", "topic", "session"}
    kept_props = [
        p for p in graph.get("propositions", [])
        if str(p.get("source_kind") or "").lower() in allowed_kinds
    ]
    kept_ids = {p["id"] for p in kept_props}
    graph["propositions"] = kept_props
    graph["chains"] = [
        c
        for c in graph.get("chains", [])
        if c.get("claim_id") in kept_ids and all(pid in kept_ids for pid in c.get("premises", []))
    ]

    notes_scanned = 0
    note_props = 0
    cards_scanned = 0
    card_props = 0
    math_scanned = 0
    math_props = 0
    chains_added = 0

    # Markdown notes in data/notes/ (skip rules/ & hidden directories)
    if NOTES_ROOT.exists():
        for md_path in sorted(NOTES_ROOT.rglob("*.md")):
            try:
                rel = md_path.relative_to(NOTES_ROOT).as_posix()
            except ValueError:
                continue
            parts = rel.split("/")
            if any(part.startswith(".") or part.lower() == "rules" for part in parts):
                continue
            try:
                text = md_path.read_text(encoding="utf-8", errors="replace")
            except Exception:
                continue
            notes_scanned += 1
            p_add, c_add = _extract_note_into_graph(graph, rel, text)
            note_props += p_add
            chains_added += c_add
            try:
                graph.setdefault("indexed_note_mtimes", {})[rel] = int(md_path.stat().st_mtime)
            except Exception:
                pass

    save_graph(graph)
    return {
        "notes_scanned": notes_scanned,
        "note_propositions_added": note_props,
        "cards_scanned": cards_scanned,
        "card_propositions_added": card_props,
        "math_questions_scanned": math_scanned,
        "math_propositions_added": math_props,
        "chains_added": chains_added,
        "total_propositions": len(graph["propositions"]),
        "total_chains": len(graph["chains"]),
    }


_SHARED_CONCEPTS: list[tuple[str, str]] = [
    ("Python", r"\bpython\b"),
    ("NumPy", r"\bnumpy\b|\bnp\."),
    ("Pandas", r"\bpandas\b|\bpd\."),
    ("Matplotlib", r"\bmatplotlib\b|\bplt\."),
    ("Seaborn", r"\bseaborn\b|\bsns\."),
    ("DataFrame", r"\bdataframe\b"),
    ("Series", r"\bpd\.series\b|\bseries\b"),
    ("Vectorization", r"\bvectoriz\w*"),
    ("Broadcasting", r"\bbroadcast\w*"),
    ("Stacking", r"\bvstack\b|\bhstack\b|\bstacking\b"),
    ("Indexing & Slicing", r"\bslicing\b|\bfancy indexing\b|\bboolean indexing\b|\b\.loc\b|\b\.iloc\b"),
    ("GroupBy", r"\bgroupby\b"),
    ("Merge & Join", r"\bpd\.merge\b|\bmerge\b|\binner join\b|\bleft join\b"),
    ("Datetime", r"\bdatetime\b|\bto_datetime\b|\btimestamp\b"),
    ("Missing Values", r"\bfillna\b|\bdropna\b|\bmissing values?\b|\bnotna\b|\bisna\b"),
    ("Reshaping", r"\breshape\b|\bpivot\b|\bmelt\b"),
    ("SQL", r"\bsql\b"),
    ("Probability", r"\bprobability\b"),
    ("Conditional Probability", r"\bconditional probability\b"),
    ("Bayes' Theorem", r"\bbayes\b"),
    ("Independence", r"\bindependent\b|\bindependence\b"),
    ("Mutually Exclusive", r"\bmutually exclusive\b|\bexclusive\b"),
    ("Random Variable", r"\brandom variable\b"),
    ("Expectation & Variance", r"\bexpected value\b|\bexpectation\b|\bvariance\b"),
    ("Total Probability", r"\btotal probability\b"),
    ("Hyperplane", r"\bhyperplane\b"),
    ("Half-Space", r"\bhalf[- ]space\b"),
    ("Dot Product", r"\bdot product\b"),
    ("Linear Boundary", r"\bdecision boundary\b|\blinear boundary\b"),
    ("Loss Function", r"\bloss function\b"),
    ("Gradient", r"\bgradient\b"),
    ("Matrix", r"\bmatrix\b|\bmatrices\b|\btranspose\b"),
    ("Visualization", r"\bhistogram\b|\bscatter plot\b|\bbar chart\b|\bboxplot\b|\bvisualization\b"),
    ("Jupyter / Colab", r"\bjupyter\b|\bcolab\b"),
    ("Scikit-learn", r"\bscikit-learn\b|\bsklearn\b"),
    ("Machine Learning", r"\bmachine learning\b|\bclassification\b|\bregression\b"),
]

_SKIP_HEADINGS = {
    "summary", "references", "check yourself", "table of contents",
    "overview", "introduction", "conclusion", "quiz", "practice", "exercises",
    "quick review", "key takeaways", "notes", "examples",
}


def build_constellation() -> dict[str, Any]:
    """Build a rich Topics & Notes constellation graph (no quizzes) for the full-screen Knowledge Graph view."""
    from datetime import datetime
    from backend.learn_harness.store import NOTES_ROOT

    nodes: dict[str, dict[str, Any]] = {}
    edges: list[dict[str, Any]] = []
    seen_edges: set[tuple[str, str]] = set()
    notes_table: list[dict[str, Any]] = []
    note_texts: dict[str, str] = {}
    folder_notes: dict[str, list[str]] = {}
    prev_map: dict[str, list[str]] = {}
    next_map: dict[str, list[str]] = {}

    def add_edge(src: str, dst: str, kind: str, **extra: Any) -> None:
        if src == dst or (src, dst) in seen_edges or (dst, src) in seen_edges:
            return
        seen_edges.add((src, dst))
        e: dict[str, Any] = {"source": src, "target": dst, "kind": kind}
        e.update(extra)
        edges.append(e)

    if not NOTES_ROOT.exists():
        return {"nodes": [], "edges": [], "clusters": [], "notes_table": []}

    note_files: list[Path] = []
    for p in sorted(NOTES_ROOT.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in (".md", ".pdf"):
            continue
        try:
            rel = p.relative_to(NOTES_ROOT).as_posix()
        except ValueError:
            continue
        parts = rel.split("/")
        if any(part.startswith(".") or part.lower() == "rules" for part in parts):
            continue
        note_files.append(p)

    for path in note_files:
        rel = path.relative_to(NOTES_ROOT).as_posix()
        parts = rel.split("/")
        folder = parts[0] if len(parts) > 1 else "general"
        is_pdf = path.suffix.lower() == ".pdf"
        note_id = f"note:{rel}"
        title = path.stem.replace("_", " ").strip()
        try:
            mtime = datetime.fromtimestamp(path.stat().st_mtime).strftime("%d %b")
        except Exception:
            mtime = ""

        nodes[note_id] = {
            "id": note_id,
            "label": title[:48],
            "full_label": title,
            "kind": "note",
            "source": "PDF" if is_pdf else "Note",
            "cluster": folder,
            "rel_path": rel,
            "updated_at": mtime,
            "degree": 0,
            "preview": [],
        }

        matched_concepts: list[str] = []
        matched_headings: list[str] = []

        if is_pdf:
            text_for_concepts = title
        else:
            try:
                raw = path.read_text(encoding="utf-8", errors="replace")
            except Exception:
                raw = ""
            # Strip fenced code blocks for cleaner concept & heading extraction
            stripped_lines: list[str] = []
            in_fence = False
            for line in raw.splitlines():
                s = line.strip()
                if s.startswith("```"):
                    in_fence = not in_fence
                    continue
                if not in_fence:
                    stripped_lines.append(line)
                    if s.startswith("#"):
                        h = re.sub(r"^[#\s]+", "", s).strip()
                        h = re.sub(r"\s*\{#.*\}$", "", h).strip()
                        h = re.sub(r"\$[^$]*\$", "", h).strip()
                        h = re.sub(r"[*_`]", "", h).strip()
                        if len(h) >= 4 and h.lower() not in _SKIP_HEADINGS and not h.lower().startswith("check "):
                            if len(matched_headings) < 8:
                                matched_headings.append(h[:52])
            text_for_concepts = title + "\n" + "\n".join(stripped_lines)

        note_texts[note_id] = text_for_concepts
        nodes[note_id]["preview"] = matched_headings[:4]
        folder_notes.setdefault(folder, []).append(note_id)
        lower_text = text_for_concepts.lower()
        for concept_name, pattern in _SHARED_CONCEPTS:
            if re.search(pattern, lower_text, re.IGNORECASE):
                cid = f"concept:{_norm(concept_name)}"
                if cid not in nodes:
                    nodes[cid] = {
                        "id": cid,
                        "label": concept_name,
                        "full_label": concept_name,
                        "kind": "concept",
                        "cluster": folder,
                        "degree": 0,
                    }
                add_edge(note_id, cid, "concept")
                matched_concepts.append(concept_name)

        prev_hid: str | None = None
        for h in matched_headings:
            hid = f"topic:{_norm(h)[:40]}"
            if hid not in nodes:
                nodes[hid] = {
                    "id": hid,
                    "label": h[:36],
                    "full_label": h,
                    "kind": "topic",
                    "cluster": folder,
                    "rel_path": rel,
                    "degree": 0,
                }
            add_edge(note_id, hid, "heading")
            if prev_hid and prev_hid != hid:
                add_edge(prev_hid, hid, "sequence")
                next_map.setdefault(prev_hid, []).append(hid)
                prev_map.setdefault(hid, []).append(prev_hid)
            prev_hid = hid

        notes_table.append({
            "id": note_id,
            "title": path.stem,
            "rel_path": rel,
            "folder": folder,
            "source": "PDF" if is_pdf else "Note",
            "concepts": matched_concepts[:6],
            "headings_count": len(matched_headings),
            "connections": 0,
            "updated_at": mtime,
        })

    # Wire natural folder-order prerequisite/next chains (e.g. L01 -> L02 -> L03)
    for _folder, nids in folder_notes.items():
        if len(nids) < 2:
            continue
        for i in range(len(nids) - 1):
            a, b = nids[i], nids[i + 1]
            next_map.setdefault(a, []).append(b)
            prev_map.setdefault(b, []).append(a)

    # Automatic TF-IDF content-similarity links across all notes (works for any subject/folder)
    import math
    from collections import Counter

    stopwords = {
        "the", "and", "for", "that", "with", "this", "from", "are", "was", "were", "have", "has",
        "not", "but", "you", "your", "can", "will", "into", "when", "where", "what", "which", "how",
        "why", "each", "more", "some", "than", "then", "also", "only", "very", "just", "like", "use",
        "used", "using", "one", "two", "all", "any", "its", "they", "them", "their", "our", "out",
        "about", "over", "under", "between", "such", "does", "did", "done", "same", "other", "both",
        "here", "there", "these", "those", "because", "while", "after", "before", "example", "note",
        "notes", "true", "false", "none", "return", "print", "import", "def", "class", "data",
    }
    doc_tokens: dict[str, Counter[str]] = {}
    df: Counter[str] = Counter()
    for nid, txt in note_texts.items():
        toks = [
            w for w in re.findall(r"[a-z][a-z0-9_]{2,}", txt.lower())
            if w not in stopwords and not w.isdigit()
        ]
        if not toks:
            continue
        c = Counter(toks)
        doc_tokens[nid] = c
        for term in c:
            df[term] += 1

    n_docs = max(1, len(doc_tokens))
    tfidf: dict[str, dict[str, float]] = {}
    norms: dict[str, float] = {}
    for nid, counts in doc_tokens.items():
        total = sum(counts.values()) or 1
        vec: dict[str, float] = {}
        sq = 0.0
        for term, cnt in counts.items():
            # Skip terms appearing in only 1 doc (can't contribute to similarity)
            if df[term] < 2:
                continue
            w = (cnt / total) * (math.log((n_docs + 1) / (df[term] + 1)) + 1.0)
            vec[term] = w
            sq += w * w
        tfidf[nid] = vec
        norms[nid] = math.sqrt(sq) or 1.0

    note_id_list = list(tfidf.keys())
    pair_sims: dict[str, list[tuple[float, str, list[str]]]] = {nid: [] for nid in note_id_list}
    for i in range(len(note_id_list)):
        a = note_id_list[i]
        va = tfidf[a]
        if not va:
            continue
        for j in range(i + 1, len(note_id_list)):
            b = note_id_list[j]
            vb = tfidf[b]
            if not vb:
                continue
            common = [t for t in va if t in vb]
            if not common:
                continue
            dot = sum(va[t] * vb[t] for t in common)
            sim = dot / (norms[a] * norms[b])
            if sim >= 0.14:
                top_terms = sorted(common, key=lambda t: va[t] * vb[t], reverse=True)[:3]
                pair_sims[a].append((sim, b, top_terms))
                pair_sims[b].append((sim, a, top_terms))

    for a, candidates in pair_sims.items():
        candidates.sort(key=lambda x: x[0], reverse=True)
        for sim, b, top_terms in candidates[:3]:
            add_edge(a, b, "similar", weight=round(sim, 2), shared_terms=top_terms)

    # Overlay mastery & gap status from knowledge_graph.json
    kg = load_graph()
    note_status_rank = {"gap": 3, "probed": 2, "taught": 1, "mastered": 4}
    # Most recent proposition for a note decides its color, so a later "taught" clears an old gap
    note_best_status: dict[str, str] = {}
    note_latest: dict[str, str] = {}
    for p in sorted(kg.get("propositions", []), key=lambda x: str(x.get("updated_at") or "")):
        sn = str(p.get("source_note") or "")
        if not sn:
            continue
        nid = f"note:{sn}"
        note_best_status[nid] = str(p.get("status") or "")
        note_latest[nid] = str(p.get("updated_at") or "")

    # Compute node degrees and update notes_table connection counts
    deg: dict[str, int] = {}
    for e in edges:
        deg[e["source"]] = deg.get(e["source"], 0) + 1
        deg[e["target"]] = deg.get(e["target"], 0) + 1
    for nid, n in nodes.items():
        n["degree"] = deg.get(nid, 0)
        if nid in note_best_status:
            n["status"] = note_best_status[nid]
        if prev_map.get(nid):
            n["prev_ids"] = list(dict.fromkeys(prev_map[nid]))[:4]
        if next_map.get(nid):
            n["next_ids"] = list(dict.fromkeys(next_map[nid]))[:4]
    for row in notes_table:
        row["connections"] = deg.get(row["id"], 0)

    clusters = sorted({str(n.get("cluster") or "general") for n in nodes.values()})

    # Compute 1-click "Study Next" recommendation:
    # 1) Note with a detected gap (prefer its prerequisite if that also isn't mastered)
    # 2) Otherwise earliest note that isn't mastered yet
    recommended_next: dict[str, Any] | None = None
    note_nodes = [n for n in nodes.values() if n.get("kind") == "note" and n.get("source") != "PDF"]
    gap_notes = [n for n in note_nodes if n.get("status") == "gap"]
    if gap_notes:
        pick = gap_notes[0]
        reason = "Detected gap — probe & fix this first"
        for pid in pick.get("prev_ids") or []:
            pnode = nodes.get(pid)
            if pnode and pnode.get("status") != "mastered":
                pick = pnode
                reason = f"Prerequisite for {gap_notes[0]['label'][:28]}"
                break
        recommended_next = {
            "id": pick["id"],
            "label": pick["label"],
            "full_label": pick["full_label"],
            "rel_path": pick.get("rel_path"),
            "reason": reason,
        }
    else:
        unmastered = [n for n in note_nodes if n.get("status") != "mastered"]
        if unmastered:
            pick = unmastered[0]
            recommended_next = {
                "id": pick["id"],
                "label": pick["label"],
                "full_label": pick["full_label"],
                "rel_path": pick.get("rel_path"),
                "reason": "Next topic in your notes — probe to check mastery",
            }

    return {
        "nodes": list(nodes.values()),
        "edges": edges,
        "clusters": clusters,
        "notes_table": notes_table,
        "recommended_next": recommended_next,
    }
