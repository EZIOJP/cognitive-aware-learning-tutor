import { useCallback, useEffect, useMemo, useState } from "react";
import { Wallet, RefreshCw, Cloud, Gamepad2, Timer, NotebookPen, CheckCircle2 } from "lucide-react";
import { focusDataUrl } from "../utils/focusDataUrl";

type SpendEvent = {
  id?: string;
  category: string;
  title: string;
  amount_inr: number | null;
  time: string;
  start_ms?: number;
  source?: string;
};

type PhoneDriveSummary = {
  synced_at?: string;
  month?: string;
  month_spend_inr?: number;
  budget?: Record<string, number>;
  by_category_inr?: Record<string, number>;
  total_events?: number;
  recent_events?: SpendEvent[];
  journal?: string;
  todos?: Array<{ text?: string; title?: string; done?: boolean } | string>;
};

/** Live today record from the hub (phone_today.json via /api/phone/day). Not Drive. */
type PhoneLiveDay = {
  date?: string;
  received_at?: string;
  spend_inr?: number;
  month_spend_inr?: number;
  budget_total_inr?: number;
  spend_by_category_inr?: Record<string, number>;
};

type BreakConfig = {
  work_minutes?: number;
  break_minutes?: number;
  daily_earn_cap?: number;
};

type GameSession = {
  active?: boolean;
  until?: string | null;
  plan_confirmed_today?: boolean;
  pre_study_game_cap_min?: number;
  pre_study_game_used_min?: number;
  pre_study_game_remaining_min?: number;
};

type DriveStatus = {
  ok?: boolean;
  updated_at?: string;
  phone_synced?: boolean;
  phone_events?: number;
  desktop_files?: number;
};

