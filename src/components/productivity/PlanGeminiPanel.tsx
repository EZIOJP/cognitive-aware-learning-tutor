import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addDays,
  format,
  startOfDay,
} from "date-fns";
import {
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  clearPlannerDay,
  createPlannerBlock,
  deletePlannerBlock,
  fetchPlannerBlocks,
  fetchRoutines,
  type PlannerBlock,
  type ProposedPlannerBlock,
} from "../../api/plannerClient";
import { fetchDayLoopMirror } from "../../api/focusMirrors";
import {
  chatPlanGemini,
  fetchPlanGemini,
  markPlanGeminiApplied,
  runPlanGemini,
  type GeminiAssignment,
  type GeminiDayBlock,
  type GeminiPlanProposal,
  type GeminiStudyBlockInput,
} from "../../api/planGeminiClient";
import { planEditsOpen } from "../../lib/dayGate";
import { getFocusStatusSnapshot, isFreeDay, subscribeFocusStatus } from "../../lib/focusStatusBus";
import { isFocusDesktopShell } from "../../utils/focusDesktopShell";
import { focusDataUrl } from "../../utils/focusDataUrl";
import { cn } from "../../app/components/ui/utils";
import { Slider } from "../../app/components/ui/slider";
import { ConfirmPlanButton, MORNING_UPDATED_EVENT } from "./ConfirmPlanButton";

const LS_GOALS_SEED = "calt:productivity-goals:v1";

type Props = {
  onPlanBlocksChange?: () => void;
  onOpenCalendar?: () => void;
  onOpenManualRange?: () => void;
  /** Push dashed draft blocks onto Plan → Schedule preview (side calendar). */
  onPreviewDraftChange?: (blocks: ProposedPlannerBlock[]) => void;
  /** Drive calendar draft generate animation while Gemini runs. */
  onGeneratingChange?: (busy: boolean) => void;
};

function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return eh * 60 + em - (sh * 60 + sm);
}

function hmToMin(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function minToHm(total: number): string {
  const t = Math.max(0, Math.min(24 * 60 - 1, Math.round(total)));
  const h = Math.floor(t / 60);
  const mi = t % 60;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

function fmtHm12(hm: string): string {
  const m = hmToMin(hm);
  if (m == null) return hm;
  const h24 = Math.floor(m / 60);
  const mi = m % 60;
  const h12 = ((h24 + 11) % 12) + 1;
  const ap = h24 >= 12 ? "PM" : "AM";
  return `${h12}:${String(mi).padStart(2, "0")} ${ap}`;
}

/** Last slider tick (23:45). Never use 24:00 — that became 23:59 and broke the thumbs. */
const SLIDER_MAX = 23 * 60 + 45;
const MIN_AWAKE = 8 * 60; // wake→bed awake window
const MAX_AWAKE = 18 * 60;
const STEP_MIN = 15;

function snapMin(m: number): number {
  const s = Math.round(m / STEP_MIN) * STEP_MIN;
  return Math.max(0, Math.min(SLIDER_MAX, s));
}

/** Keep wake < bed on the same clock day; snap to 15m; enforce awake span. */
function normalizeWakeBed(wakeHm: string, bedHm: string): { wake: string; bed: string } {
  let w = snapMin(hmToMin(wakeHm) ?? 6 * 60 + 30);
  let b = snapMin(hmToMin(bedHm) ?? 23 * 60);
  if (b <= w) {
    // Swapped thumbs
    if (w - b >= MIN_AWAKE) {
      const t = w;
      w = b;
      b = t;
    } else {
      b = Math.min(SLIDER_MAX, w + MIN_AWAKE);
    }
  }
  // Collapsed into a short pre-noon band (common drag bug) → restore a normal day
  if (w < 12 * 60 && b <= 12 * 60 && b - w <= MIN_AWAKE + STEP_MIN) {
    return { wake: "06:30", bed: "23:00" };
  }
  if (b - w < MIN_AWAKE) b = Math.min(SLIDER_MAX, w + MIN_AWAKE);
  if (b - w < MIN_AWAKE) w = Math.max(0, b - MIN_AWAKE);
  if (b - w > MAX_AWAKE) b = w + MAX_AWAKE;
  return { wake: minToHm(w), bed: minToHm(b) };
}

type PreviewSlot = { start: string; end: string };
type PreviewSlice = {
  category?: string;
  custom_type?: string | null;
  date: string;
  start: string;
  end: string;
  minutes: number;
  title: string;
  task_id: string;
};

/** One-day study windows from wake/bed + study-hours pacing (Manual Range target). */
function pacingStudySlots(wakeHm: string, bedHm: string, studyHours: number): PreviewSlot[] {
  const wake = hmToMin(wakeHm) ?? 6 * 60 + 30;
  let bed = hmToMin(bedHm) ?? 23 * 60;
  if (bed <= wake) bed = Math.min(24 * 60 - 1, wake + 16 * 60);
  const budget = Math.max(45, Math.min(8 * 60, Math.round(studyHours * 60)));
  const dayLen = bed - wake;
  if (dayLen < 90) return [];

  const slots: PreviewSlot[] = [];
  if (budget <= 90) {
    const mid = wake + Math.floor(dayLen * 0.35);
    const s = Math.max(wake + 45, mid - Math.floor(budget / 2));
    const e = Math.min(bed - 30, s + budget);
    if (e - s >= 40) slots.push({ start: minToHm(s), end: minToHm(e) });
    return slots;
  }

  const morning = Math.min(90, Math.floor(budget * 0.45));
  const afternoon = budget - morning;
  const mStart = wake + 90;
  const mEnd = Math.min(bed - 120, mStart + morning);
  if (mEnd - mStart >= 40) slots.push({ start: minToHm(mStart), end: minToHm(mEnd) });
  const aStart = Math.max(mEnd + 60, wake + Math.floor(dayLen * 0.55));
  const aEnd = Math.min(bed - 45, aStart + afternoon);
  if (aEnd - aStart >= 40) slots.push({ start: minToHm(aStart), end: minToHm(aEnd) });
  return slots;
}

function parseGoalTopics(goalsText: string): { task_id: string; title: string; estimated_minutes: number }[] {
  const out: { task_id: string; title: string; estimated_minutes: number }[] = [];
  for (const ln of goalsText.split(/\r?\n/)) {
    let t = ln.trim().replace(/^[-•*]+\s*/, "").trim();
    if (t.length < 3) continue;
    let mins = 45;
    const hm = /\((\d+)\s*h(?:ours?)?\)/i.exec(t) || /~?\s*(\d+)\s*h\b/i.exec(t);
    const mm = /\((\d+)\s*m(?:in(?:utes?)?)?\)/i.exec(t);
    if (hm) mins = Math.max(25, Math.min(240, Number(hm[1]) * 60));
    else if (mm) mins = Math.max(25, Math.min(240, Number(mm[1])));
    t = t.replace(/\([^)]*\)/g, "").replace(/~?\s*\d+\s*h\b/gi, "").trim() || t;
    out.push({ task_id: `p${out.length + 1}`, title: t.slice(0, 80), estimated_minutes: mins });
    if (out.length >= 12) break;
  }
  return out;
}

/** Local dry-pack onto stamped or pacing slots — preview only, not calendar. */
function dryPackOntoSlots(
  topics: { task_id: string; title: string; estimated_minutes: number }[],
  slotsByDate: { date: string; slots: PreviewSlot[] }[],
): PreviewSlice[] {
  const queue = topics.map((t) => ({ ...t, remaining: t.estimated_minutes }));
  const out: PreviewSlice[] = [];
  for (const day of slotsByDate) {
    for (const sl of day.slots) {
      let cursor = hmToMin(sl.start);
      const end = hmToMin(sl.end);
      if (cursor == null || end == null) continue;
      while (cursor + 25 <= end) {
        const task = queue.find((t) => t.remaining >= 25);
        if (!task) return out;
        const take = Math.min(90, end - cursor, task.remaining);
        if (take < 25) break;
        const sliceEnd = cursor + take;
        out.push({
          date: day.date,
          start: minToHm(cursor),
          end: minToHm(sliceEnd),
          minutes: take,
          title: task.title,
          task_id: task.task_id,
        });
        task.remaining -= take;
        cursor = sliceEnd;
        if (out.length >= 80) return out;
      }
    }
  }
  return out;
}

type AiRoutineRow = {
  key: string;
  title: string;
  category: string;
  start_time: string;
  end_time: string;
  /** Include on Schedule preview */
  on: boolean;
  fromDb?: number;
};

function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 36) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === "free_day_required") {
    return "Today's plan is confirmed, so the calendar is locked. Use a free day to apply.";
  }
  return msg || "Something went wrong.";
}

