"""Static SVG export for ```figure blocks (matplotlib). Currently plane2d only.

The React player draws posters itself, so this is for PDF export, CI snapshots
and plain viewers. Other figure types raise NotImplementedError for now.
"""

from __future__ import annotations

import io
import math

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from backend.figures.models import FigureSpec, eval_point_2d  # noqa: E402


def render_figure_svg(spec: FigureSpec, *, dark: bool = True) -> str:
    if spec.type != "plane2d" or spec.line is None:
        raise NotImplementedError(f"static export not implemented for {spec.type} yet")

    bg = "#0f172a" if dark else "#ffffff"
    fg = "#e2e8f0" if dark else "#0f172a"
    grid_c = "#334155" if dark else "#cbd5e1"
    line_c = "#38bdf8" if dark else "#0284c7"
    norm_c = "#f59e0b"
    pt_c = "#34d399" if dark else "#059669"

    fig, ax = plt.subplots(figsize=(5.6, 4.0), dpi=110)
    fig.patch.set_facecolor(bg)
    ax.set_facecolor(bg)
    xmin, xmax = spec.view.x
    ymin, ymax = spec.view.y
    ax.set_xlim(xmin, xmax)
    ax.set_ylim(ymin, ymax)
    ax.grid(True, color=grid_c, alpha=0.35, linewidth=0.7)
    ax.tick_params(colors=fg, labelsize=8)
    for spine in ax.spines.values():
        spine.set_color(grid_c)

    w1, w2 = spec.line.w
    w0 = spec.line.w0
    show = set(spec.base)
    xs = np.linspace(xmin, xmax, 200)
    if abs(w2) > 1e-9:
        ys = -(w1 * xs + w0) / w2
        if "halfspaces" in show:
            ax.fill_between(xs, ys, ymax if w2 > 0 else ymin, color="#10b981", alpha=0.09)
            ax.fill_between(xs, ymin if w2 > 0 else ymax, ys, color="#f43f5e", alpha=0.09)
        if "line" in show:
            ax.plot(xs, ys, color=line_c, linewidth=2.0)
    elif "line" in show:
        ax.axvline(-w0 / w1, color=line_c, linewidth=2.0)

    if "normal" in show:
        cx, cy = (xmin + xmax) / 2.0, (ymin + ymax) / 2.0
        fx, fy = eval_point_2d((w1, w2), w0, (cx, cy))["foot"]  # type: ignore[index]
        nlen = math.hypot(w1, w2)
        scale = min(xmax - xmin, ymax - ymin) * 0.18
        ax.annotate(
            "",
            xy=(fx + (w1 / nlen) * scale, fy + (w2 / nlen) * scale),
            xytext=(fx, fy),
            arrowprops=dict(arrowstyle="->", color=norm_c, lw=2.0),
        )

    for p in spec.points if "points" in show else []:
        px, py = p.at[0], p.at[1]
        ax.scatter([px], [py], color=pt_c, s=55, zorder=5)
        ax.text(px, py, f" {p.label or p.id}", color=fg, fontsize=9, fontweight="bold")
        if "foot" in show:
            fx, fy = eval_point_2d((w1, w2), w0, (px, py))["foot"]  # type: ignore[index]
            ax.plot([px, fx], [py, fy], linestyle="--", color=norm_c, linewidth=1.3)

    ax.set_title(spec.caption[:80], color=fg, fontsize=9, pad=8)
    buf = io.StringIO()
    fig.savefig(buf, format="svg", bbox_inches="tight", facecolor=bg)
    plt.close(fig)
    return buf.getvalue()
