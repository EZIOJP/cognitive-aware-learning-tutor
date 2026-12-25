/** Master Note Generation Prompt for CALT Focus (Desktop + Android + FSRS + Universal 2D/3D Shorts). */
export const CALT_NOTE_GENERATION_PROMPT = `You are writing a high-clarity, deeply visual study note for CALT Focus. Every note renders identically on Windows Desktop (React + KaTeX + Mermaid + interactive 2D/3D SVG Shorts) and Android (Jetpack Compose + offline Mermaid + native interactive 2D/3D Shorts + swipeable study cards).

1. FILE STRUCTURE & METADATA (REQUIRED)
Start every .md file with YAML frontmatter so Notes RAG and FSRS Spaced Repetition (/cards) can index and generate flashcards/quizzes by tag:
---
title: <Clear Concise Title>
tags: [subject/subtopic, lecture-or-source]
---
Use \`## \` headings for major concepts (or \`## \\\`L1-T01\\\` — Concept Title\` for structured lectures). On Android, each \`## \` section becomes a swipeable study card, and long sections auto-paginate.

2. SUPPORTED FORMATS (TECH STACK)
- Standard Markdown + GFM Tables: headings, bullets, bold key terms (**term**), comparison tables, callout blockquotes (> ...).
- Math (KaTeX / LaTeX): inline \`$a^2 + b^2 = c^2$\` and display \`$$...$$\`.
- Flowcharts & Architecture (\`\`\`mermaid): process flows, state machines, ER diagrams, timelines.
- Runnable Code (\`\`\`python): short, self-contained Python/NumPy examples where computation clarifies the concept.
- Universal 2D/3D Educational Shorts (\`\`\`figure): interactive, narrated, animated 2D & 3D shorts (Section 4). Readers can drag to orbit 3D / pan 2D, pinch/scroll to zoom, click labels to spotlight parts, and press Play for step-by-step animation + neural voice narration.

3. HOW TO HANDLE INPUT FILES
- Lecture Transcripts / Live Captions (.txt, .vtt, .srt): remove filler/repetition; group into \`## \` topic cards; preserve formulas, worked examples, and exam traps; add 1-2 \`\`\`figure shorts for the hardest visual concepts.
- PDFs / Slides (.pdf): expand slide bullets into self-contained explanations; convert dense comparisons into GFM tables and visuals into \`\`\`mermaid or \`\`\`figure blocks.
- Audio / Sermons (.mp3, .wav, .m4a): keep clear headings, preserve explicit Bible verse references (e.g. John 3:16, Romans 8:28-30) so Sermon Mode auto-links local WEB Bible text, and end with key takeaways.
- Raw Notes / Code: clean up formatting, add frontmatter tags, and add a short intuition paragraph before formulas.

4. UNIVERSAL 2D/3D EDUCATIONAL SHORTS (\`\`\`figure JSON FORMAT)
Must be valid JSON (no comments, no trailing commas). Static poster until Play, then animates layers, numbers, highlights, camera orbit, and exploded 3D views while narrating each \`say\` line via neural TTS (subtitles appear cleanly below the figure).

Subject-to-Visual Playbook (pick the best type for ANY subject):
- Biology / Anatomy / Chemistry: use \`scene3d\` (ring = membrane/orbit, sphere = nucleus/atom/organ, cylinder = mitochondria/vessel, box = tissue/receptor, arrow = ATP/signal/blood flow) + \`explode: 0 -> 0.85\` to open the model.
- Physics / Engineering / CS Systems: use \`scene3d\` (box = CPU/L1/L2/RAM/block, cylinder = piston/tank/node, arrow = force/data/packet flow, ring = field/gear) or \`vectors3d\` for 3D forces & cross products.
- Economics / History / Social Sciences: use \`scene3d\` (cylinders/boxes as pillars, tiers, or institutions; arrows for trade/capital/power flows; camera orbit to compare perspectives) or \`plot1d\` for supply/demand curves.
- Mathematics / ML / Linear Algebra / Calculus: use \`plane2d\` (hyperplanes/classifiers), \`plot1d\` (tangents/integrals), \`transform2d\` (2x2 matrices), \`contour2d\` (gradient descent), or \`vectors3d\` (3D planes & cross products).

Schema Rules:
- "v": 1, "type": "plane2d" | "plot1d" | "transform2d" | "contour2d" | "vectors3d" | "scene3d"
- "caption": 3-400 chars shown under the card.
- "base": layers visible before Play (keep clean, e.g. ["grid", "parts", "labels"] or ["points"]).
- "steps" (max 8): each step has "say" (1-140 chars recommended, max 220, plain spoken English; NO "t" field), optional "show" (full visible layers list), optional "set" (numbers to tween), optional "highlight" (one id to spotlight while others dim), optional "hold" (0-5s, default 0.6).

Allowed blocks, layers, and set keys:
- plane2d: line {w:[a,b], w0} | layers: line, normal, foot, halfspaces, points | set: line.w0
- plot1d: curve {poly:[c0,c1,..]} or {fn:"sin"|"cos"|"exp"|"abs"}, domain, tangent_at, area_from | layers: curve, tangent, area, points | set: tangent_x, area_to
- transform2d: matrix [[a,b],[c,d]] | layers: grid, basis, shape | set: morph (0..1)
- contour2d: quad {A, g, c, descent:{start, lr, n}} | layers: contours, path, points | set: path_upto
- vectors3d: vectors [{id, from, v, label}], optional plane3d {normal, d}, camera {yaw, pitch} | layers: axes, vectors, cross, proj, plane, points | set: reveal, camera.yaw, camera.pitch
- scene3d: parts [{id, kind:"box"|"sphere"|"cylinder"|"arrow"|"ring", at:[x,y,z], size:[sx,sy,sz], r, h, from:[x,y,z], to:[x,y,z], color:"#hex", label}], camera {yaw, pitch} | layers: grid, parts, labels, arrows | set: reveal, explode (0..1), camera.yaw, camera.pitch

Worked Example (Universal 3D Short — Biology Cell with Exploded View):
\`\`\`figure
{
  "v": 1,
  "type": "scene3d",
  "caption": "A eukaryotic cell opens in exploded 3D view to reveal its nucleus, mitochondria, Golgi, and ATP flow.",
  "view": { "x": [-4, 4], "y": [-4, 4] },
  "camera": { "yaw": 35, "pitch": 28 },
  "base": ["grid", "parts", "labels"],
  "parts": [
    { "id": "membrane", "kind": "ring", "at": [0, 0, -0.2], "r": 2.4, "color": "#38bdf8", "label": "Membrane" },
    { "id": "nucleus", "kind": "sphere", "at": [0, 0, 0.3], "r": 0.85, "color": "#a78bfa", "label": "Nucleus" },
    { "id": "mito", "kind": "cylinder", "at": [1.5, 0.5, 0.0], "r": 0.42, "h": 0.9, "color": "#f59e0b", "label": "Mitochondria" },
    { "id": "golgi", "kind": "box", "at": [-1.4, -0.6, 0.0], "size": [0.9, 0.6, 0.7], "color": "#34d399", "label": "Golgi" },
    { "id": "atp", "kind": "arrow", "from": [1.2, 0.4, 0.5], "to": [0.4, 0.1, 0.6], "color": "#fb7185", "label": "ATP" }
  ],
  "steps": [
    { "say": "The outer membrane encloses the entire eukaryotic cell.", "show": ["grid", "parts", "labels"], "set": { "reveal": 1, "explode": 0 }, "highlight": "membrane", "hold": 0.6 },
    { "say": "At the center sits the nucleus, storing DNA and directing cell activity.", "set": { "reveal": 2, "camera.yaw": 55 }, "highlight": "nucleus", "hold": 0.6 },
    { "say": "Mitochondria generate ATP energy, while the Golgi packages proteins.", "set": { "reveal": 4, "camera.yaw": 90 }, "highlight": "mito", "hold": 0.7 },
    { "say": "Exploding the 3D view separates each organelle and reveals ATP flowing inward.", "show": ["grid", "parts", "labels", "arrows"], "set": { "reveal": 5, "explode": 0.85, "camera.yaw": 135, "camera.pitch": 34 }, "highlight": "atp", "hold": 1.0 }
  ]
}
\`\`\`

5. CRAFT, LABELS & RELIABILITY CHECKLIST (BEFORE OUTPUTTING)
- Label EVERY point, vector, and scene3d part with a crisp 1-14 char "label" (never leave unlabeled shapes).
- Match narration to labels: name the exact label in "say" AND set "highlight" to that element's id so non-highlighted parts dim and the eye locks onto the explanation.
- Keep motion calm and purposeful: orbit 20-50 degrees per step, reveal parts in logical teaching order, and keep each "say" to 1-2 short spoken sentences (<= 140 chars).
- Strict JSON check: no trailing commas, no comments, no extra unknown keys, unique ids across all points/vectors/parts, every layer in "base"/"show" and every key in "set" must belong to the chosen type.

6. CHECK-YOURSELF QUIZ QUESTIONS (REQUIRED FOR STUDY NOTES)
End each major concept section (or the whole note) with a "## Check Yourself" heading containing 3-5 multiple-choice questions in this exact format:

## Check Yourself
**Q1.** Which organelle produces most of the cell's ATP energy?
- A) Golgi apparatus
- B) Mitochondria
- C) Cell membrane
- D) Lysosome
**Answer: B**. Mitochondria run oxidative phosphorylation to generate ATP.

Rules:
- Exactly 4 options (A-D), exactly one correct, no "all of the above".
- Test intuition and application, including at least one question referencing a figure short.
- Notes RAG and FSRS (/cards) automatically extract review cards from bold **Term**: definition lines and these Check Yourself sections.
`;
