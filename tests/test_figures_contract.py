"""Contract tests for ```figure blocks (backend/figures/models.py)."""

from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from backend.figures.models import FigureSpec, eval_point_2d
from backend.figures.render_static import render_figure_svg

EXAMPLES = Path(__file__).resolve().parents[1] / "docs" / "figures" / "examples"
EXAMPLE_FILES = sorted(EXAMPLES.glob("*.json"))


def _load(name: str) -> dict:
    return json.loads((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("path", EXAMPLE_FILES, ids=lambda p: p.stem)
def test_examples_validate(path: Path) -> None:
    spec = FigureSpec.model_validate(json.loads(path.read_text(encoding="utf-8")))
    assert spec.steps, "every example should have steps"
    assert all(0 <= s.hold <= 5 for s in spec.steps)


def test_all_five_types_have_an_example() -> None:
    types = {FigureSpec.model_validate(json.loads(p.read_text(encoding="utf-8"))).type for p in EXAMPLE_FILES}
    assert types == {"plane2d", "plot1d", "transform2d", "contour2d", "vectors3d"}


def test_rejects_wrong_layer_for_type() -> None:
    data = _load("plane2d")
    data["base"] = ["curve"]  # curve is a plot1d layer
    with pytest.raises(ValidationError, match="not a layer"):
        FigureSpec.model_validate(data)


def test_rejects_wrong_layer_in_step() -> None:
    data = _load("transform2d")
    data["steps"][0]["show"] = ["line"]
    with pytest.raises(ValidationError, match="not a layer"):
        FigureSpec.model_validate(data)


def test_rejects_unknown_set_key() -> None:
    data = _load("plot1d")
    data["steps"][1]["set"] = {"morph": 1}
    with pytest.raises(ValidationError, match="cannot set"):
        FigureSpec.model_validate(data)


def test_rejects_highlight_without_target() -> None:
    data = _load("vectors3d")
    data["steps"][0]["highlight"] = "nope"
    with pytest.raises(ValidationError, match="highlight"):
        FigureSpec.model_validate(data)


def test_rejects_path_without_descent() -> None:
    data = _load("contour2d")
    data["quad"].pop("descent")
    with pytest.raises(ValidationError, match="descent"):
        FigureSpec.model_validate(data)


def test_rejects_zero_normal_vector() -> None:
    data = _load("plane2d")
    data["line"]["w"] = [0, 0]
    with pytest.raises(ValidationError):
        FigureSpec.model_validate(data)


def test_rejects_extra_fields() -> None:
    data = copy.deepcopy(_load("plane2d"))
    data["plane"] = {"tilt": 1}  # old interactive schema field
    with pytest.raises(ValidationError):
        FigureSpec.model_validate(data)


def test_rejects_duplicate_ids_and_cross_with_one_vector() -> None:
    data = _load("vectors3d")
    data["vectors"][1]["id"] = "u"
    with pytest.raises(ValidationError, match="unique"):
        FigureSpec.model_validate(data)
    data = _load("vectors3d")
    data["vectors"] = data["vectors"][:1]
    data["steps"] = []
    data["base"] = ["axes", "cross"]
    with pytest.raises(ValidationError, match="cross"):
        FigureSpec.model_validate(data)


def test_rejects_plane_layer_without_plane3d() -> None:
    data = _load("vectors3d")
    data.pop("plane3d", None)
    with pytest.raises(ValidationError, match="plane3d"):
        FigureSpec.model_validate(data)


def test_rejects_more_than_eight_steps() -> None:
    data = _load("plane2d")
    data["steps"] = [{"say": "x is fine", "hold": 0.1} for _ in range(9)]
    with pytest.raises(ValidationError):
        FigureSpec.model_validate(data)


def test_point_geometry_matches_contract() -> None:
    # w = (3, 4), w0 = 0, p = (1, 0): score 3, |w| = 5, signed distance 0.6
    out = eval_point_2d((3.0, 4.0), 0.0, (1.0, 0.0))
    assert out["score"] == 3.0
    assert out["distance"] == 0.6
    assert out["foot"] == (0.64, -0.48)
    assert out["class"] == "+1"
    assert eval_point_2d((1.0, 0.0), -1.0, (1.0, 0.0))["class"] == "0 (on line)"


def test_plane2d_static_svg_renders() -> None:
    spec = FigureSpec.model_validate(_load("plane2d"))
    svg = render_figure_svg(spec, dark=True)
    assert "<svg" in svg


def test_other_types_report_static_export_not_implemented() -> None:
    spec = FigureSpec.model_validate(_load("plot1d"))
    with pytest.raises(NotImplementedError):
        render_figure_svg(spec)


def test_scene3d_valid_and_audit():
    from backend.figures.cli import audit_spec

    spec = FigureSpec.model_validate(
        {
            "v": 1,
            "type": "scene3d",
            "caption": "Simple 3D cell model with exploded view.",
            "base": ["grid", "parts", "labels"],
            "parts": [
                {"id": "nuc", "kind": "sphere", "at": [0, 0, 0], "r": 0.8, "color": "#a78bfa", "label": "Nucleus"},
                {"id": "atp", "kind": "arrow", "from": [1, 0, 0], "to": [0.2, 0, 0], "label": "ATP"},
            ],
            "steps": [
                {
                    "say": "Explode the cell to inspect the Nucleus and ATP flow.",
                    "show": ["grid", "parts", "labels", "arrows"],
                    "set": {"reveal": 2, "explode": 0.8, "camera.yaw": 90},
                    "highlight": "nuc",
                }
            ],
        }
    )
    assert audit_spec(spec) == []


def test_scene3d_requires_parts():
    with pytest.raises(ValidationError):
        FigureSpec.model_validate(
            {
                "v": 1,
                "type": "scene3d",
                "caption": "Missing parts should fail.",
                "base": ["grid"],
            }
        )

