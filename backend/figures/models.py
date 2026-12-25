"""Pydantic models for ```figure JSON blocks (v1).

Design (Dec 23 2026): figures are static until the reader presses Play. Then the
`steps` play like a short: each step shows layers, tweens numbers, highlights an
element, and speaks its `say` line (timing comes from the narration audio).
Interactive dragging / sliders are parked.
"""

from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

FigureType = Literal["plane2d", "plot1d", "transform2d", "contour2d", "vectors3d", "scene3d"]

# Layer tokens that can be shown (in `base` or in a step's `show`), per figure type.
SHOW_TOKENS: dict[str, set[str]] = {
    "plane2d": {"line", "normal", "foot", "halfspaces", "points"},
    "plot1d": {"curve", "tangent", "area", "points"},
    "transform2d": {"grid", "basis", "shape"},
    "contour2d": {"contours", "path", "points"},
    "vectors3d": {"axes", "vectors", "cross", "proj", "plane", "points"},
    "scene3d": {"grid", "parts", "labels", "arrows"},
}

# Numeric tween targets a step may `set`, per figure type.
SET_KEYS: dict[str, set[str]] = {
    "plane2d": {"line.w0"},
    "plot1d": {"tangent_x", "area_to"},
    "transform2d": {"morph"},  # 0 = identity, 1 = full matrix
    "contour2d": {"path_upto"},  # number of descent points revealed
    "vectors3d": {"reveal", "camera.yaw", "camera.pitch"},  # sequential vector reveal + camera orbit
    "scene3d": {"reveal", "explode", "camera.yaw", "camera.pitch"},  # universal 3D scenes (bio, physics, CS, social)
}

_STRICT = ConfigDict(extra="forbid", populate_by_name=True)


class View(BaseModel):
    model_config = _STRICT
    x: tuple[float, float] = (-10.0, 10.0)
    y: tuple[float, float] = (-10.0, 10.0)

    @model_validator(mode="after")
    def _increasing(self) -> "View":
        if self.x[0] >= self.x[1] or self.y[0] >= self.y[1]:
            raise ValueError("view ranges must be increasing")
        return self


class Line2D(BaseModel):
    model_config = _STRICT
    w: tuple[float, float]
    w0: float

    @field_validator("w")
    @classmethod
    def _non_zero(cls, v: tuple[float, float]) -> tuple[float, float]:
        if math.hypot(v[0], v[1]) < 1e-9:
            raise ValueError("line.w must be a non-zero 2D vector")
        return v


class Curve1D(BaseModel):
    model_config = _STRICT
    poly: list[float] | None = None  # ascending coefficients c0, c1, c2, ...
    fn: Literal["sin", "cos", "exp", "abs"] | None = None
    domain: tuple[float, float] = (-5.0, 5.0)
    tangent_at: float | None = None
    area_from: float | None = None

    @model_validator(mode="after")
    def _one_source(self) -> "Curve1D":
        if (self.poly is None) == (self.fn is None):
            raise ValueError("curve needs exactly one of poly or fn")
        if self.poly is not None and not (1 <= len(self.poly) <= 6):
            raise ValueError("curve.poly needs 1 to 6 coefficients")
        if self.domain[0] >= self.domain[1]:
            raise ValueError("curve.domain must be increasing")
        return self


class Descent(BaseModel):
    model_config = _STRICT
    start: tuple[float, float]
    lr: float = Field(gt=0, le=1)
    n: int = Field(ge=1, le=40)


class Quadratic(BaseModel):
    """Loss f(x) = xᵀAx + g·x + c, drawn as a heat map with an optional descent path."""

    model_config = _STRICT
    A: list[list[float]]
    g: tuple[float, float] = (0.0, 0.0)
    c: float = 0.0
    descent: Descent | None = None

    @field_validator("A")
    @classmethod
    def _two_by_two(cls, v: list[list[float]]) -> list[list[float]]:
        if len(v) != 2 or any(len(row) != 2 for row in v):
            raise ValueError("quad.A must be 2x2")
        return v


class Vec3(BaseModel):
    model_config = _STRICT
    id: str = Field(min_length=1, max_length=32)
    from_: tuple[float, float, float] = Field(default=(0.0, 0.0, 0.0), alias="from")
    v: tuple[float, float, float]
    label: str = Field(default="", max_length=32)


class Camera(BaseModel):
    model_config = _STRICT
    yaw: float = 35.0
    pitch: float = 25.0


class Plane3D(BaseModel):
    """Translucent 3D plane n·x + d = 0 rendered as a projected SVG patch."""

    model_config = _STRICT
    normal: tuple[float, float, float]
    d: float = 0.0

    @field_validator("normal")
    @classmethod
    def _non_zero(cls, v: tuple[float, float, float]) -> tuple[float, float, float]:
        if math.hypot(v[0], v[1], v[2]) < 1e-9:
            raise ValueError("plane3d.normal must be non-zero")
        return v


