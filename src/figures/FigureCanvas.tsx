import { useId, type ReactElement } from "react";
import { evalPoint2D, type FigureSpec } from "./schema";

/**
 * Pure SVG renderer for all figure types. It draws whatever FrameState says,
 * so the static poster and every animation frame share one code path.
 */

export const FIG_W = 560;
export const FIG_H = 360;
const PAD = 40;
const VEC_COLORS = ["#38bdf8", "#f59e0b", "#34d399", "#f472b6", "#a78bfa", "#fb7185"];

export type FrameState = {
  show: string[];
  highlight: string | null;
  w0: number;
  morph: number;
  tangentX: number;
  areaTo: number;
  pathUpto: number;
  reveal: number;
  explode: number;
  camYaw: number;
  camPitch: number;
};

export type NumericKey =
  | "line.w0"
  | "morph"
  | "tangent_x"
  | "area_to"
  | "path_upto"
  | "reveal"
  | "explode"
  | "camera.yaw"
  | "camera.pitch";

/** Poster state: `base` layers visible, numbers at rest. Steps animate from here. */
export function initialState(spec: FigureSpec): FrameState {
  const c = spec.curve;
  const dom: [number, number] = c?.domain ?? [0, 1];
  const base = spec.base;
  const descentLen = spec.quad?.descent ? spec.quad.descent.n + 1 : 0;
  const revealInit =
    spec.type === "scene3d"
      ? base.includes("parts")
        ? spec.parts.length
        : 0
      : base.includes("vectors")
        ? spec.vectors.length
        : 0;
  return {
    show: [...base],
    highlight: null,
    w0: spec.line?.w0 ?? 0,
    morph: 0,
    tangentX: c?.tangent_at ?? (base.includes("tangent") ? (dom[0] + dom[1]) / 2 : dom[0]),
    areaTo: base.includes("area") ? dom[1] : (c?.area_from ?? dom[0]),
    pathUpto: base.includes("path") ? descentLen : 0,
    reveal: revealInit,
    explode: 0,
    camYaw: spec.camera.yaw,
    camPitch: spec.camera.pitch,
  };
}

export function getNumeric(s: FrameState, key: string): number {
  switch (key) {
    case "line.w0":
      return s.w0;
    case "morph":
      return s.morph;
    case "tangent_x":
      return s.tangentX;
    case "area_to":
      return s.areaTo;
    case "path_upto":
      return s.pathUpto;
    case "reveal":
      return s.reveal;
    case "explode":
      return s.explode;
    case "camera.yaw":
      return s.camYaw;
    case "camera.pitch":
      return s.camPitch;
    default:
      return 0;
  }
}

export function setNumeric(s: FrameState, key: string, v: number): FrameState {
  switch (key) {
    case "line.w0":
      return { ...s, w0: v };
    case "morph":
      return { ...s, morph: v };
    case "tangent_x":
      return { ...s, tangentX: v };
    case "area_to":
      return { ...s, areaTo: v };
    case "path_upto":
      return { ...s, pathUpto: v };
    case "reveal":
      return { ...s, reveal: v };
    case "explode":
      return { ...s, explode: v };
    case "camera.yaw":
      return { ...s, camYaw: v };
    case "camera.pitch":
      return { ...s, camPitch: v };
    default:
      return s;
  }
}

type View = { x: [number, number]; y: [number, number] };

function makeMapper(view: View) {
  const [x0, x1] = view.x;
  const [y0, y1] = view.y;
  const sx = (x: number) => PAD + ((x - x0) / (x1 - x0)) * (FIG_W - 2 * PAD);
  const sy = (y: number) => FIG_H - PAD - ((y - y0) / (y1 - y0)) * (FIG_H - 2 * PAD);
  return { sx, sy, x0, x1, y0, y1 };
}

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

function Frame2D({ view }: { view: View }) {
  const m = makeMapper(view);
  const fracs = [0, 0.25, 0.5, 0.75, 1];
  return (
    <g>
      {fracs.map((f) => {
        const gx = PAD + f * (FIG_W - 2 * PAD);
        const gy = PAD + f * (FIG_H - 2 * PAD);
        const xv = m.x0 + f * (m.x1 - m.x0);
        const yv = m.y1 - f * (m.y1 - m.y0);
        return (
          <g key={f}>
            <line x1={gx} y1={PAD} x2={gx} y2={FIG_H - PAD} stroke="currentColor" strokeOpacity={0.1} />
            <line x1={PAD} y1={gy} x2={FIG_W - PAD} y2={gy} stroke="currentColor" strokeOpacity={0.1} />
            <text x={gx} y={FIG_H - 14} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity={0.55}>
              {fmt(xv)}
            </text>
            <text x={PAD - 8} y={gy + 3} textAnchor="end" fontSize="10" fill="currentColor" fillOpacity={0.55}>
              {fmt(yv)}
            </text>
          </g>
        );
      })}
      {m.x0 <= 0 && m.x1 >= 0 && (
        <line x1={m.sx(0)} y1={PAD} x2={m.sx(0)} y2={FIG_H - PAD} stroke="currentColor" strokeOpacity={0.35} />
      )}
      {m.y0 <= 0 && m.y1 >= 0 && (
        <line x1={PAD} y1={m.sy(0)} x2={FIG_W - PAD} y2={m.sy(0)} stroke="currentColor" strokeOpacity={0.35} />
      )}
    </g>
  );
}

