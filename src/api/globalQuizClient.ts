import { getVocabToken } from "./vocabClient";
import { resolveApiUrl } from "../utils/resolveBackendUrl";
import type {
  CodeDrill,
  DueReviewItem,
  GlobalQuizAnswerResult,
  GlobalQuizQuestion,
  MathCoreCoverage,
  QuizBacklog,
  QuizDeckSummary,
  QuizDomain,
  QuizQuestion,
  QuizSessionSummary,
} from "../features/quiz/types";

export class QuizApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail || `HTTP ${status}`);
    this.name = "QuizApiError";
    this.status = status;
    this.detail = detail || `HTTP ${status}`;
  }
}

function detailFromBody(data: unknown, status: number): string {
  if (data && typeof data === "object" && "detail" in data) {
    const d = (data as { detail?: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) return d.map((x) => JSON.stringify(x)).join("; ");
    if (d != null) return String(d);
  }
  return `HTTP ${status}`;
}

async function quizRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  if (!(init?.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const token = getVocabToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${resolveApiUrl()}/api/quiz${path}`, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new QuizApiError(res.status, detailFromBody(data, res.status));
  return data as T;
}

export async function fetchQuizBacklog(): Promise<QuizBacklog> {
  return quizRequest("/backlog");
}

export async function fetchQuizDecks(): Promise<{ decks: QuizDeckSummary[] }> {
  return quizRequest("/decks");
}

export async function saveQuizDeck(payload: {
  title: string;
  topic?: string;
  domain?: string;
  items: Array<Record<string, unknown>>;
  time_limit_sec?: number;
  deck_id?: number;
}): Promise<{ id: number; title: string; item_count: number; cards_seeded: number }> {
  return quizRequest("/decks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function deleteQuizDeck(deckId: number): Promise<void> {
  await quizRequest(`/decks/${deckId}`, { method: "DELETE" });
}

export async function clearReviewCards(domain?: string): Promise<{ deleted: number }> {
  const q = domain ? `?domain=${encodeURIComponent(domain)}` : "";
  return quizRequest(`/review-cards${q}`, { method: "DELETE" });
}

export async function fetchRecentQuizResults(limit = 8): Promise<{
  results: Array<{
    session_id: string;
    domain: string;
    correct: number;
    total: number;
    accuracy_pct: number;
    completed_at?: string;
  }>;
}> {
  return quizRequest(`/results/recent?limit=${limit}`);
}

export async function startGlobalQuiz(
  domain: QuizDomain,
  config: Record<string, unknown>
): Promise<{ session_id: string; domain: string; question: GlobalQuizQuestion; card_count?: number }> {
  return quizRequest("/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain, config }),
  });
}

export async function startDeckQuiz(deckId: number): Promise<{
  session_id: string;
  domain: string;
  question: GlobalQuizQuestion;
}> {
  return startGlobalQuiz("deck", { deck_id: deckId });
}

export async function submitGlobalQuizAnswer(
  sessionId: string,
  payload: { item_id: string; response: string; time_taken_ms?: number }
): Promise<GlobalQuizAnswerResult> {
  return quizRequest(`/${sessionId}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      item_id: payload.item_id,
      response: payload.response,
      time_taken_ms: payload.time_taken_ms ?? 0,
    }),
  });
}

export async function completeGlobalQuiz(sessionId: string): Promise<QuizSessionSummary & { complete: boolean }> {
  return quizRequest(`/${sessionId}/complete`, { method: "POST" });
}

/** Append another Math Core drill chunk after a short set. */
export async function keepGoingGlobalQuiz(sessionId: string): Promise<{
  session_id: string;
  domain: string;
  question: GlobalQuizQuestion | null;
  coverage?: MathCoreCoverage;
  can_keep_going?: boolean;
}> {
  return quizRequest(`/${sessionId}/keep-going`, { method: "POST" });
}

