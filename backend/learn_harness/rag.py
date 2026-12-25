"""Offline Multimodal Notes & Math RAG over unified data/notes/.

Uses MediaPipe UniversalEmbedder / TextEmbedder when available & downloaded,
and falls back to a fast, deterministic 512-dim hashed n-gram vector index in
SQLite (data/notes/.rag_index/notes_rag.db) so semantic search over Markdown,
PDFs, text files, and math diagram images works 100% offline out of the box.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
import threading
from pathlib import Path
from typing import Any

from backend.learn_harness.edge_ai import MODELS_DIR, MODEL_CATALOG, STUDY_ROOT

NOTES_DIR = STUDY_ROOT / "data" / "notes"
RAG_INDEX_DIR = NOTES_DIR / ".rag_index"
RAG_DB_PATH = RAG_INDEX_DIR / "notes_rag.db"

TEXT_EXTS = frozenset({".md", ".markdown", ".txt"})
PDF_EXTS = frozenset({".pdf"})
IMAGE_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
ALL_RAG_EXTS = TEXT_EXTS | PDF_EXTS | IMAGE_EXTS

VEC_DIM = 512

_FRONTMATTER_RE = re.compile(r"^\s*---\s*\n(.*?)\n---\s*(?:\n|$)", re.DOTALL)
_INLINE_TAG_RE = re.compile(r"(?<![A-Za-z0-9_/])#([A-Za-z][A-Za-z0-9_/-]{1,40})")
_TOPIC_ID_RE = re.compile(r"\b((?:L|MT)\d+-T\d+)\b", re.IGNORECASE)
_CODE_FENCE_RE = re.compile(r"```.*?```", re.DOTALL)


def _norm_tag(raw: str) -> str:
    t = (raw or "").strip()
    t = re.sub(r"^[\s\-\*#\[\]\"']+|[\s\[\]\"',;]+$", "", t)
    t = re.sub(r"\s+", "-", t)
    t = t.strip("-#\"'")
    if not t:
        return ""
    if re.match(r"^(?:L|MT)\d+-T\d+$", t, re.IGNORECASE):
        return t.upper()
    return t.lower()[:48]


def extract_note_tags(text: str, rel_path: str) -> list[str]:
    """Extract tags from YAML frontmatter, inline #tags, L*/MT* topic IDs, and path."""
    tags: list[str] = []
    seen: set[str] = set()

    def add(raw: str) -> None:
        t = _norm_tag(raw)
        if not t or t in seen or len(t) < 2:
            return
        # Skip hex colors like #fff / #a1b2c3
        if re.fullmatch(r"[0-9a-f]{3}|[0-9a-f]{6}", t):
            return
        seen.add(t)
        tags.append(t)

    body = text or ""
    # 1. YAML frontmatter tags
    fm = _FRONTMATTER_RE.match(body)
    if fm:
        block = fm.group(1)
        body = body[fm.end() :]
        m_inline = re.search(r"^tags\s*:\s*\[([^\]]*)\]", block, re.MULTILINE | re.IGNORECASE)
        if m_inline:
            for item in m_inline.group(1).split(","):
                add(item)
        else:
            m_single = re.search(r"^tags\s*:\s*(.+)$", block, re.MULTILINE | re.IGNORECASE)
            if m_single and m_single.group(1).strip():
                for item in re.split(r"[,;]", m_single.group(1)):
                    add(item)
            else:
                m_list = re.search(
                    r"^tags\s*:\s*\n((?:\s*-\s*.+\n?)+)", block, re.MULTILINE | re.IGNORECASE
                )
                if m_list:
                    for line in m_list.group(1).splitlines():
                        add(re.sub(r"^\s*-\s*", "", line))

    # 2. Inline #tags & L*/MT* topic IDs outside fenced code blocks
    cleaned = _CODE_FENCE_RE.sub(" ", body)
    for m in _INLINE_TAG_RE.finditer(cleaned):
        add(m.group(1))
    for m in _TOPIC_ID_RE.finditer(cleaned):
        add(m.group(1))

    # 3. Folder / filename fallback tags so every note is browsable by tag
    parts = [p for p in rel_path.replace("\\", "/").split("/") if p]
    if len(parts) >= 2:
        add(parts[0])
    stem = Path(rel_path).stem
    for m in _TOPIC_ID_RE.finditer(stem):
        add(m.group(1))
    # Derive a clean subject tag from filename (e.g. L01_intro_dav_numpy_notes -> numpy)
    stem_tokens = [
        tok for tok in re.split(r"[_\-\s]+", stem.lower())
        if len(tok) >= 3 and tok not in {"notes", "note", "intro", "lecture", "chapter", "part", "final", "draft"}
        and not re.fullmatch(r"l\d+|mt\d+|\d+", tok)
    ]
    if not tags and stem_tokens:
        add(stem_tokens[0])
    elif stem_tokens:
        add(stem_tokens[0])

    return tags[:16]