function Plane2D({ spec, state, clipId, arrowId }: { spec: FigureSpec; state: FrameState; clipId: string; arrowId: string }) {
  const m = makeMapper(spec.view);
  const line = spec.line!;
  const [w1, w2] = line.w;
  const w0 = state.w0;
  const show = new Set(state.show);
  const hi = state.highlight;

  // Decision line endpoints across the view
  let a: [number, number];
  let b: [number, number];
  if (Math.abs(w2) > 1e-9) {
    a = [m.x0, -(w1 * m.x0 + w0) / w2];
    b = [m.x1, -(w1 * m.x1 + w0) / w2];
  } else {
    const xv = -w0 / w1;
    a = [xv, m.y0];
    b = [xv, m.y1];
  }

  // Half-spaces: the positive side of w·x + w0 is shaded green, negative red
  let posPoly: [number, number][] = [];
  let negPoly: [number, number][] = [];
  if (Math.abs(w2) > 1e-9) {
    const topCorners: [number, number][] = [
      [m.x1, m.y1],
      [m.x0, m.y1],
    ];
    const botCorners: [number, number][] = [
      [m.x1, m.y0],
      [m.x0, m.y0],
    ];
    const pos = w2 > 0 ? topCorners : botCorners;
    const neg = w2 > 0 ? botCorners : topCorners;
    posPoly = [a, b, ...pos];
    negPoly = [a, b, ...neg];
  } else {
    const xv = -w0 / w1;
    const right: [number, number][] = [
      [m.x1, m.y1],
      [m.x1, m.y0],
    ];
    const left: [number, number][] = [
      [m.x0, m.y1],
      [m.x0, m.y0],
    ];
    const pos = w1 > 0 ? right : left;
    const neg = w1 > 0 ? left : right;
    posPoly = [[xv, m.y0], [xv, m.y1], ...pos];
    negPoly = [[xv, m.y0], [xv, m.y1], ...neg];
  }
  const toSvg = (pts: [number, number][]) => pts.map(([x, y]) => `${m.sx(x)},${m.sy(y)}`).join(" ");

  // Normal vector anchored at the foot of the view centre
  const cx = (m.x0 + m.x1) / 2;
  const cy = (m.y0 + m.y1) / 2;
  const centreFoot = evalPoint2D([w1, w2], w0, [cx, cy]).foot;
  const nlen = Math.hypot(w1, w2);
  const scale = Math.min(m.x1 - m.x0, m.y1 - m.y0) * 0.18;
  const nTo: [number, number] = [centreFoot[0] + (w1 / nlen) * scale, centreFoot[1] + (w2 / nlen) * scale];

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={PAD} y={PAD} width={FIG_W - 2 * PAD} height={FIG_H - 2 * PAD} />
        </clipPath>
        <marker id={arrowId} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
          <path d="M0,0 L0,6 L7,3 z" fill="#f59e0b" />
        </marker>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {show.has("halfspaces") && (
          <>
            <polygon points={toSvg(posPoly)} fill="#10b981" fillOpacity={0.12} />
            <polygon points={toSvg(negPoly)} fill="#f43f5e" fillOpacity={0.12} />
          </>
        )}
        {show.has("line") && (
          <line x1={m.sx(a[0])} y1={m.sy(a[1])} x2={m.sx(b[0])} y2={m.sy(b[1])} stroke="#38bdf8" strokeWidth={2.4} />
        )}
        {show.has("normal") && (
          <line
            x1={m.sx(centreFoot[0])}
            y1={m.sy(centreFoot[1])}
            x2={m.sx(nTo[0])}
            y2={m.sy(nTo[1])}
            stroke="#f59e0b"
            strokeWidth={2.2}
            markerEnd={`url(#${arrowId})`}
          />
        )}
        {show.has("points") &&
          spec.points.map((p) => {
            const px = p.at[0];
            const py = p.at[1];
            const isHi = hi === p.id;
            const geo = evalPoint2D([w1, w2], w0, [px, py]);
            return (
              <g key={p.id}>
                {show.has("foot") && (
                  <>
                    <line
                      x1={m.sx(px)}
                      y1={m.sy(py)}
                      x2={m.sx(geo.foot[0])}
                      y2={m.sy(geo.foot[1])}
                      stroke="#f59e0b"
                      strokeDasharray="4 3"
                      strokeWidth={1.6}
                    />
                    <circle cx={m.sx(geo.foot[0])} cy={m.sy(geo.foot[1])} r={4} fill="#f59e0b" />
                  </>
                )}
                {isHi && <circle cx={m.sx(px)} cy={m.sy(py)} r={13} fill="#34d399" fillOpacity={0.25} />}
                <circle cx={m.sx(px)} cy={m.sy(py)} r={isHi ? 7 : 5.5} fill="#34d399" stroke="#0f172a" strokeWidth={1.5} />
                <text x={m.sx(px) + 10} y={m.sy(py) - 8} fontSize="11" fontWeight="700" fill="currentColor">
                  {p.label || p.id}
                </text>
              </g>
            );
          })}
      </g>
    </g>
  );
}