export async function fetchGlobalQuizQuestion(
  sessionId: string
): Promise<{ question: GlobalQuizQuestion | null }> {
  return quizRequest(`/${sessionId}/question`);
}

export async function fetchDueReview(limit = 40): Promise<{ items: DueReviewItem[]; count: number }> {
  return quizRequest(`/review/due?limit=${limit}`);
}

export type ContentTopicSummary = {
  kind: string;
  topic_id: string;
  title: string;
  stage: string;
  track: string;
  path: string[];
  note_topic_ids: string[];
  description: string;
  question_count: number | null;
  source_file?: string;
  bank?: "curated" | "generator" | string;
  gen_id?: number;
};

export type GeneratorRecipeSummary = ContentTopicSummary & {
  gen_id: number;
  name?: string;
  subject?: string;
  source?: string;
};

export async function fetchContentCatalog(opts?: {
  kind?: string;
  track?: string;
  note_topic_id?: string;
}): Promise<{
  topics: ContentTopicSummary[];
  generators?: GeneratorRecipeSummary[];
  generator_count?: number;
  db_question_count?: number;
  hybrid?: boolean;
  kinds: Record<string, number>;
  topic_count: number;
  question_count: number;
  errors: Array<{ file?: string; error?: string }>;
  generator_error?: string | null;
}> {
  const q = new URLSearchParams();
  if (opts?.kind) q.set("kind", opts.kind);
  if (opts?.track) q.set("track", opts.track);
  if (opts?.note_topic_id) q.set("note_topic_id", opts.note_topic_id);
  const suffix = q.toString() ? `?${q}` : "";
  return quizRequest(`/content/catalog${suffix}`);
}

export async function fetchMathCurriculum(): Promise<{
  name?: string;
  levels: Array<{
    id: string;
    title: string;
    steps: Array<{
      order: number;
      note_topic_id: string;
      title: string;
      prefer_topic_ids: string[];
      optional?: boolean;
      notes_first?: boolean;
    }>;
  }>;
}> {
  return quizRequest("/content/curriculum");
}

export async function importContentBank(opts?: {
  kind?: string;
  topic_id?: string;
}): Promise<{ topics: number; cards_seeded: number; questions: number }> {
  const q = new URLSearchParams();
  if (opts?.kind) q.set("kind", opts.kind);
  if (opts?.topic_id) q.set("topic_id", opts.topic_id);
  const suffix = q.toString() ? `?${q}` : "";
  return quizRequest(`/content/import${suffix}`, { method: "POST" });
}

export async function syncContentBankToDb(kind = "math"): Promise<{
  inserted: number;
  updated: number;
  skipped: number;
  total_in_bank: number;
}> {
  return quizRequest(`/content/sync-db?kind=${encodeURIComponent(kind)}`, { method: "POST" });
}

export function buildStudyQuizConfig(
  questions: QuizQuestion[],
  drills: CodeDrill[],
  notePath?: string,
  topic?: string,
  opts?: { time_limit_sec?: number; per_question_sec?: number }
): Record<string, unknown> {
  return {
    questions,
    drills,
    note_path: notePath ?? "",
    topic: topic ?? "",
    time_limit_sec: opts?.time_limit_sec,
    per_question_sec: opts?.per_question_sec,
  };
}

export function buildMathQuizConfig(
  topic: string,
  opts?: { time_limit_sec?: number; count?: number; node_id?: string; per_question_sec?: number }
): Record<string, unknown> {
  return {
    topic,
    count: opts?.count ?? 5,
    node_id: opts?.node_id,
    time_limit_sec: opts?.time_limit_sec,
    per_question_sec: opts?.per_question_sec,
  };
}

export type StudyLoopTag = {
  id: string;
  kind?: string;
  group?: string;
  folder?: string;
  folder_label?: string;
  folder_rank?: number;
  label?: string;
  question_count?: number;
  vocab_count?: number;
  has_read_card?: boolean;
  note_paths?: string[];
  file_order?: string;
  due_count?: number;
  pillar_weight?: number;
  [key: string]: unknown;
};

