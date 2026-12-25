"""CLI for validating and rendering ```figure JSON blocks across Markdown notes.

Usage:
  python -m backend.figures.cli validate data/notes
  python -m backend.figures.cli render data/notes
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from pathlib import Path

from backend.figures.models import FigureSpec
from backend.figures.render_static import render_figure_svg

FENCE_RE = re.compile(r"```figure\s*\n(.*?)```", re.DOTALL)


def extract_blocks(md_path: Path) -> list[tuple[int, str]]:
    text = md_path.read_text(encoding="utf-8", errors="replace")
    return [(i + 1, m.group(1).strip()) for i, m in enumerate(FENCE_RE.finditer(text))]


def audit_spec(spec: FigureSpec) -> list[str]:
    """Quality checks inspired by Anatomy's audit: catch unlabeled parts, long subtitles, missing labels."""
    warnings: list[str] = []
    for p in spec.points:
        if not p.label.strip():
            warnings.append(f"point '{p.id}' has no label")
    for v in spec.vectors:
        if not v.label.strip():
            warnings.append(f"vector '{v.id}' has no label")
    for part in spec.parts:
        if not part.label.strip():
            warnings.append(f"part '{part.id}' has no label")
    if spec.type == "scene3d":
        uses_labels = "labels" in spec.base or any("labels" in (s.show or []) for s in spec.steps)
        if not uses_labels:
            warnings.append("scene3d never enables the 'labels' layer")
    for i, st in enumerate(spec.steps, 1):
        if len(st.say) > 160:
            warnings.append(f"step {i}: 'say' is {len(st.say)} chars (aim for <= 140 for snappy narration)")
    return warnings


def main(argv: list[str] | None = None) -> int:
    args = list(argv if argv is not None else sys.argv[1:])
    if len(args) < 2 or args[0] not in ("validate", "render", "audit"):
        print("Usage: python -m backend.figures.cli <validate|audit|render> <file_or_dir>")
        return 2
    cmd, target = args[0], Path(args[1])
    files = [target] if target.is_file() else sorted(target.rglob("*.md"))
    total = 0
    errors = 0
    warn_count = 0
    for f in files:
        for idx, raw in extract_blocks(f):
            total += 1
            try:
                spec = FigureSpec.model_validate(json.loads(raw))
                if cmd == "audit":
                    for w in audit_spec(spec):
                        warn_count += 1
                        print(f"WARN  {f} (figure #{idx}): {w}")
                if cmd == "render":
                    svg = render_figure_svg(spec, dark=False)
                    h = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:10]
                    out_path = f.with_name(f"{f.stem}.fig{idx}.{h}.svg")
                    out_path.write_text(svg, encoding="utf-8")
                    print(f"RENDERED {out_path}")
            except Exception as exc:
                errors += 1
                print(f"ERROR {f} (figure #{idx}): {exc}", file=sys.stderr)
    extra = f", {warn_count} warning(s)" if cmd == "audit" else ""
    print(f"Checked {total} figure block(s) across {len(files)} file(s): {errors} error(s){extra}.")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
