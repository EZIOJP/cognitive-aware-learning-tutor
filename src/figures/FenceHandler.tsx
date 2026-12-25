import { useMemo } from "react";
import { FigurePlayer } from "./FigurePlayer";
import { FigureSpecSchema } from "./schema";

/**
 * ```figure fence -> static poster + Play-driven educational short.
 * No live canvases, WebGL, or matplotlib fetches (interactive mode is parked).
 */
export function FigureFenceHandler({ code }: { code: string }) {
  const parsed = useMemo(() => {
    try {
      const raw = JSON.parse(code);
      const res = FigureSpecSchema.safeParse(raw);
      if (!res.success) {
        const msg = res.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ");
        return { ok: false as const, error: msg };
      }
      return { ok: true as const, spec: res.data };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? `Invalid JSON: ${e.message}` : "Invalid JSON" };
    }
  }, [code]);

  if (!parsed.ok) {
    return (
      <div className="my-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-300">
        <div className="font-semibold">Invalid figure block</div>
        <div className="mt-1 font-mono text-[11px]">{parsed.error}</div>
      </div>
    );
  }

  const spec = parsed.spec;
  return (
    <figure className="mx-auto my-4 max-w-2xl space-y-2 rounded-2xl border border-border bg-card/70 p-3.5">
      <FigurePlayer spec={spec} />
      <figcaption className="text-center text-xs text-muted-foreground">{spec.caption}</figcaption>
    </figure>
  );
}
