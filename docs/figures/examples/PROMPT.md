# Notes prompt: `figure` blocks (educational shorts)

Paste this into the notes-writing prompt when you want a diagram that plays like a short.

---

When a concept is easier to see than to read, add ONE ```` ```figure ```` block. It must be valid JSON (no comments, no trailing commas). The figure is static until the reader presses Play. Then its `steps` play in order: layers appear, numbers animate, one element is highlighted, and the `say` line is narrated.

Rules:
- `"v": 1`. `type` is one of `plane2d`, `plot1d`, `transform2d`, `contour2d`, `vectors3d`.
- `caption` is 3 to 400 characters and is shown under the figure.
- `base` lists the layers visible before Play. Keep it small (often just the axes or the points).
- Each step has `say` (1 to 220 characters, one spoken idea, plain English), and may have:
  - `show`: the full list of layers visible from this step on. Omit it to keep the previous layers.
  - `set`: numbers to animate (see the table below).
  - `highlight`: the id of one point or vector to emphasise.
  - `hold`: seconds to pause after the narration (0 to 5, default 0.6).
- At most 8 steps. Do not use a `t` field: timing comes from the narration.
- Use only the layers and `set` keys allowed for the type. Ids must be unique.

| type | data block | layers (`base` / `show`) | `set` keys |
|---|---|---|---|
| `plane2d` | `line: {w:[a,b], w0}` | `line`, `normal`, `foot`, `halfspaces`, `points` | `line.w0` |
| `plot1d` | `curve: {poly:[c0,c1,..] }` or `{fn:"sin"/"cos"/"exp"/"abs"}`, `domain`, `tangent_at`, `area_from` | `curve`, `tangent`, `area`, `points` | `tangent_x`, `area_to` |
| `transform2d` | `matrix: [[a,b],[c,d]]` | `grid`, `basis`, `shape` | `morph` (0 = identity, 1 = full matrix) |
| `contour2d` | `quad: {A, g, c, descent:{start, lr, n}}` | `contours`, `path`, `points` | `path_upto` (number of path points shown) |
| `vectors3d` | `vectors: [{id, from, v, label}]`, optional `plane3d: {normal, d}`, `camera: {yaw, pitch}` | `axes`, `vectors`, `cross`, `proj`, `plane`, `points` | `reveal`, `camera.yaw`, `camera.pitch` |

Layers in `base` and `show` must match the type. `path` needs `quad.descent`. `cross` needs two vectors.

Good step writing: one idea per `say`, describe what the reader sees ("the green side", "the slope is two"), and end on a takeaway.

Full examples live in `docs/figures/examples/`: `plane2d.json`, `plot1d.json`, `transform2d.json`, `contour2d.json`, `vectors3d.json`.

Example (a line that separates two points):

```figure
{
  "v": 1,
  "type": "plane2d",
  "caption": "A decision line splits the plane. Moving the bias shifts the boundary.",
  "view": { "x": [-6, 6], "y": [-6, 6] },
  "base": ["points"],
  "line": { "w": [1, 1], "w0": -3 },
  "points": [
    { "id": "A", "at": [1, 1], "label": "A" },
    { "id": "B", "at": [4, 3], "label": "B" }
  ],
  "steps": [
    { "say": "Here is a line. Points on one side score positive, points on the other side score negative.", "show": ["line", "halfspaces", "points", "normal"], "hold": 0.8 },
    { "say": "Point B is on the green side, so its score is positive. Dropping a perpendicular gives the nearest point on the line.", "show": ["line", "halfspaces", "points", "normal", "foot"], "highlight": "B", "hold": 1.0 },
    { "say": "Now raise the bias to minus one and a half. The line slides, and A crosses onto the green side.", "set": { "line.w0": -1.5 }, "highlight": "A", "hold": 1.2 }
  ]
}
```

Check a block before saving: `python -m backend.figures.cli validate <file_or_dir>`.
