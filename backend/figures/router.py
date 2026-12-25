"""FastAPI router for ```figure validation and static exports (/api/figures/*)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from backend.figures.models import FigureSpec, eval_point_2d
from backend.figures.render_static import render_figure_svg

router = APIRouter(prefix="/api/figures", tags=["figures"])


@router.post("/validate")
def api_validate_figure(spec: FigureSpec):
    out: dict = {"ok": True, "type": spec.type, "caption": spec.caption, "steps": len(spec.steps)}
    if spec.type == "plane2d" and spec.line is not None:
        out["points"] = {
            p.id: eval_point_2d(spec.line.w, spec.line.w0, (p.at[0], p.at[1])) for p in spec.points
        }
    return out


@router.post("/render.svg")
def api_render_figure_svg(spec: FigureSpec, dark: bool = Query(default=True)):
    try:
        svg = render_figure_svg(spec, dark=dark)
    except NotImplementedError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return Response(content=svg, media_type="image/svg+xml")