function evalCurve(c: NonNullable<FigureSpec["curve"]>, x: number): number {
  if (c.poly) {
    let acc = 0;
    for (let k = c.poly.length - 1; k >= 0; k--) acc = acc * x + c.poly[k];
    return acc;
  }
  switch (c.fn) {
    case "sin":
      return Math.sin(x);
    case "cos":
      return Math.cos(x);
    case "exp":
      return Math.exp(x);
    case "abs":
      return Math.abs(x);
    default:
      return 0;
  }
}

function Plot1D({ spec, state, clipId }: { spec: FigureSpec; state: FrameState; clipId: string }) {
  const m = makeMapper(spec.view);
  const c = spec.curve!;
  const show = new Set(state.show);
  const [d0, d1] = c.domain;
  const N = 220;
  const xs = Array.from({ length: N + 1 }, (_, i) => d0 + ((d1 - d0) * i) / N);
  const ys = xs.map((x) => evalCurve(c, x));
  const curvePts = xs.map((x, i) => `${m.sx(x)},${m.sy(ys[i])}`).join(" ");

  const tx = state.tangentX;
  const ty = evalCurve(c, tx);
  const h = 1e-4;
  const slope = (evalCurve(c, tx + h) - evalCurve(c, tx - h)) / (2 * h);
  const span = (m.x1 - m.x0) * 0.5;
  const t0: [number, number] = [tx - span, ty - slope * span];
  const t1: [number, number] = [tx + span, ty + slope * span];

  const aFrom = c.area_from ?? d0;
  const aTo = Math.max(d0, Math.min(d1, state.areaTo));
  const areaXs = xs.filter((x) => Math.min(aFrom, aTo) <= x && x <= Math.max(aFrom, aTo));
  const areaPoly = [
    ...areaXs.map((x) => `${m.sx(x)},${m.sy(evalCurve(c, x))}`),
    `${m.sx(areaXs[areaXs.length - 1] ?? aTo)},${m.sy(0)}`,
    `${m.sx(areaXs[0] ?? aFrom)},${m.sy(0)}`,
  ].join(" ");

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={PAD} y={PAD} width={FIG_W - 2 * PAD} height={FIG_H - 2 * PAD} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {show.has("area") && areaXs.length > 1 && <polygon points={areaPoly} fill="#34d399" fillOpacity={0.25} />}
        {show.has("curve") && <polyline points={curvePts} fill="none" stroke="#38bdf8" strokeWidth={2.4} />}
        {show.has("tangent") && (
          <>
            <line x1={m.sx(t0[0])} y1={m.sy(t0[1])} x2={m.sx(t1[0])} y2={m.sy(t1[1])} stroke="#f59e0b" strokeWidth={2} />
            <circle cx={m.sx(tx)} cy={m.sy(ty)} r={5} fill="#f59e0b" />
          </>
        )}
        {show.has("points") &&
          spec.points.map((p) => (
            <g key={p.id}>
              {state.highlight === p.id && <circle cx={m.sx(p.at[0])} cy={m.sy(p.at[1])} r={12} fill="#34d399" fillOpacity={0.25} />}
              <circle cx={m.sx(p.at[0])} cy={m.sy(p.at[1])} r={5} fill="#34d399" />
              <text x={m.sx(p.at[0]) + 9} y={m.sy(p.at[1]) - 8} fontSize="11" fontWeight="700" fill="currentColor">
                {p.label || p.id}
              </text>
            </g>
          ))}
      </g>
    </g>
  );
}

function applyM(M: number[][], x: number, y: number): [number, number] {
  return [M[0][0] * x + M[0][1] * y, M[1][0] * x + M[1][1] * y];
}