function draftSourceForCategory(cat: string): ProposedPlannerBlock["source"] {
  const c = cat.toLowerCase();
  if (c === "break") return "break";
  if (c === "personal") return "personal";
  if (c === "sleep") return "routine";
  if (c === "food" || c === "spiritual" || c === "exercise" || c === "commute") return "routine";
  if (c === "study" || c === "review" || c === "reading" || c === "lecture") return "study";
  return "custom";
}

function blockMinutesSpan(start: string, end: string, overnight?: boolean): number {
  const s = hmToMin(start);
  const e = hmToMin(end);
  if (s == null || e == null) return 0;
  if (overnight || e <= s) return e + 24 * 60 - s;
  return e - s;
}

/** Coerce truncated sleep (23:00→00:00) to bed→wake overnight. */
function repairSleepWindow(
  startHm: string,
  endHm: string,
  wakeHm: string,
  bedHm: string,
): { start: string; end: string; overnight: true } {
  let s = hmToMin(startHm) ?? hmToMin(bedHm) ?? 23 * 60;
  let e = hmToMin(endHm) ?? hmToMin(wakeHm) ?? 6 * 60 + 30;
  const overnight = e <= s;
  const dur = overnight ? e + 24 * 60 - s : e - s;
  if (!overnight || dur < 3 * 60) {
    s = s >= 20 * 60 ? s : hmToMin(bedHm) ?? 23 * 60;
    e = hmToMin(wakeHm) ?? 6 * 60 + 30;
  }
  return { start: minToHm(s), end: minToHm(e), overnight: true };
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd.slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + deltaDays);
  return ymdLocal(d);
}

function dayBlockToProposed(
  b: GeminiDayBlock,
  wakeHm = "06:30",
  bedHm = "23:00",
): ProposedPlannerBlock | null {
  let startHm = b.start;
  let endHm = b.end;
  let s = hmToMin(startHm);
  let e = hmToMin(endHm);
  if (s == null || e == null) return null;
  const cat = (b.category || "personal").toLowerCase();
  const isSleep = cat === "sleep" || /sleep/i.test(b.title || "");
  const startDate = b.date.slice(0, 10);
  let endDate = (b.end_date || "").slice(0, 10);
  let overnight =
    Boolean(b.overnight) ||
    (Boolean(endDate) && endDate > startDate) ||
    e <= s;
  if (isSleep) {
    const fixed = repairSleepWindow(startHm, endHm, wakeHm, bedHm);
    startHm = fixed.start;
    endHm = fixed.end;
    overnight = true;
    s = hmToMin(startHm)!;
    e = hmToMin(endHm)!;
    if (!endDate || endDate <= startDate) endDate = shiftYmd(startDate, 1);
  } else if (overnight && (!endDate || endDate <= startDate)) {
    endDate = shiftYmd(startDate, 1);
  } else if (!overnight) {
    endDate = startDate;
  }
  return {
    title: isSleep ? `Sleep · ${startHm}—${endHm}` : b.title || cat,
    category: isSleep ? "sleep" : cat,
    start_at: `${startDate}T${startHm}:00`,
    end_at: `${endDate}T${endHm}:00`,
    source: draftSourceForCategory(isSleep ? "sleep" : cat),
  };
}

/** Wake-on-top mornings need last night's sleep; evening date alone leaves 12am–wake empty. */
function expandOvernightSleepDrafts(blocks: ProposedPlannerBlock[]): ProposedPlannerBlock[] {
  const out = [...blocks];
  const coveredMorning = new Set<string>();
  for (const b of out) {
    if (String(b.category || "").toLowerCase() !== "sleep") continue;
    const endDay = ymdLocal(b.end_at);
    const startDay = ymdLocal(b.start_at);
    if (endDay > startDay) coveredMorning.add(endDay);
  }
  for (const b of blocks) {
    if (String(b.category || "").toLowerCase() !== "sleep") continue;
    const startDay = ymdLocal(b.start_at);
    const endDay = ymdLocal(b.end_at);
    if (!(endDay > startDay)) continue;
    // Also fill morning of the evening date (from previous night)
    if (coveredMorning.has(startDay)) continue;
    const bedHm = hmFromIso(b.start_at);
    const wakeHm = hmFromIso(b.end_at);
    const nightBefore = shiftYmd(startDay, -1);
    out.push({
      title: b.title,
      category: "sleep",
      start_at: `${nightBefore}T${bedHm}:00`,
      end_at: `${startDay}T${wakeHm}:00`,
      source: "routine",
    });
    coveredMorning.add(startDay);
  }
  return out;
}

function toDayBlockInputs(blocks: PlannerBlock[]): GeminiDayBlock[] {
  return blocks.map((b) => {
    const start = hmFromIso(b.start_at);
    const end = hmFromIso(b.end_at);
    const startDate = ymdLocal(b.start_at);
    const endDate = ymdLocal(b.end_at);
    const overnight = endDate > startDate;
    return {
      id: b.id,
      date: startDate,
      ...(overnight ? { end_date: endDate } : {}),
      start,
      end,
      title: b.title,
      category: (b.category || "personal").toLowerCase(),
      overnight,
      minutes: blockMinutesSpan(start, end, overnight),
    };
  });
}

function catBadgeLabel(cat: string, customType?: string | null): string {
  if (customType) return customType.replace(/_/g, " ");
  return cat || "study";
}

const QUICK_CLARIFY: { label: string; message: string }[] = [
  {
    label: "Case #s · ~40m each",
    message: "Those are business-case problem numbers (not minutes). Keep one task per question at about 40 minutes each.",
  },
  {
    label: "Add breaks",
    message: "Insert a 15-minute break between every two study tasks.",
  },
  {
    label: "Redesign day",
    message:
      "Take full leeway: rewrite routines if needed, invent useful custom blocks, and lay many ordered study slices from my goals wake→bed with short breaks. Fill gaps — no empty islands.",
  },
  {
    label: "Solidify day",
    message:
      "Solidify each day wake→bed: fill every gap of 30+ minutes with ordered study from the queue, short breaks between study, and keep breakfast/lunch/spiritual. No empty islands before sleep.",
  },
  {
    label: "Sleep 23:00–06:30",
    message: "Set every Sleep block to 23:00–06:30 (overnight on the evening date) and keep the rest of the day coherent.",
  },
  {
    label: "Today only",
    message: "Keep only today's day_blocks; drop or defer the rest of the horizon.",
  },
  {
    label: "Shorter blocks",
    message: "Cap every study slice at 45 minutes and keep breaks at 15 minutes.",
  },
];

function ymdLocal(d: Date | string): string {
  if (typeof d === "string") return d.slice(0, 10);
  return format(startOfDay(d), "yyyy-MM-dd");
}

function hmFromIso(iso: string): string {
  const m = /(\d{2}):(\d{2})/.exec(iso.slice(11));
  return m ? `${m[1]}:${m[2]}` : "00:00";
}

function isStudyBlock(b: PlannerBlock): boolean {
  const cat = String(b.category || "").toLowerCase();
  if (cat === "study" || cat === "focus" || cat === "deep_work") return true;
  return /\bstudy\b/i.test(String(b.title || ""));
}

function toStudyInputs(blocks: PlannerBlock[]): GeminiStudyBlockInput[] {
  return blocks.filter(isStudyBlock).map((b) => ({
    id: b.id,
    date: ymdLocal(b.start_at),
    start: hmFromIso(b.start_at),
    end: hmFromIso(b.end_at),
    title: b.title,
    category: b.category || "study",
  }));
}

function seedGoalsFromLocal(): string {
  try {
    const raw = localStorage.getItem(LS_GOALS_SEED);
    if (!raw) return "";
    const g = JSON.parse(raw) as {
      studyTasks?: { title?: string }[];
      notes?: string;
      extraGoals?: { title?: string }[];
    };
    const lines: string[] = [];
    for (const t of g.studyTasks || []) {
      if (t?.title?.trim()) lines.push(`- ${t.title.trim()}`);
    }
    for (const t of g.extraGoals || []) {
      if (t?.title?.trim()) lines.push(`- ${t.title.trim()}`);
    }
    if (typeof g.notes === "string" && g.notes.trim()) lines.push(g.notes.trim());
    return lines.join("\n");
  } catch {
    return "";
  }
}

