import { z } from "zod";

/** Mirrors backend/figures/models.py (authoritative). Keep the token maps in sync. */

export const SHOW_TOKENS: Record<string, string[]> = {
  plane2d: ["line", "normal", "foot", "halfspaces", "points"],
  plot1d: ["curve", "tangent", "area", "points"],
  transform2d: ["grid", "basis", "shape"],
  contour2d: ["contours", "path", "points"],
  vectors3d: ["axes", "vectors", "cross", "proj", "plane", "points"],
  scene3d: ["grid", "parts", "labels", "arrows"],
};

export const SET_KEYS: Record<string, string[]> = {
  plane2d: ["line.w0"],
  plot1d: ["tangent_x", "area_to"],
  transform2d: ["morph"],
  contour2d: ["path_upto"],
  vectors3d: ["reveal", "camera.yaw", "camera.pitch"],
  scene3d: ["reveal", "explode", "camera.yaw", "camera.pitch"],
};

const Tuple2 = z.tuple([z.number(), z.number()]);
const Tuple3 = z.tuple([z.number(), z.number(), z.number()]);

const ViewSchema = z
  .object({ x: Tuple2.default([-10, 10]), y: Tuple2.default([-10, 10]) })
  .strict()
  .refine((v) => v.x[0] < v.x[1] && v.y[0] < v.y[1], "view ranges must be increasing");

const Line2DSchema = z
  .object({
    w: Tuple2.refine(([a, b]) => Math.hypot(a, b) > 1e-9, "line.w must be non-zero"),
    w0: z.number(),
  })
  .strict();

const CurveSchema = z
  .object({
    poly: z.array(z.number()).min(1).max(6).optional(),
    fn: z.enum(["sin", "cos", "exp", "abs"]).optional(),
    domain: Tuple2.default([-5, 5]),
    tangent_at: z.number().optional(),
    area_from: z.number().optional(),
  })
  .strict()
  .refine((c) => (c.poly === undefined) !== (c.fn === undefined), "curve needs exactly one of poly or fn")
  .refine((c) => c.domain[0] < c.domain[1], "curve.domain must be increasing");

const DescentSchema = z
  .object({
    start: Tuple2,
    lr: z.number().gt(0).lte(1),
    n: z.number().int().min(1).max(40),
  })
  .strict();

const QuadSchema = z
  .object({
    A: z
      .array(z.array(z.number()).length(2))
      .length(2),
    g: Tuple2.default([0, 0]),
    c: z.number().default(0),
    descent: DescentSchema.optional(),
  })
  .strict();

const Vec3Schema = z
  .object({
    id: z.string().min(1).max(32),
    from: Tuple3.default([0, 0, 0]),
    v: Tuple3,
    label: z.string().max(32).default(""),
  })
  .strict();

const Plane3DSchema = z
  .object({
    normal: Tuple3.refine(([a, b, c]) => Math.hypot(a, b, c) > 1e-9, "plane3d.normal must be non-zero"),
    d: z.number().default(0),
  })
  .strict();

const ScenePartSchema = z
  .object({
    id: z.string().min(1).max(32),
    kind: z.enum(["box", "sphere", "cylinder", "arrow", "ring"]),
    at: Tuple3.default([0, 0, 0]),
    size: Tuple3.default([1, 1, 1]),
    r: z.number().gt(0).lte(10).default(0.6),
    h: z.number().gt(0).lte(10).default(1.2),
    from: Tuple3.optional(),
    to: Tuple3.optional(),
    color: z.string().max(24).default(""),
    label: z.string().max(40).default(""),
  })
  .strict();

const PointSchema = z
  .object({
    id: z.string().min(1).max(32),
    at: z.array(z.number()).min(2).max(3),
    label: z.string().max(32).default(""),
  })
  .strict();

const StepSchema = z
  .object({
    say: z.string().min(1).max(220),
    show: z.array(z.string()).optional(),
    set: z.record(z.string(), z.number()).default({}),
    highlight: z.string().optional(),
    hold: z.number().min(0).max(5).default(0.6),
  })
  .strict();