export type StudyLoopReadCard = {
  card_id: string;
  tag?: string;
  title?: string;
  body_markdown?: string;
  heading_markdown?: string;
  note_path?: string;
  mtime?: number;
  source?: string;
  char_count?: number;
  [key: string]: unknown;
};

export async function fetchStudyLoopTags(opts?: { q?: string; kind?: string }) {
  const qs = new URLSearchParams();
  if (opts?.q) qs.set("q", opts.q);
  if (opts?.kind) qs.set("kind", opts.kind);
  const q = qs.toString();
  return quizRequest<{ tags: StudyLoopTag[]; count?: number }>(`/study-loop/tags${q ? `?${q}` : ""}`, {
    signal: AbortSignal.timeout(20_000),
  });
}

export async function fetchStudyLoopReadCards(tag: string) {
  return quizRequest<{ items: StudyLoopReadCard[]; count: number }>(
    `/study-loop/read-cards?tag=${encodeURIComponent(tag)}`
  );
}

export async function patchStudyLoopReadCard(
  cardId: string,
  body: { body_markdown: string; title?: string; expected_mtime?: number }
) {
  return quizRequest<StudyLoopReadCard>(`/study-loop/read-cards/${encodeURIComponent(cardId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function fetchStudyLoopToday() {
  return quizRequest<{
    day: string;
    tags: string[];
    mode: string;
    state: string;
    current_step: number;
    current_tag: string | null;
    empty_reason?: string | null;
    stub_flags?: Record<string, boolean>;
    has_mathcore?: boolean;
    steps?: Array<Record<string, unknown>>;
  }>("/study-loop/today");
}

export async function startStudyLoopToday(markRead = false) {
  return quizRequest<{
    day: string;
    tags: string[];
    mode: string;
    state: string;
    current_step: number;
    current_tag: string | null;
    loop_session_id?: string;
    loop_session_ids?: string[];
    read_completed?: boolean;
    read_cards?: StudyLoopReadCard[];
    unread_tags?: string[];
    steps?: Array<{ tag?: string; kind?: string; label?: string }>;
    step_kind?: string;
    step_label?: string;
    practice_target?: number;
    encourage_more?: boolean;
    difficulty_level?: string | null;
    quiz?: { session_id?: string; domain?: string; question?: GlobalQuizQuestion };
  }>("/study-loop/today/start", {
    method: "POST",
    body: JSON.stringify({ mark_read: markRead }),
  });
}

export async function createStudyLoopSession(tag: string) {
  return quizRequest<{
    session_id: string;
    read_completed: boolean;
    tag: string;
    read_card_ids?: string[];
  }>(`/study-loop/sessions`, { method: "POST", body: JSON.stringify({ tag }) });
}

export async function markStudyLoopRead(sessionId: string) {
  return quizRequest(`/study-loop/sessions/${encodeURIComponent(sessionId)}/mark-read`, {
    method: "POST",
  });
}

export async function startStudyLoopPractice(sessionId: string, count = 5) {
  const raw = await quizRequest<{
    session_id: string;
    practice_quiz_session_id?: string | null;
    domain?: string;
    quiz?: { session_id?: string; domain?: string; question?: GlobalQuizQuestion };
    question?: GlobalQuizQuestion;
  }>(`/study-loop/sessions/${encodeURIComponent(sessionId)}/start-practice`, {
    method: "POST",
    body: JSON.stringify({ count }),
  });
  // Prefer quiz engine ids only — never fall back to the Study Loop UUID.
  const quizSessionId = String(
    raw.practice_quiz_session_id || raw.quiz?.session_id || ""
  ).trim();
  if (!quizSessionId) {
    throw new Error("Practice started but no quiz session was returned.");
  }
  return {
    session_id: quizSessionId,
    loop_session_id: raw.session_id,
    domain: String(raw.domain || raw.quiz?.domain || ""),
    question: (raw.quiz?.question ?? raw.question) as GlobalQuizQuestion | undefined,
  };
}

export async function fetchStudyLoopQuestions(opts?: { tag?: string; kind?: string }) {
  const qs = new URLSearchParams();
  if (opts?.tag) qs.set("tag", opts.tag);
  if (opts?.kind) qs.set("kind", opts.kind);
  const q = qs.toString();
  return quizRequest<{ items: Array<Record<string, unknown>>; count: number }>(
    `/study-loop/questions${q ? `?${q}` : ""}`
  );
}

export async function patchStudyLoopQuestion(questionId: string, body: Record<string, unknown>) {
  return quizRequest<Record<string, unknown>>(
    `/study-loop/questions/${encodeURIComponent(questionId)}`,
    { method: "PATCH", body: JSON.stringify(body) }
  );
}

export type QuizCodeRunOutcome = {
  name: string;
  passed: boolean;
  expected?: unknown;
  actual?: unknown;
  error?: string | null;
  hidden?: boolean;
  description?: string;
};

export type QuizCodeRunResult = {
  correct: boolean;
  feedback: string;
  all_passed: boolean;
  passed: number;
  total: number;
  compile_error?: string | null;
  timed_out?: boolean;
  outcomes?: QuizCodeRunOutcome[];
};

export async function runQuizCode(payload: {
  code: string;
  item?: Record<string, unknown>;
  item_id?: string;
  session_id?: string;
}): Promise<QuizCodeRunResult> {
  return quizRequest<QuizCodeRunResult>("/code/run", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export type TagImportanceRow = {
  importance: number;
  source?: string;
  updated_at?: string | null;
  note?: string | null;
};

export type TagImportanceProgress = {
  tag_id: string;
  importance: number;
  source: string;
  updated_at?: string | null;
  note?: string | null;
  bar: number;
  interval_factor: number;
  progress: { cleared: number; total: number; mastered: boolean };
};

export type LowMasteryTag = {
  tag_id: string;
  importance: number;
  bar: number;
  cleared: number;
  total: number;
  weak_count: number;
  owes_count: number;
};

export async function fetchTagImportance(): Promise<{
  default_importance?: number;
  tags: Record<string, TagImportanceRow>;
}> {
  return quizRequest("/importance");
}

export async function fetchTagImportanceDetail(tag: string): Promise<TagImportanceProgress> {
  return quizRequest(`/importance/${encodeURIComponent(tag)}`);
}

export async function putTagImportance(
  tag: string,
  body: { importance: number; note?: string; expected_updated_at?: string | null }
) {
  return quizRequest<TagImportanceRow>(`/importance/${encodeURIComponent(tag)}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export type StudyHubTopic = {
  tag: string;
  title?: string;
  card_id?: string;
  note_path?: string;
  char_count?: number;
  last_read_at?: string | null;
  read_count?: number;
};

export type StudyHubLecture = {
  id: string;
  kind: string;
  number: number;
  label: string;
  title?: string;
  note_path?: string;
  topic_count?: number;
  last_read_at?: string | null;
  read_count?: number;
  topics: StudyHubTopic[];
};

export type StudyHubQuestion = {
  id: string;
  kind: string;
  prompt: string;
  mastery: number | null;
  due: boolean;
  due_date?: string | null;
  times_asked?: number;
  times_correct?: number;
  lapses?: number;
  last_reviewed_at?: string | null;
  last_attempted_at?: string | null;
  last_correct?: boolean | null;
  last_read_at?: string | null;
  read_count?: number;
};

export type StudyHubDueItem = {
  id: string;
  review_card_id: number;
  kind: string;
  front: string;
  back: string;
  options?: string[];
  answer_index?: number;
  hint?: string;
  topic?: string | null;
  mastery: number;
};

export async function fetchStudyHubLectures() {
  return quizRequest<{ lectures: StudyHubLecture[]; count: number }>("/study-hub/lectures");
}

export async function fetchStudyHubTopic(tag: string) {
  return quizRequest<{
    tag: string;
    card: StudyLoopReadCard | null;
    cards: StudyLoopReadCard[];
    questions: StudyHubQuestion[];
    question_count: number;
    can_quiz: boolean;
    quiz_reason: string;
  }>(`/study-hub/topic?tag=${encodeURIComponent(tag)}`);
}

export type StudyHubSummary = {
  due_now: number;
  due_cards?: number;
  due_questions?: number;
  total_cards: number;
  mastered: number;
  topic_cards: number;
  cards_read?: number;
  cards_read_pct?: number;
  notes: number;
  lectures: number;
  questions: number;
  questions_read?: number;
  questions_read_pct?: number;
  questions_mastery_avg?: number | null;
  low_mastery_questions?: number;
  question_categories?: Array<{ kind: string; count: number }>;
  database: {
    review_cards: number;
    topic_cards: number;
    notes: number;
    questions: number;
    notes_rag: number;
    generated_srs_cards: number;
    review_store: string;
    notes_store: string;
    questions_store: string;
    rag_store: string;
  };
};

export async function fetchStudyHubSummary() {
  return quizRequest<StudyHubSummary>("/study-hub/summary");
}

export async function markStudyHubRead(itemKind: "card" | "question", itemId: string) {
  return quizRequest<{ item_kind: string; item_id: string; last_read_at: string; read_count: number }>(
    "/study-hub/read",
    { method: "POST", body: JSON.stringify({ item_kind: itemKind, item_id: itemId }) },
  );
}

export async function fetchStudyHubQuestions(opts?: { tag?: string; q?: string; limit?: number; low?: boolean; due?: boolean }) {
  const qs = new URLSearchParams();
  if (opts?.tag) qs.set("tag", opts.tag);
  if (opts?.q) qs.set("q", opts.q);
  if (opts?.low) qs.set("low", "true");
  if (opts?.due) qs.set("due", "true");
  qs.set("limit", String(opts?.limit ?? 40));
  return quizRequest<{ tag: string; questions: StudyHubQuestion[]; question_count: number }>(
    `/study-hub/questions?${qs.toString()}`,
  );
}

export async function fetchStudyHubDue(limit = 12) {
  return quizRequest<{ items: StudyHubDueItem[]; count: number; shown?: number }>(`/study-hub/due?limit=${limit}`);
}

export async function reviewStudyHubCard(reviewCardId: number, correct: boolean) {
  return quizRequest<{ ok: boolean; review_card_id: number; mastery: number; due: boolean }>("/study-hub/review", {
    method: "POST",
    body: JSON.stringify({ review_card_id: reviewCardId, correct }),
  });
}

export async function exportStudyHubLecture(notePath: string) {
  return quizRequest<{ note_path: string; markdown: string; source: string; topics: number }>(
    `/study-hub/export?note_path=${encodeURIComponent(notePath)}`,
  );
}

export async function fetchLowMasteryTags(): Promise<{ tags: LowMasteryTag[] }> {
  return quizRequest("/importance/low-mastery", { signal: AbortSignal.timeout(12_000) });
}

export async function startLowMasteryDrill(body?: { tag?: string; count?: number }) {
  return quizRequest<{ session_id: string; domain: string; question: unknown; card_count: number }>(
    "/importance/low-mastery/start",
    { method: "POST", body: JSON.stringify(body || {}) }
  );
}

export async function suggestTagImportance(body?: { tags?: string[]; overwrite_claude?: boolean }) {
  return quizRequest<{
    updated: Array<{ tag_id: string; importance: number }>;
    skipped_user: Array<{ tag_id: string; reason: string }>;
    skipped_claude: Array<{ tag_id: string; reason: string }>;
    dropped_invalid: Array<{ tag_id: string; reason: string; got?: unknown }>;
  }>("/importance/suggest", { method: "POST", body: JSON.stringify(body || {}) });
}
