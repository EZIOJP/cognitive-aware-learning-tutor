"""Bible verse detection, normalization, local Bible lookup, and Markdown highlighting for Sermon Mode."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

STUDY_ROOT = Path(__file__).resolve().parents[2]
BIBLE_DIRS = [
    STUDY_ROOT.parent / "calt-focus" / "data" / "bible",
    STUDY_ROOT / "data" / "bible",
]

BOOKS: list[tuple[str, list[str]]] = [
    ("Genesis", ["gen", "ge", "gn"]),
    ("Exodus", ["exod", "exo", "ex"]),
    ("Leviticus", ["lev", "le", "lv"]),
    ("Numbers", ["num", "nu", "nm", "nb"]),
    ("Deuteronomy", ["deut", "deu", "dt"]),
    ("Joshua", ["josh", "jos", "jsh"]),
    ("Judges", ["judg", "jdg", "jg"]),
    ("Ruth", ["rth", "ru"]),
    ("1 Samuel", ["1 sam", "1sam", "1 sa", "1sa", "first samuel"]),
    ("2 Samuel", ["2 sam", "2sam", "2 sa", "2sa", "second samuel"]),
    ("1 Kings", ["1 kgs", "1kgs", "1 ki", "1ki", "first kings"]),
    ("2 Kings", ["2 kgs", "2kgs", "2 ki", "2ki", "second kings"]),
    ("1 Chronicles", ["1 chron", "1 chr", "1chr", "first chronicles"]),
    ("2 Chronicles", ["2 chron", "2 chr", "2chr", "second chronicles"]),
    ("Ezra", ["ezr"]),
    ("Nehemiah", ["neh", "ne"]),
    ("Esther", ["esth", "est", "es"]),
    ("Job", ["jb"]),
    ("Psalms", ["psalm", "psa", "ps", "pss"]),
    ("Proverbs", ["prov", "pro", "prv", "pr"]),
    ("Ecclesiastes", ["eccl", "ecc", "ec"]),
    ("Song of Solomon", ["song", "sos", "cant"]),
    ("Isaiah", ["isa", "is"]),
    ("Jeremiah", ["jer", "je", "jr"]),
    ("Lamentations", ["lam", "la"]),
    ("Ezekiel", ["ezek", "eze", "ezk"]),
    ("Daniel", ["dan", "da", "dn"]),
    ("Hosea", ["hos", "ho"]),
    ("Joel", ["joe", "jl"]),
    ("Amos", ["am"]),
    ("Obadiah", ["obad", "ob"]),
    ("Jonah", ["jon", "jnh"]),
    ("Micah", ["mic", "mc"]),
    ("Nahum", ["nah", "na"]),
    ("Habakkuk", ["hab", "hb"]),
    ("Zephaniah", ["zeph", "zep", "zp"]),
    ("Haggai", ["hag", "hg"]),
    ("Zechariah", ["zech", "zec", "zc"]),
    ("Malachi", ["mal", "ml"]),
    ("Matthew", ["matt", "mat", "mt"]),
    ("Mark", ["mrk", "mk", "mr"]),
    ("Luke", ["luk", "lk"]),
    ("John", ["jhn", "jn"]),
    ("Acts", ["act", "ac"]),
    ("Romans", ["rom", "ro", "rm"]),
    ("1 Corinthians", ["1 cor", "1cor", "1 co", "first corinthians"]),
    ("2 Corinthians", ["2 cor", "2cor", "2 co", "second corinthians"]),
    ("Galatians", ["gal", "ga"]),
    ("Ephesians", ["eph", "ep"]),
    ("Philippians", ["phil", "php", "pp"]),
    ("Colossians", ["col", "co"]),
    ("1 Thessalonians", ["1 thess", "1thess", "1 th", "first thessalonians"]),
    ("2 Thessalonians", ["2 thess", "2thess", "2 th", "second thessalonians"]),
    ("1 Timothy", ["1 tim", "1tim", "1 ti", "first timothy"]),
    ("2 Timothy", ["2 tim", "2tim", "2 ti", "second timothy"]),
    ("Titus", ["tit", "ti"]),
    ("Philemon", ["phlm", "phm"]),
    ("Hebrews", ["heb", "he"]),
    ("James", ["jas", "jm"]),
    ("1 Peter", ["1 pet", "1pet", "1 pe", "first peter"]),
    ("2 Peter", ["2 pet", "2pet", "2 pe", "second peter"]),
    ("1 John", ["1 jn", "1jn", "1 jhn", "first john"]),
    ("2 John", ["2 jn", "2jn", "2 jhn", "second john"]),
    ("3 John", ["3 jn", "3jn", "3 jhn", "third john"]),
    ("Jude", ["jud"]),
    ("Revelation", ["rev", "re", "revelations"]),
]

_ALIAS_TO_BOOK: dict[str, str] = {}
_BOOK_PATTERNS: list[str] = []
for canonical, aliases in BOOKS:
    for name in [canonical, *aliases]:
        _ALIAS_TO_BOOK[name.lower()] = canonical
        _BOOK_PATTERNS.append(re.escape(name))

_BOOK_PATTERNS.sort(key=len, reverse=True)
_BOOK_ALT = "|".join(_BOOK_PATTERNS)

# Matches "John 3:16", "Psalm 23:1-4", "1 Cor. 13:4–7", and spoken "John chapter 3 verse 16"
VERSE_RE = re.compile(
    rf"\b(?P<book>{_BOOK_ALT})\.?\s+"
    rf"(?:(?:chapter\s+)?(?P<ch>\d{{1,3}})\s*(?::|verse\s+|verses\s+|v\.?\s*)(?P<v1>\d{{1,3}})"
    rf"(?:\s*(?:[-–—]|to|through)\s*(?P<v2>\d{{1,3}}))?)",
    re.IGNORECASE,
)


STRUCTURED_BIBLE_FILES = [
    STUDY_ROOT / "data" / "bible" / "structured" / "web.json",
]
_STRUCTURED_CACHE: dict[str, dict[str, list[list[dict[str, Any]]]]] = {}


def _load_structured_bible(path: Path) -> dict[str, list[list[dict[str, Any]]]]:
    """Index a structured Bible file as {book_name_lower: chapters}. Cached per path."""
    key = str(path)
    if key in _STRUCTURED_CACHE:
        return _STRUCTURED_CACHE[key]
    index: dict[str, list[list[dict[str, Any]]]] = {}
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        for book in data.get("books", []) if isinstance(data, dict) else []:
            name = str(book.get("name") or "").strip().lower()
            chapters = book.get("chapters")
            if name and isinstance(chapters, list):
                index[name] = chapters
    except Exception:
        index = {}
    _STRUCTURED_CACHE[key] = index
    return index


def _lookup_structured_verse(book: str, chapter: int, v1: int, v2: int | None = None) -> str:
    """Look up verse text from data/bible/structured/*.json ({books:[{name, chapters:[[{number,text}]]}]})."""
    for path in STRUCTURED_BIBLE_FILES:
        if not path.is_file():
            continue
        chapters = _load_structured_bible(path).get(book.lower())
        if not chapters or not (1 <= chapter <= len(chapters)):
            continue
        verses = chapters[chapter - 1]
        end = v2 or v1
        picked = [
            f"{v.get('number')} {str(v.get('text', '')).strip()}"
            for v in verses
            if isinstance(v, dict) and v1 <= int(v.get("number", 0)) <= end and v.get("text")
        ]
        if picked:
            return " ".join(picked)
    return ""


def _lookup_local_verse(book: str, chapter: int, v1: int, v2: int | None = None) -> str:
    """Best-effort lookup from local Bible data: per-book JSON first, then structured WEB file."""
    slug = book.lower().replace(" ", "_")
    candidates = [
        f"{slug}.json",
        f"{book.lower().replace(' ', '')}.json",
        f"{book}.json",
    ]
    for bdir in BIBLE_DIRS:
        if not bdir.exists():
            continue
        for fname in candidates:
            p = bdir / fname
            if not p.is_file():
                continue
            try:
                data = json.loads(p.read_text(encoding="utf-8", errors="replace"))
                chapters = data.get("chapters") if isinstance(data, dict) else None
                if isinstance(chapters, list) and 1 <= chapter <= len(chapters):
                    ch_data = chapters[chapter - 1]
                    verses = ch_data.get("verses") if isinstance(ch_data, dict) else ch_data
                    if isinstance(verses, list):
                        end = min(len(verses), v2 or v1)
                        picked = []
                        for vn in range(max(1, v1), end + 1):
                            item = verses[vn - 1]
                            txt = item.get("text", "") if isinstance(item, dict) else str(item)
                            if txt:
                                picked.append(f"{vn} {txt.strip()}")
                        if picked:
                            return " ".join(picked)
            except Exception:
                continue
    return _lookup_structured_verse(book, chapter, v1, v2)


def extract_verses(text: str) -> list[dict[str, Any]]:
    """Extract and deduplicate Bible verse references from a transcript or note."""
    found: list[dict[str, Any]] = []
    seen: set[str] = set()
    for m in VERSE_RE.finditer(text or ""):
        raw_book = m.group("book").strip().lower()
        book = _ALIAS_TO_BOOK.get(raw_book, m.group("book").strip())
        ch = int(m.group("ch"))
        v1 = int(m.group("v1"))
        v2 = int(m.group("v2")) if m.group("v2") else None
        ref = f"{book} {ch}:{v1}" + (f"-{v2}" if v2 and v2 > v1 else "")
        if ref in seen:
            continue
        seen.add(ref)
        start = max(0, m.start() - 60)
        end = min(len(text), m.end() + 80)
        context = re.sub(r"\s+", " ", text[start:end]).strip()
        verse_text = _lookup_local_verse(book, ch, v1, v2)
        found.append(
            {
                "ref": ref,
                "book": book,
                "chapter": ch,
                "verse_start": v1,
                "verse_end": v2 or v1,
                "verse_text": verse_text,
                "context": context,
            }
        )
    return found


def highlight_verses_in_markdown(markdown: str, verses: list[dict[str, Any]] | None = None) -> str:
    """Prepend a Key Scripture Index table and highlight inline verse references."""
    vs = verses if verses is not None else extract_verses(markdown)
    if not vs:
        return markdown

    # Highlight inline references outside fenced code blocks
    parts = markdown.split("```")
    for i in range(0, len(parts), 2):
        parts[i] = VERSE_RE.sub(lambda m: f"**{m.group(0).strip()}**", parts[i])
    highlighted = "```".join(parts)

    if "## Key Scripture Index" in highlighted:
        return highlighted

    rows = [
        "## Key Scripture Index",
        "",
        "| Reference | Scripture / Context |",
        "| --- | --- |",
    ]
    for v in vs:
        snippet = (v["verse_text"] or v["context"]).replace("|", "\\|").strip()
        rows.append(f"| **{v['ref']}** | {snippet[:220]} |")
    index_block = "\n".join(rows) + "\n\n---\n\n"
    return index_block + highlighted