export const FigureSpecSchema = z
  .object({
    v: z.literal(1),
    type: z.enum(["plane2d", "plot1d", "transform2d", "contour2d", "vectors3d", "scene3d"]),
    caption: z.string().min(3).max(400),
    view: ViewSchema.default({ x: [-10, 10], y: [-10, 10] }),
    base: z.array(z.string()).default([]),
    line: Line2DSchema.optional(),
    curve: CurveSchema.optional(),
    matrix: z.array(z.array(z.number()).length(2)).length(2).optional(),
    quad: QuadSchema.optional(),
    vectors: z.array(Vec3Schema).default([]),
    plane3d: Plane3DSchema.optional(),
    parts: z.array(ScenePartSchema).default([]),
    camera: z
      .object({ yaw: z.number().default(35), pitch: z.number().default(25) })
      .strict()
      .default({ yaw: 35, pitch: 25 }),
    points: z.array(PointSchema).default([]),
    steps: z.array(StepSchema).max(8).default([]),
  })
  .strict()
  .superRefine((spec, ctx) => {
    const t = spec.type;
    const need: Record<string, boolean> = {
      plane2d: !!spec.line,
      plot1d: !!spec.curve,
      transform2d: !!spec.matrix,
      contour2d: !!spec.quad,
      vectors3d: spec.vectors.length > 0,
      scene3d: spec.parts.length > 0,
    };
    if (!need[t]) ctx.addIssue({ code: "custom", message: `type ${t} needs its matching data block` });

    const allowed = new Set(SHOW_TOKENS[t]);
    const ids = [...spec.points.map((p) => p.id), ...spec.vectors.map((v) => v.id), ...spec.parts.map((s) => s.id)];
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "point, vector, and part ids must be unique" });

    for (const tok of spec.base) {
      if (!allowed.has(tok)) ctx.addIssue({ code: "custom", message: `'${tok}' is not a layer for ${t}` });
    }
    spec.steps.forEach((step, i) => {
      for (const tok of step.show ?? []) {
        if (!allowed.has(tok)) ctx.addIssue({ code: "custom", message: `step ${i + 1}: '${tok}' is not a layer for ${t}` });
      }
      for (const key of Object.keys(step.set)) {
        if (!SET_KEYS[t].includes(key)) ctx.addIssue({ code: "custom", message: `step ${i + 1}: cannot set '${key}' on ${t}` });
      }
      if (step.highlight && !ids.includes(step.highlight)) {
        ctx.addIssue({ code: "custom", message: `step ${i + 1}: highlight '${step.highlight}' is not a point, vector, or part id` });
      }
    });

    if (t !== "vectors3d" && t !== "scene3d") {
      spec.points.forEach((p) => {
        if (p.at.length !== 2) ctx.addIssue({ code: "custom", message: `point '${p.id}' must be 2D for ${t}` });
      });
    }
    if (t === "vectors3d" && spec.base.includes("cross") && spec.vectors.length < 2) {
      ctx.addIssue({ code: "custom", message: "cross needs at least two vectors" });
    }
    const usesPlane = spec.base.includes("plane") || spec.steps.some((s) => (s.show ?? []).includes("plane"));
    if (t === "vectors3d" && usesPlane && !spec.plane3d) {
      ctx.addIssue({ code: "custom", message: "the plane layer needs plane3d" });
    }
    const usesPath = spec.base.includes("path") || spec.steps.some((s) => (s.show ?? []).includes("path"));
    if (t === "contour2d" && usesPath && !spec.quad?.descent) {
      ctx.addIssue({ code: "custom", message: "the path layer needs quad.descent" });
    }
  });

export type FigureSpec = z.infer<typeof FigureSpecSchema>;

/** Exact 2D geometry contract matching backend/figures/models.py (eval_point_2d) and numpy. */
export function evalPoint2D(
  w: [number, number],
  w0: number,
  pt: [number, number],
): { score: number; distance: number; foot: [number, number]; cls: string } {
  const norm = Math.hypot(w[0], w[1]);
  const score = w[0] * pt[0] + w[1] * pt[1] + w0;
  const distance = score / norm;
  const foot: [number, number] = [
    pt[0] - (score / (norm * norm)) * w[0],
    pt[1] - (score / (norm * norm)) * w[1],
  ];
  const cls = score > 1e-9 ? "+1" : score < -1e-9 ? "-1" : "0 (on line)";
  return { score, distance, foot, cls };
}