async function seedPhoneTodos(): Promise<string[]> {
  const names = ["phone_drive_summary.json", "phone_snapshot.json"];
  for (const name of names) {
    try {
      const r = await fetch(`${focusDataUrl(name)}?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) continue;
      const j = (await r.json()) as { todos?: { title?: string; done?: boolean }[] };
      const titles: string[] = [];
      for (const t of j.todos || []) {
        if (t?.title?.trim() && !t.done) titles.push(t.title.trim().slice(0, 80));
      }
      if (titles.length) return titles.slice(0, 12);
    } catch {
      /* try next */
    }
  }
  return [];
}

const SCORE_TONE = (n: number) =>
  n >= 70
    ? "text-emerald-200 border-emerald-400/30 bg-emerald-500/10"
    : n >= 45
      ? "text-amber-200 border-amber-400/30 bg-amber-500/10"
      : "text-rose-200 border-rose-400/30 bg-rose-500/10";

/**
 * Plan → AI: Gemini sizes a topic queue; packer places slices on Manual-stamped study blocks.
 */
export function PlanGeminiPanel({
  onPlanBlocksChange,
  onOpenCalendar,
  onOpenManualRange,
  onPreviewDraftChange,
  onGeneratingChange,
}: Props) {
  const [goals, setGoals] = useState("");
  const [proposal, setProposal] = useState<GeminiPlanProposal | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [running, setRunning] = useState(false);
  /** After a successful Apply, Confirm may enable even before day_loop mirror catches up. */
  const [appliedForConfirm, setAppliedForConfirm] = useState(false);
  const [chatting, setChatting] = useState(false);
  const [chatDraft, setChatDraft] = useState("");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [horizon, setHorizon] = useState(7);
  const [wakeHm, setWakeHm] = useState("06:30");
  const [bedHm, setBedHm] = useState("23:00");
  const [studyHours, setStudyHours] = useState(3);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [editsOpen, setEditsOpen] = useState(true);
  const [studyCount, setStudyCount] = useState<number | null>(null);
  const [liveStudyBlocks, setLiveStudyBlocks] = useState<GeminiStudyBlockInput[]>([]);
  const [routines, setRoutines] = useState<AiRoutineRow[]>([]);
  const [appliedKeys, setAppliedKeys] = useState<Set<string>>(() => new Set());
  const dirty = useRef(false);

  const refreshStudyCount = useCallback(async (days: number) => {
    const start = startOfDay(new Date());
    const end = addDays(start, Math.max(0, days));
    try {
      const blocks = await fetchPlannerBlocks(start, end);
      const study = toStudyInputs(blocks);
      setLiveStudyBlocks(study);
      setStudyCount(study.length);
      return study.length;
    } catch {
      setLiveStudyBlocks([]);
      setStudyCount(0);
      return 0;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loop = await fetchDayLoopMirror();
        if (!cancelled) {
          if (typeof loop?.wake_hm === "string" && loop.wake_hm) setWakeHm(loop.wake_hm);
          if (typeof loop?.bedtime_hm === "string" && loop.bedtime_hm) setBedHm(loop.bedtime_hm);
        }
      } catch {
        /* optional */
      }

      let seed = seedGoalsFromLocal();
      try {
        const phone = await seedPhoneTodos();
        if (phone.length) {
          const phoneLines = phone.map((t) => `- ${t}`).join("\n");
          seed = seed ? `${seed}\n${phoneLines}` : phoneLines;
        }
      } catch {
        /* optional */
      }

      try {
        const list = await fetchRoutines();
        if (!cancelled) {
          setRoutines(
            list
              .filter((r) => r.enabled !== false)
              .map((r) => {
                const start = String(r.start_time || "").slice(0, 5);
                let end = String(r.end_time || "").slice(0, 5);
                if (!end && r.duration_minutes && start) {
                  const s = hmToMin(start);
                  if (s != null) end = minToHm(s + r.duration_minutes);
                }
                if (!start || !end) return null;
                return {
                  key: `db-${r.id}`,
                  title: r.title || "Routine",
                  category: r.category || "personal",
                  start_time: start,
                  end_time: end,
                  on: true,
                  fromDb: r.id,
                } satisfies AiRoutineRow;
              })
              .filter((r): r is AiRoutineRow => r != null),
          );
        }
      } catch {
        /* optional */
      }

      try {
        const s = await fetchPlanGemini();
        if (cancelled) return;
        if (!dirty.current) {
          setGoals(s.goals.trim() ? s.goals : seed);
        }
        setProposal(s.proposal);
        if (s.proposal?.horizon_days) setHorizon(s.proposal.horizon_days);
      } catch (e) {
        if (!cancelled) console.debug("plan gemini load", e);
        if (!dirty.current) setGoals(seed);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void refreshStudyCount(horizon);
  }, [horizon, refreshStudyCount]);

  useEffect(() => {
    if (!isFocusDesktopShell()) return;
    const update = () => {
      const snap = getFocusStatusSnapshot();
      setEditsOpen(planEditsOpen(snap, isFreeDay(snap.softland)));
    };
    update();
    return subscribeFocusStatus(update);
  }, []);

  const loadStudyBlocks = useCallback(async (): Promise<GeminiStudyBlockInput[]> => {
    const start = startOfDay(new Date());
    const end = addDays(start, Math.max(0, horizon));
    const blocks = await fetchPlannerBlocks(start, end);
    const study = toStudyInputs(blocks);
    setLiveStudyBlocks(study);
    setStudyCount(study.length);
    return study;
  }, [horizon]);

  // Keep wake/bed on a clean 15-min grid (repairs 23:59 / swapped messes)
  useEffect(() => {
    const n = normalizeWakeBed(wakeHm, bedHm);
    if (n.wake !== wakeHm || n.bed !== bedHm) {
      setWakeHm(n.wake);
      setBedHm(n.bed);
    }
  }, [wakeHm, bedHm]);

  const wakeMin = hmToMin(wakeHm) ?? 6 * 60 + 30;
  const bedMin = hmToMin(bedHm) ?? 23 * 60;
  const awakeHours = Math.round(((bedMin - wakeMin) / 60) * 10) / 10;
  const sleepHours = Math.round(((24 * 60 - (bedMin - wakeMin)) / 60) * 10) / 10;

  const pacingSlots = useMemo(
    () => pacingStudySlots(wakeHm, bedHm, studyHours),
    [wakeHm, bedHm, studyHours],
  );

  const buildStudyBlocksPayload = useCallback(async () => {
    let study_blocks = await loadStudyBlocks();
    let usedPacing = false;
    if (!study_blocks.length) {
      if (!pacingSlots.length) {
        throw new Error("Set wake/bed and study hours so AI has study capacity, then Generate.");
      }
      usedPacing = true;
      const today = startOfDay(new Date());
      const days = Math.max(1, Math.min(horizon, 30));
      study_blocks = [];
      for (let i = 0; i < days; i++) {
        const date = ymdLocal(addDays(today, i));
        for (const sl of pacingSlots) {
          study_blocks.push({
            id: -(i * 10 + pacingSlots.indexOf(sl) + 1),
            date,
            start: sl.start,
            end: sl.end,
            title: "Study",
            category: "study",
          });
        }
      }
    }
    return { study_blocks, usedPacing };
  }, [loadStudyBlocks, pacingSlots, horizon]);

  /** Full JSON schedule for Gemini (live blocks + sleep + on routines + study windows). */
  const buildDayBlocksPayload = useCallback(async (): Promise<GeminiDayBlock[]> => {
    const today = startOfDay(new Date());
    const days = Math.max(1, Math.min(horizon, 30));
    const end = addDays(today, days);
    let live: GeminiDayBlock[] = [];
    try {
      const blocks = await fetchPlannerBlocks(today, end);
      live = toDayBlockInputs(blocks);
    } catch {
      live = [];
    }
    const out: GeminiDayBlock[] = [...live];
    const seen = new Set(out.map((b) => `${b.date}|${b.start}|${b.end}|${b.category}`));
    const push = (b: GeminiDayBlock) => {
      const key = `${b.date}|${b.start}|${b.end}|${b.category}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(b);
    };

    const bedM = hmToMin(bedHm);
    const wakeM = hmToMin(wakeHm);
    if (bedM != null && wakeM != null && bedM !== wakeM) {
      for (let i = 0; i < days; i++) {
        const night = ymdLocal(addDays(today, i));
        const morning = ymdLocal(addDays(today, i + 1));
        push({
          id: `sleep-${night}`,
          date: night,
          end_date: morning,
          start: bedHm,
          end: wakeHm,
          title: `Sleep · ${bedHm}—${wakeHm}`,
          category: "sleep",
          overnight: true,
          minutes: blockMinutesSpan(bedHm, wakeHm, true),
        });
      }
    }

    for (let i = 0; i < days; i++) {
      const date = ymdLocal(addDays(today, i));
      for (const r of routines) {
        if (!r.on) continue;
        const s = hmToMin(r.start_time);
        const e = hmToMin(r.end_time);
        if (s == null || e == null || e <= s) continue;
        push({
          id: `routine-${r.id ?? r.title}-${date}`,
          date,
          start: r.start_time,
          end: r.end_time,
          title: r.title,
          category: (r.category || "personal").toLowerCase(),
          overnight: false,
          minutes: e - s,
        });
      }
      const dayStudy = liveStudyBlocks.filter((b) => b.date === date);
      const slots =
        dayStudy.length > 0
          ? dayStudy.map((b) => ({ start: b.start, end: b.end, id: b.id }))
          : pacingSlots.map((sl, idx) => ({ start: sl.start, end: sl.end, id: -(i * 10 + idx + 1) }));
      for (const sl of slots) {
        push({
          id: sl.id,
          date,
          start: sl.start,
          end: sl.end,
          title: "Study",
          category: "study",
          overnight: false,
          minutes: blockMinutesSpan(sl.start, sl.end),
        });
      }
    }

    // Prefer prior Gemini day_blocks when clarifying so edits stick.
    if (proposal?.day_blocks?.length) {
      return proposal.day_blocks.map((b) => ({
        ...b,
        date: b.date.slice(0, 10),
        ...(b.end_date ? { end_date: b.end_date.slice(0, 10) } : {}),
        category: (b.category || "personal").toLowerCase(),
      }));
    }
    return out;
  }, [horizon, bedHm, wakeHm, routines, liveStudyBlocks, pacingSlots, proposal?.day_blocks]);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    setStatus(null);
    try {
      const { study_blocks, usedPacing } = await buildStudyBlocksPayload();
      // Fresh generate: ignore prior proposal day_blocks
      const day_blocks = await (async () => {
        const prev = proposal?.day_blocks;
        // temporarily clear preference by building without proposal
        const today = startOfDay(new Date());
        const days = Math.max(1, Math.min(horizon, 30));
        const end = addDays(today, days);
        let live: GeminiDayBlock[] = [];
        try {
          live = toDayBlockInputs(await fetchPlannerBlocks(today, end));
        } catch {
          live = [];
        }
        const out: GeminiDayBlock[] = [...live];
        const seen = new Set(out.map((b) => `${b.date}|${b.start}|${b.end}|${b.category}`));
        const push = (b: GeminiDayBlock) => {
          const key = `${b.date}|${b.start}|${b.end}|${b.category}`;
          if (seen.has(key)) return;
          seen.add(key);
          out.push(b);
        };
        const bedM = hmToMin(bedHm);
        const wakeM = hmToMin(wakeHm);
        if (bedM != null && wakeM != null && bedM !== wakeM) {
          for (let i = 0; i < days; i++) {
            const night = ymdLocal(addDays(today, i));
            const morning = ymdLocal(addDays(today, i + 1));
            push({
              id: `sleep-${night}`,
              date: night,
              end_date: morning,
              start: bedHm,
              end: wakeHm,
              title: `Sleep · ${bedHm}—${wakeHm}`,
              category: "sleep",
              overnight: true,
              minutes: blockMinutesSpan(bedHm, wakeHm, true),
            });
          }
        }
        for (let i = 0; i < days; i++) {
          const date = ymdLocal(addDays(today, i));
          for (const r of routines) {
            if (!r.on) continue;
            const s = hmToMin(r.start_time);
            const e = hmToMin(r.end_time);
            if (s == null || e == null || e <= s) continue;
            push({
              id: `routine-${r.id ?? r.title}-${date}`,
              date,
              start: r.start_time,
              end: r.end_time,
              title: r.title,
              category: (r.category || "personal").toLowerCase(),
            });
          }
          for (const sl of study_blocks.filter((b) => b.date === date)) {
            push({
              id: sl.id,
              date,
              start: sl.start,
              end: sl.end,
              title: sl.title || "Study",
              category: "study",
            });
          }
        }
        void prev;
        return out;
      })();
      const s = await runPlanGemini({
        goals: goals.trim(),
        days: horizon,
        wake_hm: wakeHm,
        bedtime_hm: bedHm,
        study_hours_per_day: studyHours,
        study_blocks,
        day_blocks,
      });
      setProposal(s.proposal);
      setAppliedKeys(new Set());
      setAppliedForConfirm(false);
      setChatDraft("");
      dirty.current = false;
      const nDay = s.proposal?.day_blocks?.length ?? 0;
      const sum = s.proposal?.assign_summary;
      if (nDay) {
        setStatus(
          `Full-day JSON · ${nDay} blocks` +
            (sum ? ` · ${sum.topics} topics → ${sum.slices} study slices` : "") +
            (usedPacing ? " · pacing windows" : "") +
            " — Clarify can edit any block; tap Apply to write.",
        );
      } else if (sum) {
        setStatus(
          `${sum.topics} topics → ${sum.slices} slices across ${sum.days_with_work} days` +
            (sum.spilled_topics
              ? `; ${sum.spilled_topics} topic${sum.spilled_topics === 1 ? "" : "s"} spilled past horizon`
              : "") +
            (usedPacing ? " · using pacing windows (no Manual stamp yet)" : ""),
        );
      } else {
        setStatus(
          usedPacing
            ? "Plan ready on pacing windows — Apply writes study slices to the calendar."
            : "Plan ready — review slices, then Apply.",
        );
      }
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setRunning(false);
    }
  }, [goals, horizon, wakeHm, bedHm, studyHours, buildStudyBlocksPayload, routines, proposal?.day_blocks]);

  const sendChatMessage = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (text.length < 2 || chatting || running || applying) return;
      setChatting(true);
      setError(null);
      setStatus(null);
      try {
        const { study_blocks } = await buildStudyBlocksPayload();
        const day_blocks = await buildDayBlocksPayload();
        const s = await chatPlanGemini({
          message: text,
          days: horizon,
          wake_hm: wakeHm,
          bedtime_hm: bedHm,
          study_hours_per_day: studyHours,
          study_blocks,
          day_blocks,
        });
        if (!s.proposal) {
          throw new Error("Clarify returned no plan — try again or Re-generate.");
        }
        setProposal(s.proposal);
        setAppliedKeys(new Set());
        setChatDraft("");
        const nDay = s.proposal.day_blocks?.length ?? 0;
        const sum = s.proposal.assign_summary;
        const n = s.proposal.task_queue?.length ?? 0;
        const slices = s.proposal.assignments?.length ?? 0;
        setStatus(
          nDay
            ? `Clarified · ${nDay} day blocks on Schedule. Tap Apply to write the calendar.`
            : sum
              ? `Clarified · ${sum.topics} topics → ${sum.slices} dashed slices on Schedule. Tap Apply to write the calendar.`
              : `Clarified · ${n} topics → ${slices} dashed slices. Tap Apply to write the calendar.`,
        );
      } catch (e) {
        setError(friendlyError(e));
      } finally {
        setChatting(false);
      }
    },
    [
      chatting,
      running,
      applying,
      buildStudyBlocksPayload,
      buildDayBlocksPayload,
      horizon,
      wakeHm,
      bedHm,
      studyHours,
    ],
  );

  const sendChat = useCallback(async () => {
    await sendChatMessage(chatDraft);
  }, [chatDraft, sendChatMessage]);

  const assignments = proposal?.assignments ?? [];
  const byDay = useMemo(() => {
    const map = new Map<string, GeminiAssignment[]>();
    for (const a of assignments) {
      const list = map.get(a.date) || [];
      list.push(a);
      map.set(a.date, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [assignments]);

  const previewPack = useMemo(() => {
    const today = startOfDay(new Date());
    const days = Math.max(1, Math.min(horizon, 30));

    if (assignments.length) {
      const allSlices: PreviewSlice[] = assignments.map((a) => ({
        date: a.date,
        start: a.start,
        end: a.end,
        minutes: a.minutes,
        title: a.block_title || a.title,
        task_id: a.task_id,
        category: a.category || "study",
        custom_type: a.custom_type,
      }));
      const byDate = new Map<string, PreviewSlice[]>();
      for (const s of allSlices) {
        const list = byDate.get(s.date) || [];
        list.push(s);
        byDate.set(s.date, list);
      }
      const daysOut = [...byDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, 5)
        .map(([date, slices]) => {
          const dayBlocks = liveStudyBlocks.filter((b) => b.date === date);
          const slots: PreviewSlot[] =
            dayBlocks.length > 0
              ? dayBlocks.map((b) => ({ start: b.start, end: b.end }))
              : pacingSlots;
          return { date, slots, slices };
        });
      return {
        source: "gemini" as const,
        days: daysOut,
        totalSlices: allSlices.length,
        allSlices,
        emptySlots: [] as { date: string; start: string; end: string }[],
      };
    }

    const topics =
      (proposal?.task_queue?.length
        ? proposal.task_queue.map((t) => ({
            task_id: t.task_id,
            title: t.title,
            estimated_minutes: t.estimated_minutes,
          }))
        : null) || parseGoalTopics(goals);

    const slotsByDate: { date: string; slots: PreviewSlot[] }[] = [];
    for (let i = 0; i < days; i++) {
      const date = ymdLocal(addDays(today, i));
      const dayBlocks = liveStudyBlocks.filter((b) => b.date === date);
      const slots =
        dayBlocks.length > 0
          ? dayBlocks.map((b) => ({ start: b.start, end: b.end }))
          : pacingSlots;
      if (slots.length) slotsByDate.push({ date, slots });
    }
    const packed = topics.length ? dryPackOntoSlots(topics, slotsByDate) : [];
    const byDate = new Map<string, PreviewSlice[]>();
    for (const s of packed) {
      const list = byDate.get(s.date) || [];
      list.push(s);
      byDate.set(s.date, list);
    }
    const daysOut = slotsByDate.slice(0, 5).map((d) => ({
      date: d.date,
      slots: d.slots,
      slices: byDate.get(d.date) || [],
    }));

    // Empty study windows (no topic yet) still preview on the side calendar
    const emptySlots: { date: string; start: string; end: string }[] = [];
    if (!packed.length) {
      for (const d of slotsByDate) {
        for (const sl of d.slots) {
          emptySlots.push({ date: d.date, start: sl.start, end: sl.end });
        }
      }
    }

    return {
      source: liveStudyBlocks.length ? ("stamped" as const) : ("pacing" as const),
      days: daysOut,
      totalSlices: packed.length,
      allSlices: packed,
      emptySlots,
    };
  }, [assignments, liveStudyBlocks, pacingSlots, horizon, goals, proposal?.task_queue]);

  const calendarDraft = useMemo((): ProposedPlannerBlock[] => {
    const geminiDays = proposal?.day_blocks;
    if (geminiDays?.length) {
      const out: ProposedPlannerBlock[] = [];
      for (const b of geminiDays) {
        const p = dayBlockToProposed(b, wakeHm, bedHm);
        if (p) out.push(p);
      }
      return expandOvernightSleepDrafts(out);
    }

    const today = startOfDay(new Date());
    const days = Math.max(1, Math.min(horizon, 30));
    const out: ProposedPlannerBlock[] = [];

    // Selected routines → dashed on Schedule preview for each day in horizon
    for (let i = 0; i < days; i++) {
      const date = ymdLocal(addDays(today, i));
      for (const r of routines) {
        if (!r.on) continue;
        const s = hmToMin(r.start_time);
        const e = hmToMin(r.end_time);
        if (s == null || e == null || e <= s) continue;
        out.push({
          title: r.title,
          category: r.category || "personal",
          start_at: `${date}T${r.start_time}:00`,
          end_at: `${date}T${r.end_time}:00`,
          source: "routine",
        });
      }
    }

    // Overnight sleep ending each morning (so wake-on-top shows midnight→wake),
    // plus tonight→tomorrow for the last evening in range.
    const bedM = hmToMin(bedHm);
    const wakeM = hmToMin(wakeHm);
    if (bedM != null && wakeM != null && bedM !== wakeM) {
      const sleepTitle = `Sleep · ${bedHm}–${wakeHm}`;
      for (let i = 0; i < days; i++) {
        const morning = ymdLocal(addDays(today, i));
        const nightBefore = ymdLocal(addDays(today, i - 1));
        out.push({
          title: sleepTitle,
          category: "sleep",
          start_at: `${nightBefore}T${bedHm}:00`,
          end_at: `${morning}T${wakeHm}:00`,
          source: "routine",
        });
      }
      // Final evening sleep into the day after horizon (bed tonight of last day)
      const lastNight = ymdLocal(addDays(today, days - 1));
      const after = ymdLocal(addDays(today, days));
      out.push({
        title: sleepTitle,
        category: "sleep",
        start_at: `${lastNight}T${bedHm}:00`,
        end_at: `${after}T${wakeHm}:00`,
        source: "routine",
      });
    }

    // Always show full pacing study windows (3h etc.), then topic slices on top of free time.
    const slotDrafts: ProposedPlannerBlock[] = [];
    for (let i = 0; i < days; i++) {
      const date = ymdLocal(addDays(today, i));
      const dayBlocks = liveStudyBlocks.filter((b) => b.date === date);
      const slots =
        dayBlocks.length > 0
          ? dayBlocks.map((b) => ({ start: b.start, end: b.end }))
          : pacingSlots;
      for (const sl of slots) {
        slotDrafts.push({
          title: "Study",
          category: "study",
          start_at: `${date}T${sl.start}:00`,
          end_at: `${date}T${sl.end}:00`,
          source: "study",
        });
      }
    }

    if (previewPack.allSlices.length) {
      // Topic slices replace overlapping capacity windows
      const covered = new Set<string>();
      for (const s of previewPack.allSlices) {
        const key = `${s.date}|${s.start}|${s.end}`;
        if (covered.has(key)) continue;
        covered.add(key);
        const cat = (s.category || "study").toLowerCase();
        out.push({
          title: s.title,
          category: cat,
          start_at: `${s.date}T${s.start}:00`,
          end_at: `${s.date}T${s.end}:00`,
          source: draftSourceForCategory(cat),
        });
      }
      // Keep unfilled pacing capacity so 3h still reads as 3h
      for (const slot of slotDrafts) {
        const slotStart = hmToMin(hmFromIso(slot.start_at));
        const slotEnd = hmToMin(hmFromIso(slot.end_at));
        const date = ymdLocal(slot.start_at);
        if (slotStart == null || slotEnd == null) continue;
        const slices = previewPack.allSlices
          .filter((s) => s.date === date)
          .map((s) => ({ s: hmToMin(s.start)!, e: hmToMin(s.end)! }))
          .filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e))
          .sort((a, b) => a.s - b.s);
        let cursor = slotStart;
        for (const sl of slices) {
          if (sl.e <= slotStart || sl.s >= slotEnd) continue;
          const gapEnd = Math.min(Math.max(sl.s, slotStart), slotEnd);
          if (gapEnd - cursor >= 25) {
            out.push({
              title: "Study",
              category: "study",
              start_at: `${date}T${minToHm(cursor)}:00`,
              end_at: `${date}T${minToHm(gapEnd)}:00`,
              source: "study",
            });
          }
          cursor = Math.max(cursor, Math.min(sl.e, slotEnd));
        }
        if (slotEnd - cursor >= 25) {
          out.push({
            title: "Study",
            category: "study",
            start_at: `${date}T${minToHm(cursor)}:00`,
            end_at: `${date}T${minToHm(slotEnd)}:00`,
            source: "study",
          });
        }
      }
    } else {
      out.push(...slotDrafts);
    }
    return out;
  }, [previewPack, horizon, wakeHm, bedHm, liveStudyBlocks, pacingSlots, routines, proposal?.day_blocks]);

  useEffect(() => {
    onPreviewDraftChange?.(calendarDraft);
  }, [calendarDraft, onPreviewDraftChange]);

  useEffect(() => {
    onGeneratingChange?.(running || chatting);
  }, [running, chatting, onGeneratingChange]);

  useEffect(() => {
    return () => {
      onPreviewDraftChange?.([]);
      onGeneratingChange?.(false);
    };
  }, [onPreviewDraftChange, onGeneratingChange]);

  const applyAll = useCallback(async () => {
    const dayBlocks = proposal?.day_blocks ?? [];
    if (!assignments.length && !dayBlocks.length) {
      setError("Generate a plan first.");
      return;
    }
    setApplying(true);
    setError(null);
    setStatus(null);
    try {
      // Prefer full-day JSON when Gemini returned day_blocks (edit everything).
      if (dayBlocks.length) {
        // Replace, don't stack — repeated Apply was painting side-by-side duplicates.
        const dates = [
          ...new Set(
            dayBlocks
              .map((b) => String(b.date || "").slice(0, 10))
              .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
          ),
        ];
        for (const d of dates) {
          try {
            await clearPlannerDay(d);
          } catch (e) {
            console.debug("clear day before AI apply", d, e);
          }
        }
        let created = 0;
        const nextKeys = new Set<string>();
        for (const b of dayBlocks) {
          const key = `day|${b.date}|${b.start}|${b.end}|${b.title}`;
          if (nextKeys.has(key)) continue;
          const mins = b.minutes || blockMinutesSpan(b.start, b.end, b.overnight);
          if (mins < 5) continue;
          const cat = (b.category || "personal").toLowerCase();
          await createPlannerBlock({
            title: b.title || cat,
            category: cat,
            start_at: `${b.date}T${b.start}:00`,
            duration_minutes: mins,
          });
          nextKeys.add(key);
          created += 1;
        }
        setAppliedKeys(nextKeys);
        void markPlanGeminiApplied({
          assignments: assignments,
          proposal_id: proposal?.proposal_id,
        });
        onPlanBlocksChange?.();
        void refreshStudyCount(horizon);
        setAppliedForConfirm(created > 0);
        window.dispatchEvent(new Event(MORNING_UPDATED_EVENT));
        setStatus(
          `Applied ${created} day blocks — tap Confirm plan below to unlock SoftLand.`,
        );
        return;
      }

      const parents = new Set<number>();
      for (const a of assignments) {
        // Positive ids are real stamped study blocks; negative/null are pacing synthetics.
        if (typeof a.parent_block_id === "number" && a.parent_block_id > 0) {
          parents.add(a.parent_block_id);
        }
      }
      for (const id of parents) {
        try {
          await deletePlannerBlock(id);
        } catch (e) {
          // Parent may already be gone from a prior apply — continue
          console.debug("delete parent study block", id, e);
        }
      }

      let created = 0;
      const nextKeys = new Set(appliedKeys);
      const applied: GeminiAssignment[] = [];
      for (const a of assignments) {
        const key = `${a.date}|${a.start}|${a.task_id}`;
        if (nextKeys.has(key)) {
          applied.push(a);
          continue;
        }
        const cat = (a.category || "study").toLowerCase();
        const block = await createPlannerBlock({
          title: a.block_title || `${catBadgeLabel(cat, a.custom_type)} · ${a.title}`,
          category: cat,
          start_at: `${a.date}T${a.start}:00`,
          duration_minutes: a.minutes || minutesBetween(a.start, a.end),
        });
        nextKeys.add(key);
        created += 1;
        applied.push({ ...a, created_block_id: block?.id });
      }
      setAppliedKeys(nextKeys);
      void markPlanGeminiApplied({
        assignments: applied,
        proposal_id: proposal?.proposal_id,
      });
      // Keep proposal drafts until the next Generate/Clarify so the grid doesn't go blank;
      // preferDrafts will hide the overlapping saved copies we just wrote.
      onPlanBlocksChange?.();
      void refreshStudyCount(horizon);
      setAppliedForConfirm(created > 0);
      window.dispatchEvent(new Event(MORNING_UPDATED_EVENT));
      setStatus(
        created > 0
          ? `Applied ${created} slices — tap Confirm plan below to unlock SoftLand.`
          : `Nothing new to apply — calendar already has these slices. Tap Confirm if SoftLand is still locked.`,
      );
      if (created === 0) setAppliedForConfirm(true);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setApplying(false);
    }
  }, [
    assignments,
    appliedKeys,
    proposal?.proposal_id,
    proposal?.day_blocks,
    onPlanBlocksChange,
    onPreviewDraftChange,
    refreshStudyCount,
    horizon,
  ]);

  const canRun = goals.trim().length >= 10 && !running && !applying && !chatting;
  const canApply =
    (assignments.length > 0 || (proposal?.day_blocks?.length ?? 0) > 0) &&
    editsOpen &&
    !applying &&
    !running &&
    !chatting;
  const canChat =
    Boolean(proposal?.task_queue?.length || proposal?.day_blocks?.length) &&
    chatDraft.trim().length >= 2 &&
    !chatting &&
    !running &&
    !applying;
  const chatTurns = proposal?.chat ?? [];
  const missingSkeleton = studyCount === 0;

  return (
    <section className="plan-gemini gloss-panel flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/40">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/8 bg-black/25 px-3.5 py-2.5">
        <h4 className="flex items-center gap-2 text-sm font-semibold">
          <Sparkles size={14} className="text-violet-300" aria-hidden />
          Plan with Gemini
        </h4>
        {proposal ? (
          <span className="text-[10px] text-muted-foreground">
            {ago(proposal.generated_at)}
            {proposal.model ? ` · ${proposal.model}` : ""}
          </span>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 py-3">
        <div className="flex gap-2 rounded-xl border border-sky-400/20 bg-sky-500/[0.07] px-3 py-2 text-[11px] leading-snug text-sky-100/95">
          <Info size={14} className="mt-0.5 shrink-0 text-sky-300" aria-hidden />
          <p>
            Gemini has <strong className="font-medium text-sky-50">leeway</strong> — it can rewrite routines,
            invent custom blocks, and lay{" "}
            <strong className="font-medium text-sky-50">ordered study</strong> wake→bed from your goals.
            Manual stamps are only a starting sketch. SoftLand still follows each block&apos;s category and
            time after Apply.
          </p>
        </div>

        {missingSkeleton ? (
          <div className="rounded-xl border border-sky-400/20 bg-sky-500/[0.07] px-3 py-2.5 text-[11px] text-sky-50">
            <p className="leading-snug">
              No stamped study windows yet — Gemini will invent ordered study from wake/bed + study hours and
              your goals. Optional: seed a skeleton in Manual → Range first.
            </p>
            {onOpenManualRange ? (
              <button
                type="button"
                onClick={onOpenManualRange}
                className="mt-2 inline-flex items-center rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[10px] font-medium text-sky-50 hover:bg-sky-500/25"
              >
                Open Manual → Range
              </button>
            ) : null}
          </div>
        ) : studyCount != null ? (
          <p className="text-[10px] text-muted-foreground">
            {studyCount} study block{studyCount === 1 ? "" : "s"} in horizon — Gemini may keep, move, or replace
            them.
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-[11px] text-muted-foreground">
            Horizon (days)
            <input
              type="range"
              min={1}
              max={30}
              value={horizon}
              onChange={(e) => setHorizon(Number(e.target.value))}
              className="w-full accent-violet-500"
            />
            <span className="tabular-nums text-foreground">
              {horizon} day{horizon === 1 ? "" : "s"} (max 30)
            </span>
          </label>
          <label
            className={cn(
              "space-y-1 rounded-lg text-[11px] text-muted-foreground transition-[box-shadow,background-color]",
              running && "plan-ai-gen-row bg-violet-500/[0.06] px-2 py-1.5",
            )}
            aria-busy={running}
          >
            Study hours / day
            {running ? (
              <span className="ml-1 inline-flex items-center gap-1 text-[10px] font-medium text-violet-200">
                <Loader2 size={10} className="animate-spin" aria-hidden />
                packing…
              </span>
            ) : null}
            <input
              type="range"
              min={1}
              max={8}
              step={0.5}
              value={studyHours}
              onChange={(e) => setStudyHours(Number(e.target.value))}
              disabled={running}
              className="w-full accent-violet-500 disabled:opacity-60"
            />
            <span className="tabular-nums text-foreground">{studyHours} h pacing hint</span>
          </label>
        </div>

        <div className="space-y-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">Wake → Bed (awake window)</p>
            <p className="tabular-nums text-[10px] text-muted-foreground">
              {awakeHours}h awake · {sleepHours}h sleep
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium tabular-nums text-foreground">
            <span>
              <span className="text-[10px] font-normal text-muted-foreground">Wake </span>
              {fmtHm12(wakeHm)}
            </span>
            <span className="text-[10px] font-normal text-muted-foreground">purple = awake</span>
            <span>
              <span className="text-[10px] font-normal text-muted-foreground">Bed </span>
              {fmtHm12(bedHm)}
            </span>
          </div>
          <div className="relative pt-1">
            {/* Sleep (outside) vs awake (inside) hint under the track */}
            <div
              className="pointer-events-none absolute inset-x-0 top-[11px] h-2 overflow-hidden rounded-full bg-sky-900/50"
              aria-hidden
            >
              <div
                className="absolute inset-y-0 bg-violet-500/35"
                style={{
                  left: `${(wakeMin / SLIDER_MAX) * 100}%`,
                  width: `${((bedMin - wakeMin) / SLIDER_MAX) * 100}%`,
                }}
              />
            </div>
            <Slider
              min={0}
              max={SLIDER_MAX}
              step={STEP_MIN}
              minStepsBetweenThumbs={MIN_AWAKE / STEP_MIN}
              value={[snapMin(wakeMin), snapMin(bedMin)]}
              onValueChange={(vals) => {
                const n = normalizeWakeBed(minToHm(snapMin(vals[0])), minToHm(snapMin(vals[1])));
                setWakeHm(n.wake);
                setBedHm(n.bed);
              }}
              className="relative py-1 [&_[data-slot=slider-track]]:h-2 [&_[data-slot=slider-track]]:bg-transparent [&_[data-slot=slider-range]]:bg-violet-500 [&_[data-slot=slider-thumb]]:size-4 [&_[data-slot=slider-thumb]]:border-violet-200 [&_[data-slot=slider-thumb]]:bg-violet-100"
              aria-label="Wake and bed awake window"
            />
            <div className="mt-0.5 flex justify-between text-[9px] tabular-nums text-muted-foreground/70">
              <span>12 AM</span>
              <span>6 AM</span>
              <span>12 PM</span>
              <span>6 PM</span>
              <span>12 AM</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[10px] text-muted-foreground">
              Wake
              <input
                type="time"
                step={900}
                value={wakeHm}
                onChange={(e) => {
                  const n = normalizeWakeBed(e.target.value, bedHm);
                  setWakeHm(n.wake);
                  setBedHm(n.bed);
                }}
                className="w-full rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-xs text-foreground"
              />
            </label>
            <label className="space-y-1 text-[10px] text-muted-foreground">
              Bed
              <input
                type="time"
                step={900}
                value={bedHm}
                onChange={(e) => {
                  const n = normalizeWakeBed(wakeHm, e.target.value);
                  setWakeHm(n.wake);
                  setBedHm(n.bed);
                }}
                className="w-full rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-xs text-foreground"
              />
            </label>
          </div>
        </div>

        <div
          className={cn(
            "space-y-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 transition-[border-color,box-shadow]",
            running && "border-violet-400/35 shadow-[inset_0_0_0_1px_rgba(167,139,250,0.12)]",
          )}
          aria-busy={running}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              Routines
              {running ? (
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-violet-200">
                  <Loader2 size={10} className="animate-spin" aria-hidden />
                  packing…
                </span>
              ) : null}
            </p>
            <p className="text-[10px] text-muted-foreground">
              Checked ones dash onto Schedule preview →
            </p>
          </div>
          {routines.length ? (
            <ul className="max-h-40 space-y-1 overflow-y-auto overscroll-contain">
              {routines.map((r, i) => (
                <li
                  key={r.key}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border border-white/8 bg-black/25 px-2 py-1.5",
                    running &&
                      r.on &&
                      "plan-ai-gen-row border-violet-400/40 bg-violet-500/[0.08]",
                  )}
                  style={
                    running && r.on
                      ? { animationDelay: `${(i % 6) * 90}ms` }
                      : undefined
                  }
                >
                  <input
                    type="checkbox"
                    checked={r.on}
                    onChange={() =>
                      setRoutines((prev) =>
                        prev.map((x) => (x.key === r.key ? { ...x, on: !x.on } : x)),
                      )
                    }
                    className="accent-violet-500"
                    aria-label={`Include ${r.title}`}
                  />
                  <input
                    type="text"
                    value={r.title}
                    onChange={(e) =>
                      setRoutines((prev) =>
                        prev.map((x) => (x.key === r.key ? { ...x, title: e.target.value } : x)),
                      )
                    }
                    className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
                  />
                  <input
                    type="time"
                    value={r.start_time}
                    onChange={(e) =>
                      setRoutines((prev) =>
                        prev.map((x) => (x.key === r.key ? { ...x, start_time: e.target.value } : x)),
                      )
                    }
                    className="w-[5.5rem] rounded border border-white/10 bg-black/30 px-1 py-0.5 text-[10px] tabular-nums text-foreground"
                  />
                  <span className="text-[10px] text-muted-foreground">–</span>
                  <input
                    type="time"
                    value={r.end_time}
                    onChange={(e) =>
                      setRoutines((prev) =>
                        prev.map((x) => (x.key === r.key ? { ...x, end_time: e.target.value } : x)),
                      )
                    }
                    className="w-[5.5rem] rounded border border-white/10 bg-black/30 px-1 py-0.5 text-[10px] tabular-nums text-foreground"
                  />
                  {!r.fromDb ? (
                    <button
                      type="button"
                      onClick={() => setRoutines((prev) => prev.filter((x) => x.key !== r.key))}
                      className="text-muted-foreground hover:text-rose-300"
                      aria-label="Remove routine"
                    >
                      <Trash2 size={12} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              No saved routines yet — add a few here for the side calendar, or create them in Manual → Routines.
            </p>
          )}
          <button
            type="button"
            onClick={() =>
              setRoutines((prev) => [
                ...prev,
                {
                  key: `local-${Date.now()}`,
                  title: "New routine",
                  category: "personal",
                  start_time: "08:00",
                  end_time: "08:30",
                  on: true,
                },
              ])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] text-muted-foreground hover:text-foreground"
          >
            <Plus size={11} aria-hidden />
            Add routine
          </button>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="plan-gemini-goals" className="text-[11px] text-muted-foreground">
            Goals and topics (plain words). Gemini sizes the queue from your export history.
          </label>
          <textarea
            id="plan-gemini-goals"
            value={goals}
            onChange={(e) => {
              dirty.current = true;
              setGoals(e.target.value);
            }}
            rows={4}
            maxLength={6000}
            disabled={!loaded || running}
            placeholder={"e.g. Topic: proofs\nTopic: graphs\nFinish lab report (~6h)\nGym 3× / week"}
            className="w-full resize-y rounded-lg border border-white/10 bg-black/30 px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 disabled:opacity-60"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="max-w-[28rem] text-[10px] leading-snug text-muted-foreground/80">
              Sends goals plus day metrics, health, phone screen/spend, and pace aggregates — not page titles or
              receipts.
            </p>
            <button
              type="button"
              onClick={() => void run()}
              disabled={!canRun}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600/80 px-3 py-1.5 text-[11px] font-medium text-violet-50 hover:bg-violet-600 disabled:opacity-40"
            >
              {running ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Sparkles size={12} aria-hidden />}
              {running ? "Generating…" : proposal ? "Re-generate" : "Generate"}
            </button>
          </div>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-rose-400/25 bg-rose-500/[0.06] px-2.5 py-2 text-[11px] text-rose-200">
            {error}
          </p>
        ) : null}
        {status ? (
          <p className="rounded-lg border border-emerald-400/20 bg-emerald-500/[0.06] px-2.5 py-2 text-[11px] text-emerald-100">
            {status}
          </p>
        ) : null}

        {proposal ? (
          <div
            className={cn("space-y-3 transition-opacity", (running || chatting) && "opacity-60")}
            aria-busy={running || chatting}
          >
            <ol className="flex flex-wrap gap-1.5 text-[10px]">
              {(
                [
                  { n: 1, label: "Generate", done: true },
                  { n: 2, label: "Clarify", done: chatTurns.some((t) => t.role === "user") },
                  { n: 3, label: "Preview", done: assignments.length > 0 },
                  { n: 4, label: "Apply", done: appliedKeys.size > 0 },
                ] as const
              ).map((step) => (
                <li
                  key={step.n}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5",
                    step.done
                      ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-100"
                      : "border-white/10 bg-black/20 text-muted-foreground",
                  )}
                >
                  <span className="tabular-nums opacity-70">{step.n}</span>
                  {step.label}
                </li>
              ))}
            </ol>

            <div className="flex flex-wrap items-start gap-3">
              {typeof proposal.realism_score === "number" ? (
                <div
                  className={cn("shrink-0 rounded-lg border px-2.5 py-1.5 text-center", SCORE_TONE(proposal.realism_score))}
                >
                  <p className="text-xl font-semibold tabular-nums leading-none">{proposal.realism_score}</p>
                  <p className="mt-0.5 text-[9px] uppercase tracking-wider opacity-80">
                    realism{proposal.confidence ? ` · ${proposal.confidence}` : ""}
                  </p>
                </div>
              ) : null}
              {proposal.reality_check ? (
                <p className="min-w-0 flex-1 text-xs leading-relaxed text-foreground/90">{proposal.reality_check}</p>
              ) : null}
            </div>

            {proposal.task_queue?.length ? (
              <div className="space-y-1.5">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Task queue ({proposal.task_queue.length})
                </p>
                <ul className="space-y-1.5">
                  {proposal.task_queue.map((t) => (
                    <li
                      key={t.task_id}
                      className="rounded-lg border border-white/8 bg-black/25 px-2.5 py-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
                          {catBadgeLabel(t.category || "study", t.custom_type)}
                        </span>
                        <span className="shrink-0 rounded-md border border-white/10 bg-black/40 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">
                          {t.estimated_minutes} min
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-foreground">
                        <span className="text-muted-foreground">{t.task_id}</span>
                        <span className="text-muted-foreground/40"> — </span>
                        {t.title}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div
              className={cn(
                "space-y-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2.5",
                chatting && "border-violet-400/35",
              )}
              aria-busy={chatting}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-[11px] font-medium text-foreground/90">
                  <MessageSquare size={12} className="text-violet-300" aria-hidden />
                  Clarify with Gemini
                </p>
                <p className="text-[10px] text-muted-foreground">Edits the queue, then re-packs</p>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {QUICK_CLARIFY.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    disabled={chatting || running || applying}
                    onClick={() => void sendChatMessage(chip.message)}
                    className="rounded-full border border-violet-400/25 bg-violet-500/10 px-2.5 py-1 text-[10px] font-medium text-violet-100 hover:bg-violet-500/20 disabled:opacity-40"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {chatTurns.length ? (
                <ul className="max-h-44 space-y-1.5 overflow-y-auto overscroll-contain pr-0.5">
                  {chatTurns.map((turn, i) => (
                    <li
                      key={`${turn.role}-${i}`}
                      className={cn(
                        "rounded-lg px-2.5 py-1.5 text-[11px] leading-snug",
                        turn.role === "user"
                          ? "ml-4 bg-violet-500/15 text-violet-50"
                          : "mr-4 border border-white/8 bg-black/30 text-foreground/90",
                      )}
                    >
                      <span className="mb-0.5 block text-[9px] uppercase tracking-wider text-muted-foreground">
                        {turn.role === "user" ? "You" : "Gemini"}
                      </span>
                      {turn.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Tap a chip, or type your own note. If chat says not found, restart{" "}
                  <span className="font-medium text-foreground/80">start_phone_hub.bat</span>.
                </p>
              )}

              {proposal.questions?.length ? (
                <div className="space-y-1">
                  <p className="text-[10px] text-muted-foreground">Gemini is asking</p>
                  <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
                    {proposal.questions.slice(0, 3).map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex items-end gap-2">
                <textarea
                  value={chatDraft}
                  onChange={(e) => setChatDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendChat();
                    }
                  }}
                  rows={2}
                  maxLength={2000}
                  disabled={chatting || running || applying}
                  placeholder="e.g. Q12–Q20 are case numbers, ~40 min each, today only…"
                  className="min-h-[2.5rem] min-w-0 flex-1 resize-y rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 disabled:opacity-60"
                  aria-label="Clarify plan with Gemini"
                />
                <button
                  type="button"
                  onClick={() => void sendChat()}
                  disabled={!canChat}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-violet-600/80 px-2.5 text-[11px] font-medium text-violet-50 hover:bg-violet-600 disabled:opacity-40"
                >
                  {chatting ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Send size={12} aria-hidden />}
                  Send
                </button>
              </div>
            </div>

            {byDay.length ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                    Calendar slices ({assignments.length})
                  </p>
                  {onOpenCalendar ? (
                    <button
                      type="button"
                      onClick={onOpenCalendar}
                      className="text-[10px] text-muted-foreground hover:text-foreground"
                    >
                      Open calendar
                    </button>
                  ) : null}
                </div>
                {!editsOpen ? (
                  <p className="text-[10px] text-amber-200/90">
                    Today&apos;s plan is confirmed — calendar writes stay locked until a free day.
                  </p>
                ) : null}
                <ul className="space-y-2">
                  {byDay.map(([date, items]) => (
                    <li key={date} className="rounded-lg border border-white/8 bg-black/20 px-2.5 py-1.5">
                      <p className="mb-1 text-[10px] font-medium text-muted-foreground">{dayLabel(date)}</p>
                      <ul className="space-y-1">
                        {items.map((a) => {
                          const key = `${a.date}|${a.start}|${a.task_id}`;
                          const done = appliedKeys.has(key);
                          return (
                            <li key={key} className="flex items-center justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <p className="truncate">{a.block_title}</p>
                                <p className="text-[10px] tabular-nums text-muted-foreground">
                                  {a.start}–{a.end}
                                  <span className="text-muted-foreground/40"> · </span>
                                  {a.minutes} min
                                  <span className="text-muted-foreground/40"> · </span>
                                  {a.category || "study"}
                                </p>
                              </div>
                              {done ? <Check size={12} className="shrink-0 text-emerald-300" aria-hidden /> : null}
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="rounded-lg border border-amber-400/20 bg-amber-500/[0.06] px-2.5 py-2 text-[11px] text-amber-100">
                No slices packed yet — tap a clarify chip or raise study hours / stamp Manual → Range.
              </p>
            )}

            <div className="sticky bottom-0 z-10 -mx-1 space-y-2 rounded-xl border border-emerald-400/25 bg-emerald-950/80 px-3 py-2.5 backdrop-blur">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[10px] text-emerald-100/80">
                  1 · Apply writes the calendar · 2 · Confirm unlocks SoftLand (same gate as Manual)
                </p>
                <button
                  type="button"
                  onClick={() => void applyAll()}
                  disabled={!canApply}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-[11px] font-medium text-emerald-50 hover:bg-emerald-500/30 disabled:opacity-40"
                >
                  {applying ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <CalendarPlus size={12} aria-hidden />}
                  Apply to calendar
                </button>
              </div>
              {isFocusDesktopShell() ? (
                <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-2">
                  <p className="mb-2 text-[10px] leading-snug text-amber-100/90">
                    SoftLand stays locked until Confirm — Apply alone does not lift the hard gate.
                  </p>
                  <ConfirmPlanButton
                    size="block"
                    requirePlannedMinutes={!appliedForConfirm}
                    onDone={() => {
                      setStatus("Plan confirmed — SoftLand + Arm on for the day.");
                      setAppliedForConfirm(false);
                      onPlanBlocksChange?.();
                    }}
                  />
                </div>
              ) : null}
            </div>

            {(proposal.block_suggestions?.length || proposal.rule_suggestions?.length) ? (
              <div className="rounded-lg border border-white/8 bg-black/15">
                <button
                  type="button"
                  onClick={() => setShowSuggestions((v) => !v)}
                  aria-expanded={showSuggestions}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <span>Optional rule ideas (you apply in Settings)</span>
                  {showSuggestions ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
                </button>
                {showSuggestions ? (
                  <ul className="space-y-1.5 border-t border-white/8 px-2.5 py-2 text-[11px]">
                    {proposal.block_suggestions?.map((s, i) => (
                      <li key={`b-${i}`}>
                        <span className="font-medium">
                          {s.action} {s.target}
                        </span>
                        <span className="text-muted-foreground"> · {s.reason}</span>
                      </li>
                    ))}
                    {proposal.rule_suggestions?.map((s, i) => (
                      <li key={`r-${i}`}>
                        <span className="font-medium">{s.rule}</span>
                        <span className="text-muted-foreground">
                          {" "}
                          {s.current} → {s.suggested} · {s.reason}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : loaded ? (
          <p className="text-[11px] text-muted-foreground">
            Add topics, set wake/bed + study hours, then Generate. Clarify if needed, preview dashed blocks, then
            Apply.
          </p>
        ) : null}
      </div>
    </section>
  );
}

export default PlanGeminiPanel;