def _chunk_text(text: str, chunk_size: int = 512, overlap: int = 100) -> list[str]:
    clean = re.sub(r"\r\n?", "\n", text or "").strip()
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]
    chunks: list[str] = []
    start = 0
    step = max(64, chunk_size - overlap)
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        if end < len(clean):
            cut = clean.rfind("\n", start + step // 2, end)
            if cut == -1:
                cut = clean.rfind(" ", start + step // 2, end)
            if cut > start + 64:
                end = cut
        chunk = clean[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= len(clean):
            break
        start = max(start + 1, end - overlap)
    return chunks


def _hashed_embedding(text: str, dim: int = VEC_DIM) -> list[float]:
    """Deterministic L2-normalized hashed word + bigram embedding."""
    vec = [0.0] * dim
    tokens = re.findall(r"[a-z0-9_]+", (text or "").lower())
    if not tokens:
        return vec
    features: list[tuple[str, float]] = [(t, 1.0) for t in tokens if len(t) >= 2]
    for i in range(len(tokens) - 1):
        features.append((f"{tokens[i]}_{tokens[i + 1]}", 1.35))
    for feat, weight in features:
        h = int(hashlib.blake2b(feat.encode("utf-8"), digest_size=4).hexdigest(), 16)
        idx = h % dim
        sign = 1.0 if (h & 1) == 0 else -1.0
        vec[idx] += sign * weight
    norm = math.sqrt(sum(x * x for x in vec))
    if norm > 0:
        vec = [round(x / norm, 5) for x in vec]
    return vec


def _cosine(a: list[float], b: list[float]) -> float:
    n = min(len(a), len(b))
    if n == 0:
        return 0.0
    return sum(a[i] * b[i] for i in range(n))


def _extract_pdf_text(path: Path, max_chars: int = 40000) -> str:
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(str(path))
        parts: list[str] = []
        total = 0
        for page in reader.pages:
            t = page.extract_text() or ""
            if t:
                parts.append(t)
                total += len(t)
                if total >= max_chars:
                    break
        return "\n".join(parts)[:max_chars]
    except Exception:
        return ""


class NotesRagIndex:
    """SQLite-persisted incremental semantic index over data/notes/."""

    def __init__(self, db_path: Path = RAG_DB_PATH) -> None:
        self._db_path = db_path
        self._lock = threading.Lock()
        self._mp_embedder: Any = None
        self._engine_name = "hashed-ngram:offline"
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
                CREATE TABLE IF NOT EXISTS rag_files (
                    rel_path TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    mtime_ns INTEGER NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    engine TEXT NOT NULL,
                    tags_json TEXT NOT NULL DEFAULT '[]'
                );
                CREATE TABLE IF NOT EXISTS rag_chunks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    rel_path TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    kind TEXT NOT NULL,
                    snippet TEXT NOT NULL,
                    vec_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_rag_chunks_path ON rag_chunks(rel_path);
                """
            )
            cols = {r["name"] for r in conn.execute("PRAGMA table_info(rag_files)").fetchall()}
            if "tags_json" not in cols:
                conn.execute("ALTER TABLE rag_files ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'")

    def _ensure_mp_embedder(self) -> Any:
        if self._mp_embedder is not None:
            return self._mp_embedder
        # Prefer UniversalEmbedder if present, else TextEmbedder if downloaded
        uni_path = MODELS_DIR / MODEL_CATALOG["universal_embedder"]["filename"]
        txt_path = MODELS_DIR / MODEL_CATALOG["text_embedder"]["filename"]
        try:
            import mediapipe as mp  # type: ignore

            ret_mod = getattr(mp.tasks, "retrieval", None)
            if ret_mod is not None and uni_path.is_file():
                opts = ret_mod.UniversalEmbedderOptions(
                    base_options=mp.tasks.BaseOptions(model_asset_path=str(uni_path)),
                    l2_normalize=True,
                )
                self._mp_embedder = ("universal", ret_mod.UniversalEmbedder.create_from_options(opts))
                self._engine_name = "mediapipe:UniversalEmbedder"
                return self._mp_embedder
            if hasattr(mp.tasks, "text") and hasattr(mp.tasks.text, "TextEmbedder") and txt_path.is_file():
                opts = mp.tasks.text.TextEmbedderOptions(
                    base_options=mp.tasks.BaseOptions(model_asset_path=str(txt_path)),
                    l2_normalize=True,
                )
                self._mp_embedder = ("text", mp.tasks.text.TextEmbedder.create_from_options(opts))
                self._engine_name = "mediapipe:TextEmbedder"
                return self._mp_embedder
        except Exception:
            pass
        return None

    def embed_text(self, text: str) -> list[float]:
        """Public vector embedding helper shared with SRS card dedup & search."""
        return self._embed_text(text)

    def _embed_text(self, text: str) -> list[float]:
        emb = self._ensure_mp_embedder()
        if emb is not None:
            kind, task = emb
            try:
                if kind == "universal":
                    res = task.embed_text(text[:2000])
                else:
                    res = task.embed(text[:2000])
                vec = list(res.embeddings[0].float_embedding)
                if vec:
                    return [round(float(x), 5) for x in vec]
            except Exception:
                pass
        return _hashed_embedding(text)

    def _embed_image(self, path: Path, rel_path: str) -> list[float]:
        emb = self._ensure_mp_embedder()
        if emb is not None and emb[0] == "universal":
            try:
                import mediapipe as mp  # type: ignore

                img = mp.Image.create_from_file(str(path))
                res = emb[1].embed_image(img)
                vec = list(res.embeddings[0].float_embedding)
                if vec:
                    return [round(float(x), 5) for x in vec]
            except Exception:
                pass
        caption = f"image diagram screenshot {rel_path.replace('/', ' ').replace('_', ' ')}"
        return self._embed_text(caption)

    def index_file(self, path: Path, notes_root: Path = NOTES_DIR) -> bool:
        if not path.is_file():
            return False
        ext = path.suffix.lower()
        if ext not in ALL_RAG_EXTS:
            return False
        rel = path.relative_to(notes_root).as_posix()
        if rel.startswith(".") or "/." in rel or rel.startswith("rules/"):
            return False
        st = path.stat()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT mtime_ns, size_bytes, engine, tags_json FROM rag_files WHERE rel_path = ?",
                (rel,),
            ).fetchone()
            if (
                row is not None
                and row["mtime_ns"] == st.st_mtime_ns
                and row["size_bytes"] == st.st_size
                and row["engine"] == self._engine_name
                and row["tags_json"] not in (None, "", "[]")
            ):
                return False

            conn.execute("DELETE FROM rag_chunks WHERE rel_path = ?", (rel,))
            chunks_to_insert: list[tuple[str, int, str, str, str]] = []
            tags: list[str] = []

            if ext in IMAGE_EXTS:
                kind = "image"
                vec = self._embed_image(path, rel)
                snippet = f"[Image] {rel}"
                chunks_to_insert.append((rel, 0, kind, snippet, json.dumps(vec)))
                tags = extract_note_tags("", rel)
            else:
                kind = "pdf" if ext in PDF_EXTS else "note"
                text = (
                    _extract_pdf_text(path)
                    if ext in PDF_EXTS
                    else path.read_text(encoding="utf-8", errors="replace")
                )
                tags = extract_note_tags(text, rel)
                header_prefix = f"{rel.replace('/', ' ').replace('_', ' ')} {' '.join(tags)}\n"
                for idx, chunk in enumerate(_chunk_text(text)):
                    vec = self._embed_text(header_prefix + chunk if idx == 0 else chunk)
                    chunks_to_insert.append((rel, idx, kind, chunk[:600], json.dumps(vec)))

            if chunks_to_insert:
                conn.executemany(
                    "INSERT INTO rag_chunks (rel_path, chunk_index, kind, snippet, vec_json) VALUES (?, ?, ?, ?, ?)",
                    chunks_to_insert,
                )
            conn.execute(
                "INSERT OR REPLACE INTO rag_files (rel_path, kind, mtime_ns, size_bytes, engine, tags_json) VALUES (?, ?, ?, ?, ?, ?)",
                (rel, kind, st.st_mtime_ns, st.st_size, self._engine_name, json.dumps(tags)),
            )
            return True

    def reindex_all(self, notes_root: Path = NOTES_DIR) -> dict[str, Any]:
        if not notes_root.exists():
            return {"indexed": 0, "pruned": 0, "total_files": 0, "engine": self._engine_name}
        self._ensure_mp_embedder()
        seen: set[str] = set()
        indexed = 0
        for p in notes_root.rglob("*"):
            if not p.is_file():
                continue
            rel = p.relative_to(notes_root).as_posix()
            if rel.startswith(".") or "/." in rel or rel.startswith("rules/"):
                continue
            if p.suffix.lower() not in ALL_RAG_EXTS:
                continue
            seen.add(rel)
            if self.index_file(p, notes_root):
                indexed += 1
        pruned = 0
        with self._lock, self._connect() as conn:
            existing = [r["rel_path"] for r in conn.execute("SELECT rel_path FROM rag_files").fetchall()]
            for rel in existing:
                if rel not in seen:
                    conn.execute("DELETE FROM rag_files WHERE rel_path = ?", (rel,))
                    conn.execute("DELETE FROM rag_chunks WHERE rel_path = ?", (rel,))
                    pruned += 1
        return {
            "indexed": indexed,
            "pruned": pruned,
            "total_files": len(seen),
            "engine": self._engine_name,
        }

    def _ensure_indexed(self) -> None:
        with self._connect() as conn:
            count = conn.execute("SELECT COUNT(*) FROM rag_files").fetchone()[0]
            untagged = conn.execute(
                "SELECT COUNT(*) FROM rag_files WHERE tags_json IS NULL OR tags_json = '' OR tags_json = '[]'"
            ).fetchone()[0]
        if count == 0 or untagged > 0:
            self.reindex_all()

    def list_tags(self) -> list[dict[str, Any]]:
        """List all note tags extracted into the vector DB with note counts."""
        self._ensure_indexed()
        counts: dict[str, list[str]] = {}
        with self._connect() as conn:
            rows = conn.execute("SELECT rel_path, tags_json FROM rag_files").fetchall()
        for r in rows:
            try:
                tags = json.loads(r["tags_json"] or "[]")
            except Exception:
                tags = []
            for t in tags:
                counts.setdefault(str(t), []).append(r["rel_path"])
        out = [
            {"tag": tag, "note_count": len(paths), "notes": sorted(paths)[:6]}
            for tag, paths in counts.items()
        ]
        out.sort(key=lambda x: (-x["note_count"], x["tag"]))
        return out

    def list_files(self) -> list[dict[str, Any]]:
        self._ensure_indexed()
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT rel_path, kind, tags_json FROM rag_files ORDER BY rel_path"
            ).fetchall()
        return [
            {
                "path": r["rel_path"],
                "kind": r["kind"],
                "tags": json.loads(r["tags_json"] or "[]"),
            }
            for r in rows
        ]

    def get_chunks_for_tag(self, tag: str, limit: int = 12) -> list[dict[str, Any]]:
        self._ensure_indexed()
        want = _norm_tag(tag)
        matching_paths: list[str] = []
        with self._connect() as conn:
            for r in conn.execute("SELECT rel_path, tags_json FROM rag_files").fetchall():
                try:
                    tags = [_norm_tag(t) for t in json.loads(r["tags_json"] or "[]")]
                except Exception:
                    tags = []
                if want and want in tags:
                    matching_paths.append(r["rel_path"])
            if not matching_paths:
                # Fallback to semantic search if tag isn't explicitly on any file
                return self.search(tag, limit=limit).get("results", [])
            placeholders = ",".join("?" for _ in matching_paths)
            rows = conn.execute(
                f"SELECT rel_path, chunk_index, kind, snippet FROM rag_chunks WHERE rel_path IN ({placeholders}) ORDER BY rel_path, chunk_index LIMIT ?",
                (*matching_paths, limit),
            ).fetchall()
        return [
            {
                "path": r["rel_path"],
                "chunk_index": r["chunk_index"],
                "kind": r["kind"],
                "snippet": r["snippet"],
            }
            for r in rows
        ]

    def get_chunks_for_note(self, rel_path: str, limit: int = 12) -> list[dict[str, Any]]:
        self._ensure_indexed()
        clean = rel_path.replace("\\", "/").lstrip("/")
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT rel_path, chunk_index, kind, snippet FROM rag_chunks WHERE rel_path = ? ORDER BY chunk_index LIMIT ?",
                (clean, limit),
            ).fetchall()
        return [
            {
                "path": r["rel_path"],
                "chunk_index": r["chunk_index"],
                "kind": r["kind"],
                "snippet": r["snippet"],
            }
            for r in rows
        ]

    def search(self, query: str, limit: int = 8, tag: str | None = None) -> dict[str, Any]:
        q = (query or "").strip()
        if not q:
            return {"query": q, "results": [], "engine": self._engine_name}
        self._ensure_indexed()

        allowed_paths: set[str] | None = None
        if tag and tag.strip():
            want = _norm_tag(tag)
            allowed_paths = set()
            with self._connect() as conn:
                for r in conn.execute("SELECT rel_path, tags_json FROM rag_files").fetchall():
                    try:
                        tags = [_norm_tag(t) for t in json.loads(r["tags_json"] or "[]")]
                    except Exception:
                        tags = []
                    if want in tags:
                        allowed_paths.add(r["rel_path"])

        q_vec = self._embed_text(q)
        q_tokens = set(re.findall(r"[a-z0-9_]+", q.lower()))
        scored: list[tuple[float, dict[str, Any]]] = []
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT c.rel_path, c.chunk_index, c.kind, c.snippet, c.vec_json, f.tags_json "
                "FROM rag_chunks c LEFT JOIN rag_files f ON c.rel_path = f.rel_path"
            ).fetchall()
        for r in rows:
            if allowed_paths is not None and r["rel_path"] not in allowed_paths:
                continue
            vec = json.loads(r["vec_json"])
            sim = _cosine(q_vec, vec)
            snip_low = (r["rel_path"] + " " + r["snippet"]).lower()
            lex_hits = sum(1 for t in q_tokens if len(t) >= 2 and t in snip_low)
            score = sim + 0.08 * min(lex_hits, 4)
            if score > 0.05:
                scored.append(
                    (
                        score,
                        {
                            "path": r["rel_path"],
                            "chunk_index": r["chunk_index"],
                            "kind": r["kind"],
                            "score": round(score, 4),
                            "snippet": r["snippet"],
                            "tags": json.loads(r["tags_json"] or "[]"),
                        },
                    )
                )
        scored.sort(key=lambda x: x[0], reverse=True)
        best_per_file: list[dict[str, Any]] = []
        seen_paths: set[str] = set()
        for _, item in scored:
            if item["path"] in seen_paths:
                continue
            seen_paths.add(item["path"])
            best_per_file.append(item)
            if len(best_per_file) >= limit:
                break
        return {"query": q, "results": best_per_file, "engine": self._engine_name}


notes_rag = NotesRagIndex()
