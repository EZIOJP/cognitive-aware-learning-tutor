import { useEffect, useState } from "react";
import { Button } from "../../app/components/ui/button";

const KINDS = [
  { id: "focus", label: "Focus", category: "study", hint: "Study or work. Counts toward today’s target." },
  { id: "free", label: "Free", category: "break", hint: "Break, meal, or rest. Opens free time while it runs." },
  { id: "custom", label: "Custom", category: "personal", hint: "Anything else on the calendar." },
] as const;

type KindId = (typeof KINDS)[number]["id"];

type Props = {
  defaultStart?: Date;
  /** Prefill duration from horizontal drag (minutes). */
  defaultDuration?: number;
  onSubmit: (data: {
    title: string;
    category: string;
    start_at: string;
    duration_minutes: number;
  }) => Promise<void>;
  onCancel: () => void;
  /** Flatten into parent card (no nested border) */
  embedded?: boolean;
};

function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PlannerBlockForm({
  defaultStart,
  defaultDuration = 60,
  onSubmit,
  onCancel,
  embedded = false,
}: Props) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<KindId>("focus");
  const [duration, setDuration] = useState(defaultDuration);
  const [startLocal, setStartLocal] = useState(() => toLocalInput(defaultStart ?? new Date()));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = KINDS.find((k) => k.id === kind) ?? KINDS[0];

  useEffect(() => {
    if (defaultStart) setStartLocal(toLocalInput(defaultStart));
  }, [defaultStart?.getTime()]);

  useEffect(() => {
    setDuration(defaultDuration);
  }, [defaultDuration]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const start = new Date(startLocal);
      await onSubmit({
        title: title.trim() || `${selected.label} block`,
        category: selected.category,
        start_at: start.toISOString(),
        duration_minutes: duration,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create block");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className={
        embedded
          ? "space-y-3 rounded-xl border border-white/10 bg-black/20 p-3"
          : "space-y-3 p-4 rounded-lg border border-border bg-card"
      }
    >
      <h3 className="text-sm font-semibold text-foreground">Add block</h3>
      {error && <p className="text-xs text-red-400">{error}</p>}
      <label className="block text-xs text-muted-foreground">
        Task
        <input
          className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What is this block for?"
        />
      </label>
      <div>
        <p className="text-xs text-muted-foreground">Block</p>
        <div className="mt-1 grid grid-cols-3 gap-1.5">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              className={
                kind === k.id
                  ? "rounded-md border border-teal-300/50 bg-teal-400/15 px-2 py-1.5 text-xs text-teal-50"
                  : "rounded-md border border-border/60 px-2 py-1.5 text-xs text-muted-foreground hover:bg-white/5"
              }
              onClick={() => setKind(k.id)}
            >
              {k.label}
            </button>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">{selected.hint}</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs text-muted-foreground">
          Start
          <input
            type="datetime-local"
            className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
            value={startLocal}
            onChange={(e) => setStartLocal(e.target.value)}
          />
        </label>
        <label className="block text-xs text-muted-foreground">
          Duration (min)
          <input
            type="number"
            min={5}
            max={480}
            step={5}
            className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value))}
          />
        </label>
      </div>
      <div className="flex gap-2 justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Adding…" : "Add block"}
        </Button>
      </div>
    </form>
  );
}
