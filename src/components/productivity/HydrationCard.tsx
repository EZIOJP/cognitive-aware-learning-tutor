import { useEffect, useState } from "react";
import { Droplets } from "lucide-react";
import { hydrationChanged, loadHydration, recordHydration, updateHydration } from "../../lib/hydrationReminder";

export function HydrationCard() {
  const [state, setState] = useState(() => loadHydration());
  useEffect(() => {
    const sync = () => setState(loadHydration());
    window.addEventListener(hydrationChanged, sync);
    const tick = window.setInterval(sync, 30000);
    return () => {
      window.removeEventListener(hydrationChanged, sync);
      window.clearInterval(tick);
    };
  }, []);
  return (
    <section className="space-y-3 rounded-xl border border-border/50 bg-background/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium"><Droplets size={16} /> Water reminders</h3>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={state.enabled} onChange={(e) => updateHydration({ enabled: e.target.checked })} />
          Remind me
        </label>
      </div>
      {state.enabled && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label>Every{" "}
            <select className="rounded border border-border bg-background p-1"
              value={state.intervalMinutes} onChange={(e) => updateHydration({ intervalMinutes: Number(e.target.value) })}>
              {[15, 30, 45, 60, 90, 120, 180, 240].map((m) => <option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <label>Quiet from{" "}
            <input aria-label="Quiet hours start" type="time" className="rounded border border-border bg-background p-1"
              value={state.quietStart} onChange={(e) => e.target.value && updateHydration({ quietStart: e.target.value })} />
          </label>
          <label>Until{" "}
            <input aria-label="Quiet hours end" type="time" className="rounded border border-border bg-background p-1"
              value={state.quietEnd} onChange={(e) => e.target.value && updateHydration({ quietEnd: e.target.value })} />
          </label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs text-muted-foreground">{state.glasses} {state.glasses === 1 ? "glass" : "glasses"} today</span>
        <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => recordHydration("log")}>Log a glass</button>
        {state.enabled && <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => recordHydration("snooze")}>Snooze 15 min</button>}
      </div>
    </section>
  );
}