class ScenePart(BaseModel):
    """Shaded 3D primitive for universal `scene3d` educational shorts (biology, physics, CS, social, etc.)."""

    model_config = _STRICT
    id: str = Field(min_length=1, max_length=32)
    kind: Literal["box", "sphere", "cylinder", "arrow", "ring"]
    at: tuple[float, float, float] = (0.0, 0.0, 0.0)
    size: tuple[float, float, float] = (1.0, 1.0, 1.0)
    r: float = Field(default=0.6, gt=0, le=10)
    h: float = Field(default=1.2, gt=0, le=10)
    from_: tuple[float, float, float] | None = Field(default=None, alias="from")
    to: tuple[float, float, float] | None = None
    color: str = Field(default="", max_length=24)
    label: str = Field(default="", max_length=40)


class Point(BaseModel):
    model_config = _STRICT
    id: str = Field(min_length=1, max_length=32)
    at: list[float] = Field(min_length=2, max_length=3)
    label: str = Field(default="", max_length=32)


class Step(BaseModel):
    model_config = _STRICT
    say: str = Field(min_length=1, max_length=220)
    show: list[str] | None = None  # None keeps the previous layers
    set: dict[str, float] = Field(default_factory=dict)
    highlight: str | None = None
    hold: float = Field(default=0.6, ge=0, le=5)


class FigureSpec(BaseModel):
    model_config = _STRICT
    v: Literal[1]
    type: FigureType
    caption: str = Field(min_length=3, max_length=400)
    view: View = Field(default_factory=View)
    base: list[str] = Field(default_factory=list)  # layers visible before Play
    line: Line2D | None = None
    curve: Curve1D | None = None
    matrix: list[list[float]] | None = None  # 2x2 for transform2d
    quad: Quadratic | None = None
    vectors: list[Vec3] = Field(default_factory=list)
    plane3d: Plane3D | None = None
    parts: list[ScenePart] = Field(default_factory=list)
    camera: Camera = Field(default_factory=Camera)
    points: list[Point] = Field(default_factory=list)
    steps: list[Step] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def _check_consistency(self) -> "FigureSpec":
        t = self.type
        required = {
            "plane2d": self.line is not None,
            "plot1d": self.curve is not None,
            "transform2d": self.matrix is not None,
            "contour2d": self.quad is not None,
            "vectors3d": len(self.vectors) > 0,
            "scene3d": len(self.parts) > 0,
        }
        if not required[t]:
            raise ValueError(f"type {t} needs its matching data block")
        if self.matrix is not None and (len(self.matrix) != 2 or any(len(r) != 2 for r in self.matrix)):
            raise ValueError("matrix must be 2x2")

        allowed = SHOW_TOKENS[t]
        ids = {p.id for p in self.points} | {v.id for v in self.vectors} | {s.id for s in self.parts}
        if len(ids) != len(self.points) + len(self.vectors) + len(self.parts):
            raise ValueError("point, vector, and part ids must be unique")

        for tok in self.base:
            if tok not in allowed:
                raise ValueError(f"'{tok}' is not a layer for {t}")

        for i, step in enumerate(self.steps, 1):
            for tok in step.show or []:
                if tok not in allowed:
                    raise ValueError(f"step {i}: '{tok}' is not a layer for {t}")
            for key in step.set:
                if key not in SET_KEYS[t]:
                    raise ValueError(f"step {i}: cannot set '{key}' on {t}")
            if step.highlight and step.highlight not in ids:
                raise ValueError(f"step {i}: highlight '{step.highlight}' is not a point, vector, or part id")

        if t == "vectors3d":
            if "cross" in self.base and len(self.vectors) < 2:
                raise ValueError("cross needs at least two vectors")
            uses_plane = "plane" in self.base or any("plane" in (s.show or []) for s in self.steps)
            if uses_plane and self.plane3d is None:
                raise ValueError("the plane layer needs plane3d")
        elif t != "scene3d":
            for p in self.points:
                if len(p.at) != 2:
                    raise ValueError(f"point '{p.id}' must be 2D for {t}")
        uses_path = "path" in self.base or any("path" in (s.show or []) for s in self.steps)
        if t == "contour2d" and uses_path and (self.quad is None or self.quad.descent is None):
            raise ValueError("the path layer needs quad.descent")
        return self


def eval_point_2d(w: tuple[float, float], w0: float, pt: tuple[float, float]) -> dict:
    """Exact geometry contract matching src/figures/schema.ts (evalPoint2D) and numpy."""
    norm = math.hypot(w[0], w[1])
    score = w[0] * pt[0] + w[1] * pt[1] + w0
    signed_dist = score / norm
    foot = (
        pt[0] - (score / (norm * norm)) * w[0],
        pt[1] - (score / (norm * norm)) * w[1],
    )
    cls = "+1" if score > 1e-9 else ("-1" if score < -1e-9 else "0 (on line)")
    return {
        "score": round(score, 4),
        "distance": round(signed_dist, 4),
        "foot": (round(foot[0], 4), round(foot[1], 4)),
        "class": cls,
    }
