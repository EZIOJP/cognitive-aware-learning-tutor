/**
 * Plan-phase Gemini advisor (PC hub, loopback only).
 * Gemini edits full-day JSON blocks (sleep, food, study, …) and may size a task_queue.
 * Nothing writes the calendar until Apply on the Plan AI surface.
 */

const HUB_BASE = "http://127.0.0.1:8767";
const HUB_KEY = "calt-local-wearables";
const RUN_TIMEOUT_MS = 120_000;

export type GeminiProposedBlock = {
  date: string;
  start: string;
  end: string;
  title: string;
  category: string;
  task_id?: string;
  parent_block_id?: number | null;
};

export type GeminiTaskCategory =
  | "study"
  | "break"
  | "personal"
  | "food"
  | "spiritual"
  | "exercise"
  | "commute"
  | "review"
  | "reading"
  | "lecture"
  | string;

export type GeminiTaskItem = {
  task_id: string;
  title: string;
  estimated_minutes: number;
  priority: number;
  category?: GeminiTaskCategory;
  /** Freeform type when Gemini invents a custom block kind (errands, calls, …). */
  custom_type?: string | null;
};

export type GeminiAssignment = {
  task_id: string;
  title: string;
  date: string;
  parent_block_id?: number | null;
  slot_index?: number;
  parent_slot_start?: string;
  parent_slot_end?: string;
  start: string;
  end: string;
  minutes: number;
  category: string;
  custom_type?: string | null;
  block_title: string;
  created_block_id?: number;
};

export type GeminiAssignSummary = {
  topics: number;
  slices: number;
  days_with_work: number;
  spilled_topics: number;
  spilled_titles?: string[];
  day_cap_minutes?: number;
  study_blocks_used?: number;
  by_category?: Record<string, number>;
};

export type GeminiStudyBlockInput = {
  id: number;
  date: string;
  start: string;
  end: string;
  title?: string;
  category?: string;
};

/** Full-day schedule JSON. Overnight sleep uses date + end_date (bed night → wake morning). */
export type GeminiDayBlock = {
  id?: string | number | null;
  /** Start calendar date (YYYY-MM-DD). For sleep = evening/bed date. */
  date: string;
  /** End calendar date when the block crosses midnight (required for sleep). */
  end_date?: string;
  start: string;
  end: string;
  title: string;
  category: string;
  custom_type?: string | null;
  overnight?: boolean;
  minutes?: number;
};

export type GeminiChatTurn = {
  role: "user" | "assistant";
  text: string;
};

export type GeminiPlanProposal = {
  generated_at: string;
  study_hours_per_day?: number | null;
  wake_hm?: string;
  bedtime_hm?: string;
  applied?: boolean;
  model?: string;
  proposal_id?: string;
  horizon_days?: number;
  realism_score?: number;
  confidence?: "low" | "medium" | "high";
  reality_check?: string;
  note?: string;
  study_blocks_in_range?: number;
  /** Full schedule Gemini edited — preferred for calendar drafts + Apply. */
  day_blocks?: GeminiDayBlock[];
  task_queue?: GeminiTaskItem[];
  assignments?: GeminiAssignment[];
  assign_summary?: GeminiAssignSummary;
  proposed_blocks?: GeminiProposedBlock[];
  weekly_tasks?: { title: string; minutes_per_day: number; days_per_week: number }[];
  block_suggestions?: { target: string; action: string; reason: string }[];
  rule_suggestions?: { rule: string; current: string; suggested: string; reason: string }[];
  questions?: string[];
  /** Clarify / refine transcript after Generate. */
  chat?: GeminiChatTurn[];
  /** @deprecated skeleton invent removed; Manual stamps shape */
  day_skeleton?: unknown;
};

export type PlanGeminiState = {
  goals: string;
  proposal: GeminiPlanProposal | null;
};

export type RunPlanGeminiOpts = {
  local_only?: boolean;
  goals: string;
  days?: number;
  wake_hm?: string;
  bedtime_hm?: string;
  study_hours_per_day?: number;
  study_blocks?: GeminiStudyBlockInput[];
  day_blocks?: GeminiDayBlock[];
};

const HUB_DOWN =
  "Can't reach the CALT hub on 127.0.0.1:8767. Start scripts\\run\\start_phone_hub.bat, then try again.";

async function hubJson(path: string, init: RequestInit, timeoutMs: number): Promise<PlanGeminiState> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${HUB_BASE}${path}`, {
      ...init,
      signal: ctl.signal,
      headers: { "X-CALT-Wearable-Key": HUB_KEY, "Content-Type": "application/json" },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      throw new Error("Gemini took too long. Try again in a moment.");
    }
    throw new Error(HUB_DOWN);
  } finally {
    window.clearTimeout(timer);
  }
  let data: { ok?: boolean; detail?: string; goals?: string; proposal?: GeminiPlanProposal | null } = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || data.ok === false) {
    const detail = (data.detail || "").trim();
    if (res.status === 404 || /^not found$/i.test(detail)) {
      throw new Error(
        "Plan hub is missing this route (often an old hub). Restart scripts\\run\\start_phone_hub.bat, then try again.",
      );
    }
    throw new Error(detail || `Plan advisor failed (${res.status})`);
  }
  return { goals: data.goals ?? "", proposal: data.proposal ?? null };
}

export function fetchPlanGemini(): Promise<PlanGeminiState> {
  return hubJson("/api/plan/gemini", { method: "GET" }, 6_000);
}

export function runPlanGemini(opts: RunPlanGeminiOpts | string, days = 14): Promise<PlanGeminiState> {
  const body =
    typeof opts === "string"
      ? { goals: opts, days }
      : {
          goals: opts.goals,
          local_only: opts.local_only,
          days: opts.days ?? 14,
          wake_hm: opts.wake_hm,
          bedtime_hm: opts.bedtime_hm,
          study_hours_per_day: opts.study_hours_per_day,
          study_blocks: opts.study_blocks,
          day_blocks: opts.day_blocks,
        };
  return hubJson("/api/plan/gemini", { method: "POST", body: JSON.stringify(body) }, RUN_TIMEOUT_MS);
}

export type ChatPlanGeminiOpts = {
  message: string;
  days?: number;
  wake_hm?: string;
  bedtime_hm?: string;
  study_hours_per_day?: number;
  study_blocks?: GeminiStudyBlockInput[];
  day_blocks?: GeminiDayBlock[];
};

/** Clarify / revise the latest proposal (full day_blocks + task queue). */
export function chatPlanGemini(opts: ChatPlanGeminiOpts): Promise<PlanGeminiState> {
  return hubJson(
    "/api/plan/gemini/chat",
    {
      method: "POST",
      body: JSON.stringify({
        message: opts.message,
        days: opts.days,
        wake_hm: opts.wake_hm,
        bedtime_hm: opts.bedtime_hm,
        study_hours_per_day: opts.study_hours_per_day,
        study_blocks: opts.study_blocks,
        day_blocks: opts.day_blocks,
      }),
    },
    RUN_TIMEOUT_MS,
  );
}

export async function markPlanGeminiApplied(payload: {
  assignments: GeminiAssignment[];
  proposal_id?: string;
}): Promise<void> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), 8_000);
  try {
    const res = await fetch(`${HUB_BASE}/api/plan/gemini/applied`, {
      method: "POST",
      signal: ctl.signal,
      headers: { "X-CALT-Wearable-Key": HUB_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      /* non-fatal — calendar already written */
      console.debug("plan gemini applied mirror", res.status);
    }
  } catch (e) {
    console.debug("plan gemini applied mirror", e);
  } finally {
    window.clearTimeout(timer);
  }
}
