const LEARNING_API_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE ||
  "http://127.0.0.1:8000";

export function learningApiUrl(path: string): string {
  return `${LEARNING_API_BASE.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

export interface LearnProvider {
  id: string;
  label: string;
  configured: boolean;
  default_model: string;
}

export interface LearnSessionSummary {
  id: string;
  title: string;
  topic: string;
  phase: "probe" | "teach" | "practice";
  provider: string;
  model: string;
  turn_count: number;
  side_count: number;
  has_plan: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface LearnTurn {
  id: string;
  role: "user" | "assistant";
  phase: string;
  content: string;
  think_out_loud?: string;
  confidence?: number | null;
  calibration?: string | null;
  actions?: Array<Record<string, unknown>>;
  tool_results?: Array<{ name: string; result: Record<string, unknown> }>;
  ts?: string;
}

export interface SideThread {
  id: string;
  selected_text: string;
  question: string;
  answer: string;
  ts?: string;
}

export interface ActiveProblem {
  prompt: string;
  expected_answer: string;
  solution_steps?: string;
  revealed?: boolean;
  topic?: string;
  hint?: string;
  use_canvas?: boolean;
}

export interface ActiveCheck {
  id: string;
  mode: "mcq" | "recall";
  concept?: string;
  question: string;
  options?: string[];
  correct_index?: number;
  reference_answer?: string;
  why?: string;
  answered?: boolean;
}

export interface CalibrationStats {
  total_rated: number;
  overconfident_misses: number;
  underconfident_hits: number;
  well_calibrated: number;
}

export interface LearnSessionRecord {
  id: string;
  title: string;
  topic: string;
  phase: "probe" | "teach" | "practice";
  provider: string;
  model: string;
  plan_mermaid: string;
  plan_steps: string[];
  active_problem: ActiveProblem | null;
  active_check?: ActiveCheck | null;
  calibration_stats?: CalibrationStats;
  scope_folder?: string;
  attached_notes: string[];
  attached_files: string[];
  generated_notes: string[];
  turns: LearnTurn[];
  side_threads: SideThread[];
  created_at?: string;
  updated_at?: string;
}

export interface GraphProposition {
  id: string;
  statement: string;
  topic: string;
  status: "probed" | "taught" | "mastered" | "gap";
  confidence: number;
  mastery: number;
  source_session_id?: string | null;
  source_note?: string | null;
  source_kind?: string | null;
  updated_at?: string;
}

export interface GraphChain {
  id: string;
  premises: string[];
  claim_id: string;
  explanation: string;
}

export interface KnowledgeGraphResponse {
  propositions: GraphProposition[];
  chains: GraphChain[];
  total_propositions: number;
  total_chains: number;
  status_counts?: { gap: number; probed: number; taught: number; mastered: number };
}

export interface GraphMapResponse {
  nodes: Array<{ id: string; label: string; status: string }>;
  edges: Array<{ from: string; to: string }>;
  total_chains: number;
}

export interface ConstellationNode {
  id: string;
  label: string;
  full_label: string;
  kind: "note" | "concept" | "topic";
  source?: "Note" | "PDF";
  cluster: string;
  rel_path?: string;
  updated_at?: string;
  degree: number;
  status?: string;
  prev_ids?: string[];
  next_ids?: string[];
  preview?: string[];
}

export interface ConstellationEdge {
  source: string;
  target: string;
  kind: "concept" | "heading" | "sequence" | "similar";
  weight?: number;
  shared_terms?: string[];
}

export interface ConstellationNoteRow {
  id: string;
  title: string;
  rel_path: string;
  folder: string;
  source: "Note" | "PDF";
  concepts: string[];
  headings_count: number;
  connections: number;
  updated_at: string;
}

export interface ConstellationResponse {
  nodes: ConstellationNode[];
  edges: ConstellationEdge[];
  clusters: string[];
  notes_table: ConstellationNoteRow[];
  recommended_next?: {
    id: string;
    label: string;
    full_label: string;
    rel_path?: string;
    reason: string;
  } | null;
}

export interface GraphIndexAllResult {
  notes_scanned: number;
  note_propositions_added: number;
  cards_scanned: number;
  card_propositions_added: number;
  math_questions_scanned: number;
  math_propositions_added: number;
  chains_added: number;
  total_propositions: number;
  total_chains: number;
}

export interface NoteTreeNode {
  name: string;
  path: string;
  type: "dir" | "file";
  children?: NoteTreeNode[];
}

export interface CanvasVerifyResult {
  correct: boolean;
  recognized: string;
  expected: string;
  engine: string;
  detail: string;
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(learningApiUrl(path), {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers || {}),
      },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new Error(
      `Learning Service isn't reachable at ${LEARNING_API_BASE}. Start it with scripts\\run\\start_learning_service.bat, then Retry.`,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(text || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const learnHarnessApi = {
  health: () => reqJson<{ status: string }>("/health"),
  providers: () =>
    reqJson<{ providers: LearnProvider[]; active: { provider: string; model: string } }>(
      "/api/learn/providers",
    ),
  listSessions: () => reqJson<{ sessions: LearnSessionSummary[] }>("/api/learn/sessions"),
  getSession: (id: string) => reqJson<LearnSessionRecord>(`/api/learn/sessions/${id}`),
  createSession: (body: {
    topic: string;
    title?: string;
    phase?: string;
    provider?: string;
    model?: string;
    attached_notes?: string[];
    attached_files?: string[];
    scope_folder?: string;
  }) =>
    reqJson<LearnSessionRecord>("/api/learn/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  patchSession: (
    id: string,
    body: Partial<{
      title: string;
      phase: "probe" | "teach" | "practice";
      provider: string;
      model: string;
      attached_notes: string[];
      attached_files: string[];
    }>,
  ) =>
    reqJson<LearnSessionRecord>(`/api/learn/sessions/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteSession: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/learn/sessions/${id}`, { method: "DELETE" }),
  exportSession: (id: string) =>
    reqJson<{ filename: string; markdown: string }>(`/api/learn/sessions/${id}/export`),
  notesTree: () => reqJson<{ tree: NoteTreeNode[] }>("/api/learn/notes/tree"),
  noteFolders: () =>
    reqJson<{ folders: Array<{ path: string; name: string; depth: number; notes: number }> }>(
      "/api/learn/notes/folders",
    ),
  sideChat: (id: string, selected_text: string, question: string) =>
    reqJson<SideThread>(`/api/learn/sessions/${id}/side-chat`, {
      method: "POST",
      body: JSON.stringify({ selected_text, question }),
    }),
  verifyCanvas: (
    id: string,
    body: {
      expected_answer: string;
      user_answer?: string;
      canvas_image?: string;
      paths_json?: string;
    },
  ) =>
    reqJson<CanvasVerifyResult>(`/api/learn/sessions/${id}/verify-canvas`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getGraph: (params?: {
    q?: string;
    topic?: string;
    status?: string;
    source_kind?: string;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set("q", params.q);
    if (params?.topic) sp.set("topic", params.topic);
    if (params?.status) sp.set("status", params.status);
    if (params?.source_kind) sp.set("source_kind", params.source_kind);
    if (params?.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return reqJson<KnowledgeGraphResponse>(`/api/learn/graph${qs ? `?${qs}` : ""}`);
  },
  graphMap: (limit = 25) =>
    reqJson<GraphMapResponse>(`/api/learn/graph/map?limit=${limit}`),
  graphConstellation: () =>
    reqJson<ConstellationResponse>("/api/learn/graph/constellation"),
  indexAllToGraph: () =>
    reqJson<GraphIndexAllResult>("/api/learn/graph/index-all", { method: "POST" }),
  upsertProposition: (body: {
    statement: string;
    topic?: string;
    status?: string;
    confidence?: number;
    mastery?: number;
  }) =>
    reqJson<GraphProposition>("/api/learn/graph/proposition", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteProposition: (propId: string) =>
    reqJson<{ ok: boolean }>(`/api/learn/graph/proposition/${propId}`, { method: "DELETE" }),
  importNoteToGraph: (path: string, topic?: string) =>
    reqJson<{ note: string; topic: string; propositions_imported: number; chains_added: number }>(
      "/api/learn/graph/import-note",
      { method: "POST", body: JSON.stringify({ path, topic }) },
    ),
};

export interface StreamTurnCallbacks {
  onDelta: (text: string) => void;
  onAction?: (action: Record<string, unknown>) => void;
  onToolResult?: (tr: { name: string; result: Record<string, unknown> }) => void;
  onDone?: (payload: {
    turn: LearnTurn;
    phase: "probe" | "teach" | "practice";
    plan_mermaid: string;
    plan_steps: string[];
    active_problem: ActiveProblem | null;
    active_check?: ActiveCheck | null;
    calibration_stats?: CalibrationStats;
    generated_notes: string[];
  }) => void;
  onError?: (detail: string) => void;
}

export async function streamLearnTurn(
  sessionId: string,
  body: {
    message: string;
    think_out_loud?: string;
    confidence?: number | null;
    calibration?: string | null;
    check_answered?: boolean;
    provider?: string;
    model?: string;
  },
  callbacks: StreamTurnCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(learningApiUrl(`/api/learn/sessions/${sessionId}/turn`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    callbacks.onError?.(errText);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      let eventName = "message";
      let dataStr = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      try {
        const parsed = JSON.parse(dataStr);
        if (eventName === "delta" && typeof parsed.text === "string") {
          callbacks.onDelta(parsed.text);
        } else if (eventName === "action") {
          callbacks.onAction?.(parsed);
        } else if (eventName === "tool_result") {
          callbacks.onToolResult?.(parsed);
        } else if (eventName === "turn_done") {
          callbacks.onDone?.(parsed);
        } else if (eventName === "error") {
          callbacks.onError?.(parsed.detail || "Stream error");
        }
      } catch {
        // ignore malformed frame
      }
    }
  }
}