async function fetchMirrorJson<T>(name: string): Promise<T | null> {
  try {
    const res = await fetch(`${focusDataUrl(name)}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function fmtInr(v: number): string {
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}

function ageLabel(iso?: string): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

const LIVE_FRESH_MS = 15 * 60 * 1000;

export function FocusSpendPage() {
  const [driveSummary, setDriveSummary] = useState<PhoneDriveSummary | null>(null);
  const [liveSnap, setLiveSnap] = useState<PhoneDriveSummary | null>(null);
  const [live, setLive] = useState<PhoneLiveDay | null>(null);
  const [driveStatus, setDriveStatus] = useState<DriveStatus | null>(null);
  const [breakCfg, setBreakCfg] = useState<BreakConfig | null>(null);
  const [gameSess, setGameSess] = useState<GameSession | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [lv, sum, snap, st, br, gs] = await Promise.all([
        fetchMirrorJson<PhoneLiveDay>("phone_today.json"),
        fetchMirrorJson<PhoneDriveSummary>("phone_drive_summary.json"),
        fetchMirrorJson<PhoneDriveSummary>("phone_snapshot.json"),
        fetchMirrorJson<DriveStatus>("gdrive_sync_status.json"),
        fetchMirrorJson<BreakConfig>("break_reward_config.json"),
        fetchMirrorJson<GameSession>("game_session.json"),
      ]);
      // Keep the previous values while refetching (no skeleton wipe on a missed poll).
      if (lv) setLive(lv);
      if (sum) setDriveSummary(sum);
      if (snap) setLiveSnap(snap);
      if (st) setDriveStatus(st);
      if (br) setBreakCfg(br);
      if (gs) setGameSess(gs);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    // Live phone data arrives over Tailscale/LAN; poll gently while the page is visible.
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadAll();
    }, 30_000);
    return () => window.clearInterval(id);
  }, [loadAll]);

  // Live hub snapshot wins when it is at least as new as the Drive backup summary.
  const summary = useMemo<PhoneDriveSummary | null>(() => {
    if (liveSnap && driveSummary) {
      return (liveSnap.synced_at || "") >= (driveSummary.synced_at || "") ? liveSnap : driveSummary;
    }
    return liveSnap ?? driveSummary;
  }, [liveSnap, driveSummary]);

  const liveFresh = useMemo(() => {
    const t = live?.received_at ? Date.parse(live.received_at) : NaN;
    return !Number.isNaN(t) && Date.now() - t < LIVE_FRESH_MS;
  }, [live, refreshing]);

  const categories = useMemo(() => {
    const src = live?.spend_by_category_inr && Object.keys(live.spend_by_category_inr).length > 0
      ? live.spend_by_category_inr
      : summary?.by_category_inr || {};
    return Object.entries(src).sort((a, b) => b[1] - a[1]);
  }, [summary, live]);

  const filteredEvents = useMemo(() => {
    const list = summary?.recent_events || [];
    const q = query.trim().toLowerCase();
    return list.filter((e) => {
      if (categoryFilter !== "ALL" && e.category !== categoryFilter) return false;
      if (q && !`${e.title} ${e.category} ${e.source || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [summary, categoryFilter, query]);

  // Live hub numbers win for the month total when the phone has pushed today.
  const liveMonth = live?.month_spend_inr != null && live.month_spend_inr > 0 ? live.month_spend_inr : null;
  const monthSpend = liveMonth ?? summary?.month_spend_inr ?? 0;
  const budgetTotal = (live?.budget_total_inr && live.budget_total_inr > 0 ? live.budget_total_inr : summary?.budget?.total) ?? 0;
  const pct = budgetTotal > 0 ? Math.min(100, Math.round((monthSpend / budgetTotal) * 100)) : 0;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-6 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
            <Wallet className="h-6 w-6 text-primary" />
            Spend &amp; Phone Sync
          </h1>
          <p className="text-sm text-muted-foreground">
            Live from your phone over Tailscale or Wi-Fi (spend, orders, budget, todos, journal) + shared Break &amp; Gaming rules.
            Google Drive is the encrypted backup.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2 text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Top status strip: Drive + Break/Gaming rules */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <Cloud className="h-4 w-4 text-primary" />
            Phone Link
          </div>
          <div className="mt-2 flex items-center gap-2 text-lg font-semibold text-foreground">
            <span
              className={`inline-block h-2 w-2 rounded-full ${liveFresh ? "bg-emerald-400" : "bg-muted-foreground/50"}`}
              aria-hidden
            />
            {liveFresh
              ? "Live"
              : live?.received_at
                ? `Last seen ${ageLabel(live.received_at) ?? ""}`
                : "Waiting for phone"}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Tailscale or same Wi-Fi · Drive backup:{" "}
            {driveStatus?.updated_at
              ? `synced ${ageLabel(driveStatus.updated_at) ?? driveStatus.updated_at.replace("T", " ")}`
              : "not set up (optional)"}
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <Timer className="h-4 w-4 text-primary" />
            Break Cadence (PC ↔ Phone)
          </div>
          <div className="mt-2 text-lg font-semibold text-foreground">
            {breakCfg?.work_minutes ?? 45}m work / {breakCfg?.break_minutes ?? 8}m break
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Daily earn cap: {breakCfg?.daily_earn_cap ?? 60}m
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <Gamepad2 className="h-4 w-4 text-primary" />
            Gaming Rules (PC ↔ Phone)
          </div>
          <div className="mt-2 text-lg font-semibold text-foreground">
            Cap {gameSess?.pre_study_game_cap_min ?? 45}m · Used {gameSess?.pre_study_game_used_min ?? 0}m
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {gameSess?.plan_confirmed_today ? "Plan confirmed today" : "Confirm Plan first to unlock pre-study gaming"}
          </div>
        </div>
      </div>

      {!summary ? (
        <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-sm text-muted-foreground">
          <div className="font-medium text-foreground">No phone data yet.</div>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Open CALT Focus on your phone with Tailscale on (or on the same Wi-Fi) and let it sync once. Spend, orders, todos and journal appear here on their own.</li>
            <li>The PC phone hub must be running (port 8767). The status card above turns green when the phone is connected.</li>
            <li>Optional backup: Android Settings → Encrypted Google Drive Backup → <strong>Back up</strong>, then on Windows <code className="rounded bg-muted px-1.5 py-0.5 text-xs">python scripts\run\gdrive_sync.py --auth</code> once.</li>
          </ol>
        </div>
      ) : (
        <>
          {/* Budget + Category breakdown */}
          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Spend ({summary.month || "This month"})
                </div>
                <div className="mt-1 text-3xl font-bold text-foreground">{fmtInr(monthSpend)}</div>
              </div>
              {budgetTotal > 0 && (
                <div className="text-right text-sm text-muted-foreground">
                  Budget {fmtInr(budgetTotal)} ({pct}%)
                </div>
              )}
            </div>
            {budgetTotal > 0 && (
              <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full transition-all ${pct >= 95 ? "bg-destructive" : "bg-primary"}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
            {categories.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCategoryFilter("ALL")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    categoryFilter === "ALL"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                >
                  All ({summary.total_events ?? 0})
                </button>
                {categories.map(([cat, amt]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      categoryFilter === cat
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {cat} · {fmtInr(amt)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Recent Spend & Orders */}
          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-foreground">Recent Spend &amp; Orders</h2>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter merchant, category…"
                className="w-60 rounded-xl border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div className="mt-3 divide-y divide-border">
              {filteredEvents.slice(0, 40).map((e, idx) => (
                <div key={e.id || idx} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{e.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {e.category} · {e.time ? e.time.replace("T", " ").slice(0, 16) : ""} {e.source ? `· ${e.source}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 font-semibold text-foreground">
                    {e.amount_inr != null ? fmtInr(e.amount_inr) : "—"}
                  </div>
                </div>
              ))}
              {filteredEvents.length === 0 && (
                <div className="py-6 text-center text-sm text-muted-foreground">No matching events.</div>
              )}
            </div>
          </div>

          {/* Phone Journal & Todos */}
          {(summary.journal || (summary.todos && summary.todos.length > 0)) && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {summary.journal && (
                <div className="rounded-2xl border border-border bg-card p-5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <NotebookPen className="h-4 w-4 text-primary" />
                    Phone Journal
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{summary.journal}</p>
                </div>
              )}
              {summary.todos && summary.todos.length > 0 && (
                <div className="rounded-2xl border border-border bg-card p-5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <CheckCircle2 className="h-4 w-4 text-primary" />
                    Phone Todos
                  </div>
                  <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
                    {summary.todos.slice(0, 15).map((t, i) => {
                      const label = typeof t === "string" ? t : t.text || t.title || "";
                      const done = typeof t === "object" && Boolean(t.done);
                      return (
                        <li key={i} className={done ? "line-through opacity-60" : ""}>
                          • {label}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