function Transform2D({ spec, state, clipId }: { spec: FigureSpec; state: FrameState; clipId: string }) {
  const m = makeMapper(spec.view);
  const A = spec.matrix!;
  const t = state.morph;
  const Mt = [
    [1 + t * (A[0][0] - 1), t * A[0][1]],
    [t * A[1][0], 1 + t * (A[1][1] - 1)],
  ];
  const show = new Set(state.show);
  const K = Math.ceil(Math.max(Math.abs(m.x0), Math.abs(m.x1), Math.abs(m.y0), Math.abs(m.y1))) + 1;
  const L = K * 3;
  const seg = (p: [number, number], q: [number, number]) => {
    const a = applyM(Mt, p[0], p[1]);
    const b = applyM(Mt, q[0], q[1]);
    return { x1: m.sx(a[0]), y1: m.sy(a[1]), x2: m.sx(b[0]), y2: m.sy(b[1]) };
  };
  const gridLines: ReactElement[] = [];
  if (show.has("grid")) {
    for (let k = -K; k <= K; k++) {
      const v = seg([k, -L], [k, L]);
      const h = seg([-L, k], [L, k]);
      const emph = k === 0 ? 0.55 : 0.22;
      gridLines.push(<line key={`v${k}`} {...v} stroke="#94a3b8" strokeOpacity={emph} strokeWidth={k === 0 ? 1.6 : 1} />);
      gridLines.push(<line key={`h${k}`} {...h} stroke="#94a3b8" strokeOpacity={emph} strokeWidth={k === 0 ? 1.6 : 1} />);
    }
  }
  const sq: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([x, y]) => applyM(Mt, x, y)) as [number, number][];
  const col0 = applyM(Mt, 1, 0);
  const col1 = applyM(Mt, 0, 1);

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={PAD} y={PAD} width={FIG_W - 2 * PAD} height={FIG_H - 2 * PAD} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {gridLines}
        {show.has("shape") && (
          <polygon
            points={sq.map(([x, y]) => `${m.sx(x)},${m.sy(y)}`).join(" ")}
            fill="#34d399"
            fillOpacity={0.22}
            stroke="#34d399"
            strokeWidth={1.5}
          />
        )}
        {show.has("basis") && (
          <>
            <line x1={m.sx(0)} y1={m.sy(0)} x2={m.sx(col0[0])} y2={m.sy(col0[1])} stroke="#f59e0b" strokeWidth={2.6} />
            <line x1={m.sx(0)} y1={m.sy(0)} x2={m.sx(col1[0])} y2={m.sy(col1[1])} stroke="#f472b6" strokeWidth={2.6} />
            <text x={m.sx(col0[0]) + 6} y={m.sy(col0[1]) - 6} fontSize="12" fontWeight="700" fill="#f59e0b">
              e₁
            </text>
            <text x={m.sx(col1[0]) + 6} y={m.sy(col1[1]) - 6} fontSize="12" fontWeight="700" fill="#f472b6">
              e₂
            </text>
          </>
        )}
      </g>
    </g>
  );
}

function heatColor(t: number): string {
  // indigo -> sky -> amber, a readable sequential scale on both themes
  const lerp = (a: number, b: number, u: number) => Math.round(a + (b - a) * u);
  const stops: [number, number, number][] = [
    [30, 27, 75],
    [14, 165, 233],
    [253, 230, 138],
  ];
  const seg = t < 0.5 ? 0 : 1;
  const u = seg === 0 ? t / 0.5 : (t - 0.5) / 0.5;
  const [r0, g0, b0] = stops[seg];
  const [r1, g1, b1] = stops[seg + 1];
  return `rgb(${lerp(r0, r1, u)},${lerp(g0, g1, u)},${lerp(b0, b1, u)})`;
}

function Contour2D({ spec, state, clipId }: { spec: FigureSpec; state: FrameState; clipId: string }) {
  const m = makeMapper(spec.view);
  const Q = spec.quad!;
  const show = new Set(state.show);
  const f = (x: number, y: number) =>
    Q.A[0][0] * x * x + (Q.A[0][1] + Q.A[1][0]) * x * y + Q.A[1][1] * y * y + Q.g[0] * x + Q.g[1] * y + Q.c;

  const N = 36;
  const cells: ReactElement[] = [];
  if (show.has("contours")) {
    const vals: number[] = [];
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = m.x0 + ((i + 0.5) / N) * (m.x1 - m.x0);
        const y = m.y0 + ((j + 0.5) / N) * (m.y1 - m.y0);
        vals.push(f(x, y));
      }
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;
    const cw = (FIG_W - 2 * PAD) / N;
    const ch = (FIG_H - 2 * PAD) / N;
    let k = 0;
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const t = (vals[k++] - lo) / span;
        cells.push(
          <rect
            key={`${i}-${j}`}
            x={PAD + i * cw}
            y={PAD + (N - 1 - j) * ch}
            width={cw + 0.5}
            height={ch + 0.5}
            fill={heatColor(t)}
            fillOpacity={0.9}
          />,
        );
      }
  }

  // Gradient descent: x <- x - lr * ((A + Aᵀ)x + g)
  const path: [number, number][] = [];
  if (Q.descent) {
    let [x, y] = Q.descent.start;
    path.push([x, y]);
    for (let s = 0; s < Q.descent.n; s++) {
      const gx = (Q.A[0][0] + Q.A[0][0]) * x + (Q.A[0][1] + Q.A[1][0]) * y + Q.g[0];
      const gy = (Q.A[1][0] + Q.A[0][1]) * x + (Q.A[1][1] + Q.A[1][1]) * y + Q.g[1];
      x = x - Q.descent.lr * gx;
      y = y - Q.descent.lr * gy;
      path.push([x, y]);
    }
  }
  const upto = Math.max(0, Math.min(path.length, Math.floor(state.pathUpto)));
  const shown = path.slice(0, upto);

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={PAD} y={PAD} width={FIG_W - 2 * PAD} height={FIG_H - 2 * PAD} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {cells}
        {show.has("path") && shown.length > 1 && (
          <polyline
            points={shown.map(([x, y]) => `${m.sx(x)},${m.sy(y)}`).join(" ")}
            fill="none"
            stroke="#f8fafc"
            strokeWidth={2}
            strokeLinejoin="round"
          />
        )}
        {show.has("path") &&
          shown.map(([x, y], i) => (
            <circle key={i} cx={m.sx(x)} cy={m.sy(y)} r={i === 0 ? 5 : 3.5} fill={i === shown.length - 1 ? "#f59e0b" : "#f8fafc"} />
          ))}
        {show.has("points") &&
          spec.points.map((p) => (
            <g key={p.id}>
              <circle cx={m.sx(p.at[0])} cy={m.sy(p.at[1])} r={5} fill="#34d399" stroke="#0f172a" strokeWidth={1.5} />
              <text x={m.sx(p.at[0]) + 9} y={m.sy(p.at[1]) - 8} fontSize="11" fontWeight="700" fill="#f8fafc">
                {p.label || p.id}
              </text>
            </g>
          ))}
      </g>
    </g>
  );
}

/** Orthographic projection with yaw (about z) and pitch (tilt toward the viewer). */
function makeProjector(spec: FigureSpec, yawDeg: number, pitchDeg: number) {
  const yaw = (yawDeg * Math.PI) / 180;
  const pitch = (pitchDeg * Math.PI) / 180;
  const R = Math.max(Math.abs(spec.view.x[0]), Math.abs(spec.view.x[1]), Math.abs(spec.view.y[0]), Math.abs(spec.view.y[1]), 1);
  const scale = (Math.min(FIG_W, FIG_H) / 2 - PAD) / R;
  return (p: [number, number, number]): [number, number] => {
    const x1 = p[0] * Math.cos(yaw) - p[1] * Math.sin(yaw);
    const y1 = p[0] * Math.sin(yaw) + p[1] * Math.cos(yaw);
    const z1 = p[2];
    return [FIG_W / 2 + scale * x1, FIG_H / 2 - scale * (z1 * Math.cos(pitch) + y1 * Math.sin(pitch))];
  };
}

function Vectors3D({ spec, state }: { spec: FigureSpec; state: FrameState }) {
  const proj = makeProjector(spec, state.camYaw, state.camPitch);
  const show = new Set(state.show);
  const R = Math.max(Math.abs(spec.view.x[0]), Math.abs(spec.view.x[1]), 1);
  const origin = proj([0, 0, 0]);
  const axisEnd = (p: [number, number, number]) => proj(p);
  const hi = state.highlight;

  const vecs = spec.vectors;
  const drawn = vecs.map((v, i) => {
    const frac = Math.max(0, Math.min(1, state.reveal - i));
    const from = v.from;
    const to: [number, number, number] = [
      from[0] + frac * v.v[0],
      from[1] + frac * v.v[1],
      from[2] + frac * v.v[2],
    ];
    const a = proj(from as [number, number, number]);
    const b = proj(to);
    const floorA = proj([from[0], from[1], 0]);
    const floorB = proj([to[0], to[1], 0]);
    const color = VEC_COLORS[i % VEC_COLORS.length];
    return { v, a, b, floorA, floorB, to, frac, color, isHi: hi === v.id };
  });

  // Optional 3D plane patch: n·x + d = 0
  let planeCorners: [number, number][] | null = null;
  if (show.has("plane") && spec.plane3d) {
    const [nx, ny, nz] = spec.plane3d.normal;
    const nlen = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / nlen, uy = ny / nlen, uz = nz / nlen;
    const p0: [number, number, number] = [
      (-spec.plane3d.d / nlen) * ux,
      (-spec.plane3d.d / nlen) * uy,
      (-spec.plane3d.d / nlen) * uz,
    ];
    // Orthonormal basis (b1, b2) spanning the plane
    const ref: [number, number, number] = Math.abs(uz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const b1Raw: [number, number, number] = [
      uy * ref[2] - uz * ref[1],
      uz * ref[0] - ux * ref[2],
      ux * ref[1] - uy * ref[0],
    ];
    const b1Len = Math.hypot(b1Raw[0], b1Raw[1], b1Raw[2]) || 1;
    const b1: [number, number, number] = [b1Raw[0] / b1Len, b1Raw[1] / b1Len, b1Raw[2] / b1Len];
    const b2: [number, number, number] = [
      uy * b1[2] - uz * b1[1],
      uz * b1[0] - ux * b1[2],
      ux * b1[1] - uy * b1[0],
    ];
    const s = R * 0.85;
    planeCorners = (
      [
        [-s, -s],
        [s, -s],
        [s, s],
        [-s, s],
      ] as [number, number][]
    ).map(([u, w]) =>
      proj([p0[0] + u * b1[0] + w * b2[0], p0[1] + u * b1[1] + w * b2[1], p0[2] + u * b1[2] + w * b2[2]]),
    );
  }

  let cross: { a: [number, number]; b: [number, number]; mag: number } | null = null;
  if (show.has("cross") && vecs.length >= 2) {
    const u = vecs[0].v;
    const w = vecs[1].v;
    const c: [number, number, number] = [
      u[1] * w[2] - u[2] * w[1],
      u[2] * w[0] - u[0] * w[2],
      u[0] * w[1] - u[1] * w[0],
    ];
    const mag = Math.hypot(c[0], c[1], c[2]);
    const len = mag > 1e-9 ? R / 2 / mag : 0;
    cross = { a: origin, b: proj([c[0] * len, c[1] * len, c[2] * len]), mag };
  }

  return (
    <g>
      {planeCorners && (
        <polygon
          points={planeCorners.map(([x, y]) => `${x},${y}`).join(" ")}
          fill="#38bdf8"
          fillOpacity={0.14}
          stroke="#38bdf8"
          strokeOpacity={0.45}
          strokeWidth={1.2}
        />
      )}
      {show.has("axes") && (
        <g>
          {[
            { p: [R, 0, 0] as [number, number, number], label: "x" },
            { p: [0, R, 0] as [number, number, number], label: "y" },
            { p: [0, 0, R] as [number, number, number], label: "z" },
          ].map(({ p, label }) => {
            const e = axisEnd(p);
            return (
              <g key={label}>
                <line x1={origin[0]} y1={origin[1]} x2={e[0]} y2={e[1]} stroke="currentColor" strokeOpacity={0.35} strokeWidth={1.2} />
                <text x={e[0] + 4} y={e[1] - 4} fontSize="11" fill="currentColor" fillOpacity={0.7}>
                  {label}
                </text>
              </g>
            );
          })}
        </g>
      )}
      {show.has("proj") &&
        drawn.map(({ v, b, floorA, floorB, frac, color }) =>
          frac > 0 ? (
            <g key={`proj-${v.id}`}>
              <line x1={floorA[0]} y1={floorA[1]} x2={floorB[0]} y2={floorB[1]} stroke={color} strokeOpacity={0.45} strokeWidth={1.6} />
              <line x1={b[0]} y1={b[1]} x2={floorB[0]} y2={floorB[1]} stroke={color} strokeOpacity={0.55} strokeWidth={1.2} strokeDasharray="3 3" />
            </g>
          ) : null,
        )}
      {show.has("vectors") &&
        drawn.map(({ v, a, b, frac, color, isHi }) =>
          frac > 0 ? (
            <g key={v.id}>
              <line
                x1={a[0]}
                y1={a[1]}
                x2={b[0]}
                y2={b[1]}
                stroke={color}
                strokeWidth={isHi ? 4.5 : 2.6}
                strokeLinecap="round"
              />
              {frac >= 1 && (
                <>
                  <circle cx={b[0]} cy={b[1]} r={isHi ? 5 : 3.5} fill={color} />
                  {v.label && (
                    <text x={b[0] + 7} y={b[1] - 6} fontSize="12" fontWeight="700" fill={color}>
                      {v.label}
                    </text>
                  )}
                </>
              )}
            </g>
          ) : null,
        )}
      {cross && (
        <g>
          <line x1={cross.a[0]} y1={cross.a[1]} x2={cross.b[0]} y2={cross.b[1]} stroke="#f8fafc" strokeWidth={2} strokeDasharray="5 4" />
          <text x={cross.b[0] + 6} y={cross.b[1] + 12} fontSize="11" fill="#f8fafc">
            u × v
          </text>
        </g>
      )}
      {show.has("points") &&
        spec.points.map((p) => {
          const q = proj([p.at[0], p.at[1], p.at[2] ?? 0]);
          return (
            <g key={p.id}>
              <circle cx={q[0]} cy={q[1]} r={5} fill="#34d399" />
              <text x={q[0] + 8} y={q[1] - 6} fontSize="11" fontWeight="700" fill="currentColor">
                {p.label || p.id}
              </text>
            </g>
          );
        })}
    </g>
  );
}

function shadeHex(hex: string, factor: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex || "#38bdf8";
  const n = parseInt(m[1], 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((n >> 16) & 255) * factor);
  const g = clamp(((n >> 8) & 255) * factor);
  const b = clamp((n & 255) * factor);
  return `rgb(${r}, ${g}, ${b})`;
}

function Scene3D({
  spec,
  state,
  onSelectPart,
}: {
  spec: FigureSpec;
  state: FrameState;
  onSelectPart?: (id: string) => void;
}) {
  const show = new Set(state.show);
  const yaw = (state.camYaw * Math.PI) / 180;
  const pitch = (state.camPitch * Math.PI) / 180;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const span = Math.max(spec.view.x[1] - spec.view.x[0], spec.view.y[1] - spec.view.y[0], 4);
  const scale = Math.min(FIG_W, FIG_H) / (span * 1.15);
  const cx0 = FIG_W / 2;
  const cy0 = FIG_H / 2 + 10;

  const project = (p: [number, number, number]): { x: number; y: number; depth: number } => {
    const rx = p[0] * cy - p[1] * sy;
    const ry = p[0] * sy + p[1] * cy;
    const rz = p[2];
    const sx = cx0 + rx * scale;
    const syScreen = cy0 - (rz * cp - ry * sp) * scale;
    const depth = ry * cp + rz * sp; // higher = further from camera
    return { x: sx, y: syScreen, depth };
  };

  const explode = state.explode;
  const expPt = (p: [number, number, number]): [number, number, number] => [
    p[0] * (1 + explode * 0.65),
    p[1] * (1 + explode * 0.65),
    p[2] * (1 + explode * 0.65),
  ];

  const revealedCount = Math.max(0, Math.min(spec.parts.length, Math.ceil(state.reveal || spec.parts.length)));
  const activeParts = spec.parts.slice(0, show.has("parts") ? revealedCount : 0);
  const hasHi = !!state.highlight;

  // Depth-sort back-to-front (painter's algorithm)
  const sorted = activeParts
    .map((part, idx) => {
      const baseColor = part.color || VEC_COLORS[idx % VEC_COLORS.length];
      const center: [number, number, number] =
        part.kind === "arrow" && part.from && part.to
          ? [(part.from[0] + part.to[0]) / 2, (part.from[1] + part.to[1]) / 2, (part.from[2] + part.to[2]) / 2]
          : part.at;
      const projCenter = project(expPt(center));
      return { part, baseColor, projCenter, depth: projCenter.depth };
    })
    .sort((a, b) => b.depth - a.depth);

  // Subtle floor grid at z = -1.2
  const gridLines: ReactElement[] = [];
  if (show.has("grid")) {
    const gSpan = Math.min(4, Math.ceil(span / 2));
    for (let i = -gSpan; i <= gSpan; i++) {
      const a1 = project([i, -gSpan, -1.2]), b1 = project([i, gSpan, -1.2]);
      const a2 = project([-gSpan, i, -1.2]), b2 = project([gSpan, i, -1.2]);
      gridLines.push(
        <line key={`gx${i}`} x1={a1.x} y1={a1.y} x2={b1.x} y2={b1.y} stroke="currentColor" strokeOpacity={0.1} />,
        <line key={`gy${i}`} x1={a2.x} y1={a2.y} x2={b2.x} y2={b2.y} stroke="currentColor" strokeOpacity={0.1} />,
      );
    }
  }

  return (
    <g>
      {gridLines}
      {sorted.map(({ part, baseColor, projCenter }) => {
        if (part.kind === "arrow" && !show.has("arrows")) return null;
        const isHi = state.highlight === part.id;
        const opacity = hasHi && !isHi ? 0.35 : 0.95;
        const c = expPt(part.at);
        const stroke = isHi ? "#ffffff" : shadeHex(baseColor, 0.55);
        const sw = isHi ? 2 : 1;

        if (part.kind === "box") {
          const [hx, hy, hz] = [part.size[0] / 2, part.size[1] / 2, part.size[2] / 2];
          const corners: [number, number, number][] = [
            [c[0] - hx, c[1] - hy, c[2] - hz],
            [c[0] + hx, c[1] - hy, c[2] - hz],
            [c[0] + hx, c[1] + hy, c[2] - hz],
            [c[0] - hx, c[1] + hy, c[2] - hz],
            [c[0] - hx, c[1] - hy, c[2] + hz],
            [c[0] + hx, c[1] - hy, c[2] + hz],
            [c[0] + hx, c[1] + hy, c[2] + hz],
            [c[0] - hx, c[1] + hy, c[2] + hz],
          ];
          const P = corners.map(project);
          const faces: { idx: number[]; shade: number }[] = [
            { idx: [4, 5, 6, 7], shade: 1.22 }, // top
            { idx: [0, 1, 2, 3], shade: 0.65 }, // bottom
            { idx: [0, 1, 5, 4], shade: 0.95 }, // front-y
            { idx: [2, 3, 7, 6], shade: 0.78 }, // back-y
            { idx: [1, 2, 6, 5], shade: 0.85 }, // +x
            { idx: [3, 0, 4, 7], shade: 1.05 }, // -x
          ];
          const orderedFaces = faces
            .map((f) => ({
              ...f,
              d: f.idx.reduce((s, k) => s + P[k].depth, 0) / 4,
            }))
            .sort((a, b) => b.d - a.d)
            .slice(3); // draw frontmost 3 faces
          return (
            <g key={part.id} opacity={opacity}>
              {orderedFaces.map((f, fi) => (
                <polygon
                  key={fi}
                  points={f.idx.map((k) => `${P[k].x},${P[k].y}`).join(" ")}
                  fill={shadeHex(baseColor, f.shade)}
                  stroke={stroke}
                  strokeWidth={sw}
                  strokeLinejoin="round"
                />
              ))}
            </g>
          );
        }

        if (part.kind === "sphere") {
          const rPx = part.r * scale;
          return (
            <g key={part.id} opacity={opacity}>
              <circle cx={projCenter.x} cy={projCenter.y} r={rPx} fill={baseColor} stroke={stroke} strokeWidth={sw} />
              <circle cx={projCenter.x - rPx * 0.28} cy={projCenter.y - rPx * 0.28} r={rPx * 0.35} fill="#ffffff" fillOpacity={0.28} />
            </g>
          );
        }

        if (part.kind === "cylinder") {
          const topC = project([c[0], c[1], c[2] + part.h / 2]);
          const botC = project([c[0], c[1], c[2] - part.h / 2]);
          const rx = part.r * scale;
          const ry = Math.max(3, rx * Math.abs(Math.sin(pitch)) * 0.85);
          return (
            <g key={part.id} opacity={opacity}>
              <ellipse cx={botC.x} cy={botC.y} rx={rx} ry={ry} fill={shadeHex(baseColor, 0.72)} stroke={stroke} strokeWidth={sw} />
              <rect
                x={Math.min(topC.x, botC.x) - rx}
                y={Math.min(topC.y, botC.y)}
                width={rx * 2}
                height={Math.abs(botC.y - topC.y)}
                fill={shadeHex(baseColor, 0.9)}
              />
              <line x1={topC.x - rx} y1={topC.y} x2={botC.x - rx} y2={botC.y} stroke={stroke} strokeWidth={sw} />
              <line x1={topC.x + rx} y1={topC.y} x2={botC.x + rx} y2={botC.y} stroke={stroke} strokeWidth={sw} />
              <ellipse cx={topC.x} cy={topC.y} rx={rx} ry={ry} fill={shadeHex(baseColor, 1.22)} stroke={stroke} strokeWidth={sw} />
            </g>
          );
        }

        if (part.kind === "ring") {
          const pts: string[] = [];
          for (let i = 0; i <= 32; i++) {
            const ang = (i / 32) * Math.PI * 2;
            const q = project([c[0] + Math.cos(ang) * part.r, c[1] + Math.sin(ang) * part.r, c[2]]);
            pts.push(`${q.x},${q.y}`);
          }
          return (
            <polyline
              key={part.id}
              points={pts.join(" ")}
              fill="none"
              stroke={isHi ? "#ffffff" : baseColor}
              strokeWidth={isHi ? 3.5 : 2.2}
              opacity={opacity}
            />
          );
        }

        if (part.kind === "arrow" && part.from && part.to) {
          const a = project(expPt(part.from));
          const b = project(expPt(part.to));
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const head = 8;
          const h1x = b.x - head * Math.cos(ang - 0.45);
          const h1y = b.y - head * Math.sin(ang - 0.45);
          const h2x = b.x - head * Math.cos(ang + 0.45);
          const h2y = b.y - head * Math.sin(ang + 0.45);
          return (
            <g key={part.id} opacity={opacity}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={isHi ? "#ffffff" : baseColor} strokeWidth={isHi ? 3.5 : 2.4} strokeLinecap="round" />
              <polygon points={`${b.x},${b.y} ${h1x},${h1y} ${h2x},${h2y}`} fill={isHi ? "#ffffff" : baseColor} />
            </g>
          );
        }
        return null;
      })}

      {/* Labels drawn last on top so they are never occluded */}
      {show.has("labels") &&
        sorted.map(({ part, baseColor, projCenter }) => {
          if (!part.label) return null;
          if (part.kind === "arrow" && !show.has("arrows")) return null;
          const isHi = state.highlight === part.id;
          const opacity = hasHi && !isHi ? 0.35 : 1;
          const w = Math.max(28, part.label.length * 6.5 + 10);
          return (
            <g
              key={`lbl-${part.id}`}
              opacity={opacity}
              onClick={() => onSelectPart?.(part.id)}
              className={onSelectPart ? "cursor-pointer" : undefined}
            >
              <rect
                x={projCenter.x - w / 2}
                y={projCenter.y - 24}
                width={w}
                height={16}
                rx={4}
                fill="#0b1526"
                fillOpacity={0.82}
                stroke={isHi ? "#ffffff" : baseColor}
                strokeWidth={isHi ? 1.4 : 0.8}
              />
              <text
                x={projCenter.x}
                y={projCenter.y - 12.5}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill={isHi ? "#ffffff" : baseColor}
              >
                {part.label}
              </text>
            </g>
          );
        })}
    </g>
  );
}

export function FigureCanvas({
  spec,
  state,
  onSelectPart,
}: {
  spec: FigureSpec;
  state: FrameState;
  onSelectPart?: (id: string) => void;
}) {
  const uid = useId().replace(/:/g, "");
  const clipId = `fig-clip-${uid}`;
  const arrowId = `fig-arrow-${uid}`;
  const is3d = spec.type === "vectors3d" || spec.type === "scene3d";
  return (
    <svg
      viewBox={`0 0 ${FIG_W} ${FIG_H}`}
      className="w-full select-none rounded-xl border border-border bg-background/80"
      role="img"
      aria-label={spec.caption}
    >
      {spec.type === "plane2d" && <Plane2D spec={spec} state={state} clipId={clipId} arrowId={arrowId} />}
      {spec.type === "plot1d" && <Plot1D spec={spec} state={state} clipId={clipId} />}
      {spec.type === "transform2d" && <Transform2D spec={spec} state={state} clipId={clipId} />}
      {spec.type === "contour2d" && <Contour2D spec={spec} state={state} clipId={clipId} />}
      {spec.type === "vectors3d" && <Vectors3D spec={spec} state={state} />}
      {spec.type === "scene3d" && <Scene3D spec={spec} state={state} onSelectPart={onSelectPart} />}
      {!is3d && <Frame2D view={spec.view} />}
    </svg>
  );
}
