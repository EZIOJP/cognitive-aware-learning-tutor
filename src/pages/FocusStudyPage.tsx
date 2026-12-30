import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Brain, Download, Loader2, Play, RefreshCw } from "lucide-react";
import { StudyLibraryViewer } from "@/components/study/StudyLibraryViewer";
import { scrollNoteToTopic } from "@/components/study/noteTopicScroll";
import { getNoteContent } from "@/api/transcriptsClient";
import { GlobalQuizRunner } from "@/features/quiz/GlobalQuizRunner";
import {
  createStudyLoopSession,
  exportStudyHubLecture,
  fetchStudyHubDue,
  fetchStudyHubLectures,
  fetchStudyHubQuestions,
  fetchStudyHubSummary,
  markStudyHubRead,
  markStudyLoopRead,
  reviewStudyHubCard,
  startLowMasteryDrill,
  startStudyLoopPractice,
  type StudyHubDueItem,
  type StudyHubLecture,
  type StudyHubQuestion,
  type StudyHubSummary,
} from "@/api/globalQuizClient";
import { learningApiUrl } from "@/api/learnHarnessClient";
import { focusShellAction } from "@/lib/focusBehaviorFile";

type ViewId = "hub" | "notes" | "questions" | "review" | "low";

function requestLearningStart() {
  if (focusShellAction("start_learning")) return;
  const w = window as unknown as { chrome?: { webview?: { postMessage: (m: unknown) => void } } };
  w.chrome?.webview?.postMessage({ type: "focus_shell", v: 1, action: "start_learning" });
}

function asView(value: string | null): ViewId {
  if (value === "notes" || value === "questions" || value === "review" || value === "low") return value;
  if (value === "cards" || value === "database") return "hub";
  return "hub";
}

function whenLabel(value?: string | null): string {
  if (!value) return "never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function pct(value: number | undefined, ready: boolean): string {
  if (!ready) return "—";
  return `${value ?? 0}%`;
}

function questionAttrs(q: StudyHubQuestion): string {
  const bits = [
    q.kind,
    q.due ? "due" : "not due",
    q.mastery == null ? "mastery new" : `mastery ${q.mastery}`,
    `last read ${whenLabel(q.last_read_at)}`,
  ];
  return bits.join(" · ");
}

function sameId(left?: string | null, right?: string | null): boolean {
  return String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
}

function findLecture(lectures: StudyHubLecture[], selected: string): StudyHubLecture | null {
  if (!selected) return lectures[0] || null;
  return (
    lectures.find((lecture) => sameId(lecture.id, selected) || sameId(lecture.note_path, selected)) ||
    lectures.find((lecture) => lecture.topics.some((topic) => sameId(topic.tag, selected) || sameId(topic.card_id, selected))) ||
    null
  );
}

function topicJump(selected: string, lecture: StudyHubLecture | null): string {
  if (!selected || !lecture) return "";
  if (sameId(selected, lecture.id) || sameId(selected, lecture.note_path)) return "";
  return selected;
}

function plainPrompt(text: string): string {
  return (text || "")
    .replace(/!\[[^\]]*]\([^)]+\)/g, " ")
    .replace(/\$\$([\s\S]+?)\$\$/g, "$1")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/\\(?:mathrm|mathbb|mathbf|text|operatorname)\{([^}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function FocusStudyPage() {
  const [params, setParams] = useSearchParams();
  const selected = params.get("tag") || "";
  const view = asView(params.get("view"));
  const [lectures, setLectures] = useState<StudyHubLecture[]>([]);
  const [questions, setQuestions] = useState<StudyHubQuestion[]>([]);
  const [questionCount, setQuestionCount] = useState(0);
  const [due, setDue] = useState<StudyHubDueItem[]>([]);
  const [dueTotal, setDueTotal] = useState(0);
  const [summary, setSummary] = useState<StudyHubSummary | null>(null);
  const [filter, setFilter] = useState<"all" | "due" | "low">("all");
  const [kind, setKind] = useState("");
  const [sort, setSort] = useState<"proficiency" | "due" | "read">("proficiency");
  const [query, setQuery] = useState("");
  const [lectureMarkdown, setLectureMarkdown] = useState("");
  const [noteLoading, setNoteLoading] = useState(false);
  const noteScrollRef = useRef<HTMLDivElement | null>(null);
  const [quizSession, setQuizSession] = useState<string | null>(null);
  const [status, setStatus] = useState("Loading study…");
  const [busy, setBusy] = useState(false);
  const [learningUp, setLearningUp] = useState<boolean | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [openQuestion, setOpenQuestion] = useState<string | null>(null);
  const [questionsReady, setQuestionsReady] = useState(false);
  const hubLoaded = useRef(false);

  const setView = (next: ViewId, tag = selected) => {
    const nextParams: Record<string, string> = { view: next };
    if (tag) nextParams.tag = tag;
    setParams(nextParams);
  };

  const loadHub = useCallback(async () => {
    if (!hubLoaded.current) setStatus("Loading learning…");
    try {
      const health = await fetch(learningApiUrl("/health")).catch(() => null);
      setLearningUp(Boolean(health && health.ok));
      const [lec, dueRes, sum] = await Promise.all([
        fetchStudyHubLectures(),
        fetchStudyHubDue(40),
        fetchStudyHubSummary(),
      ]);
      setLectures(lec.lectures || []);
      setDue(dueRes.items || []);
      setDueTotal(dueRes.count || 0);
      setSummary(sum);
      hubLoaded.current = true;
      setStatus("");
      const first = (lec.lectures || []).find((lecture) => lecture.kind === "lecture" || lecture.kind === "math")?.id || lec.lectures?.[0]?.id || "";
      setParams((prev) => {
        if (prev.get("tag") || !first) return prev;
        const next = new URLSearchParams(prev);
        if (!next.get("view")) next.set("view", "hub");
        next.set("tag", first);
        return next;
      }, { replace: true });
    } catch (err) {
      setLearningUp(false);
      setStatus(err instanceof Error ? err.message : "Study service is offline.");
    }
  }, [setParams]);

  useEffect(() => {
    requestLearningStart();
    void loadHub();
  }, [loadHub]);

  useEffect(() => {
    let cancelled = false;
    setQuestions((prev) => {
      if (prev.length === 0) setQuestionsReady(false);
      return prev;
    });
    fetchStudyHubQuestions({
      q: query.trim() || undefined,
      limit: 40,
      low: view === "low" || filter === "low",
      due: view === "questions" && filter === "due",
    })
      .then((bundle) => {
        if (cancelled) return;
        setQuestions(bundle.questions || []);
        setQuestionCount(bundle.question_count || 0);
        setQuestionsReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setQuestions([]);
          setQuestionCount(0);
          setQuestionsReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [query, view, filter]);

  const visibleQuestions = useMemo(() => {
    const rows = questions.filter((q) => {
      if (kind && q.kind !== kind) return false;
      return true;
    });
    return [...rows].sort((a, b) => {
      if (sort === "due") return Number(b.due) - Number(a.due);
      if (sort === "read") return String(b.last_read_at || "").localeCompare(String(a.last_read_at || ""));
      const am = a.mastery == null ? -1 : a.mastery;
      const bm = b.mastery == null ? -1 : b.mastery;
      return am - bm;
    });
  }, [questions, kind, sort]);

  const kinds = useMemo(() => [...new Set(questions.map((q) => q.kind).filter(Boolean))], [questions]);
  const currentDue = due[reviewIndex] || null;
  const ready = Boolean(summary);

  const lectureNotes = useMemo(
    () => lectures.filter((lecture) => lecture.kind === "lecture" || lecture.kind === "math"),
    [lectures],
  );
  const activeLecture = useMemo(() => findLecture(lectures, selected), [lectures, selected]);
  const notePath = activeLecture?.note_path || "";
  const jumpTag = topicJump(selected, activeLecture);
  const lectureTopics = activeLecture?.topics || [];
  const canQuiz = lectureTopics.length > 0;

  useEffect(() => {
    if (view !== "notes" || !notePath) return;
    let cancelled = false;
    setLectureMarkdown("");
    setNoteLoading(true);
    getNoteContent(notePath)
      .then(({ content }) => {
        if (!cancelled) setLectureMarkdown(content || "");
      })
      .catch(async () => {
        try {
          const exported = await exportStudyHubLecture(notePath);
          if (!cancelled) setLectureMarkdown(exported.markdown || "");
        } catch (err) {
          if (!cancelled) setStatus(err instanceof Error ? err.message : "Could not open the lecture.");
        }
      })
      .finally(() => {
        if (!cancelled) setNoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [view, notePath]);

  useEffect(() => {
    if (view !== "notes" || !jumpTag || noteLoading || !lectureMarkdown) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      scrollNoteToTopic(noteScrollRef.current, jumpTag);
      if (tries >= 20) {
        window.clearInterval(timer);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [view, jumpTag, lectureMarkdown, noteLoading]);

  const openNote = (tag: string) => {
    const lecture = findLecture(lectures, tag);
    const openId = lecture?.id || tag;
    setView("notes", openId === lecture?.id && topicJump(tag, lecture) ? tag : openId);
    if (!lecture) return;
    void markStudyHubRead("card", lecture.id)
      .then((marked) => {
        setLectures((prev) =>
          prev.map((row) =>
            row.id === lecture.id ? { ...row, last_read_at: marked.last_read_at, read_count: marked.read_count } : row,
          ),
        );
      })
      .catch(() => undefined);
  };

  const downloadLecture = async () => {
    const path = notePath;
    if (!path) return;
    const exported = await exportStudyHubLecture(path);
    const blob = new Blob([exported.markdown || ""], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split("/").pop() || "lecture.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const startLowMastery = async () => {
    setBusy(true);
    try {
      const started = await startLowMasteryDrill({ count: 10 });
      if (started.session_id) setQuizSession(started.session_id);
    } catch (err) {
      setView("low");
      setStatus(err instanceof Error ? err.message : "No low-mastery questions right now.");
    } finally {
      setBusy(false);
    }
  };

  const startQuiz = async () => {
    const tags = [jumpTag, ...lectureTopics.map((topic) => String(topic.tag || "")).slice(0, 4)].filter(
      (tag, index, all) => Boolean(tag) && all.indexOf(tag) === index,
    );
    if (!tags.length) return;
    setBusy(true);
    try {
      let lastError = "Could not start the quiz.";
      for (const tag of tags) {
        try {
          const session = await createStudyLoopSession(tag);
          await markStudyLoopRead(session.session_id);
          const practice = await startStudyLoopPractice(session.session_id, 10);
          setQuizSession(practice.session_id);
          return;
        } catch (err) {
          lastError = err instanceof Error ? err.message : lastError;
        }
      }
      setStatus(lastError);
    } finally {
      setBusy(false);
    }
  };

  const gradeCurrent = async (correct: boolean) => {
    if (!currentDue) return;
    setBusy(true);
    try {
      await reviewStudyHubCard(currentDue.review_card_id, correct);
      const [dueRes, sum] = await Promise.all([fetchStudyHubDue(40), fetchStudyHubSummary()]);
      setDue(dueRes.items || []);
      setDueTotal(dueRes.count || 0);
      setSummary(sum);
      setReviewIndex(0);
      setRevealed(false);
      setShowHint(false);
      setPicked(null);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Could not save that review.");
    } finally {
      setBusy(false);
    }
  };

  const markQuestion = (q: StudyHubQuestion) => {
    setOpenQuestion(q.id);
    void markStudyHubRead("question", q.id)
      .then((marked) => {
        setQuestions((prev) =>
          prev.map((row) =>
            row.id === q.id ? { ...row, last_read_at: marked.last_read_at, read_count: marked.read_count } : row,
          ),
        );
      })
      .catch(() => undefined);
  };

  if (quizSession) {
    return (
      <div className="flex h-full min-h-0 flex-col p-4">
        <button type="button" className="mb-3 self-start text-sm text-muted-foreground" onClick={() => setQuizSession(null)}>
          Back to learning
        </button>
        <GlobalQuizRunner sessionId={quizSession} navigateOnComplete={false} onDone={() => setQuizSession(null)} />
      </div>
    );
  }

  const categories = (summary?.question_categories || [])
    .slice(0, 3)
    .map((row) => `${row.kind} ${row.count}`)
    .join(" · ");

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <h1 className="text-lg font-semibold">Learning</h1>
        <span className="text-xs text-muted-foreground">
          {learningUp === false ? "Learning service offline" : learningUp ? "Notes, questions, due review, and low mastery" : "Checking learning…"}
        </span>
        {view !== "hub" ? (
          <button type="button" className="rounded-md border border-border px-2 py-1 text-xs" onClick={() => setView("hub")}>
            Back to learning
          </button>
        ) : null}
        <button type="button" className="ml-auto inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs" onClick={() => void loadHub()}>
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
        <Link className="rounded-md border border-border px-2 py-1 text-xs" to={`/learn${(jumpTag || lectureTopics[0]?.tag) ? `?tag=${encodeURIComponent(jumpTag || String(lectureTopics[0]?.tag || ""))}` : ""}`}>
          Learn Harness
        </Link>
        <Link className="rounded-md border border-border px-2 py-1 text-xs" to="/math-tutor">Math Tutor</Link>
      </header>
      {status ? <p className="px-4 py-2 text-sm text-muted-foreground">{status}</p> : null}

      {view === "hub" ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <button type="button" onClick={() => setView("notes", activeLecture?.id || selected)} className="rounded-xl border border-border bg-card px-3 py-3 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Notes cards stats</div>
              <div className="mt-1 text-2xl font-bold">{ready ? summary?.topic_cards ?? 0 : "—"}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {ready ? `${summary?.cards_read ?? 0} read · ${pct(summary?.cards_read_pct, ready)}` : "Cards and how many are read"}
              </div>
            </button>
            <button type="button" onClick={() => setView("questions")} className="rounded-xl border border-border bg-card px-3 py-3 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Questions stats</div>
              <div className="mt-1 text-2xl font-bold">{ready ? summary?.questions ?? 0 : "—"}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {ready
                  ? `${summary?.questions_read ?? 0} read · ${pct(summary?.questions_read_pct, ready)} · mastery ${summary?.questions_mastery_avg ?? "new"}`
                  : "Read, mastery, and category"}
              </div>
              {categories ? <div className="mt-1 truncate text-[11px] text-muted-foreground">{categories}</div> : null}
            </button>
            <button type="button" onClick={() => setView("review")} className="rounded-xl border border-border bg-card px-3 py-3 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Due review</div>
              <div className="mt-1 text-2xl font-bold">{ready ? summary?.due_now ?? dueTotal : "—"}</div>
              <div className="mt-1 text-xs text-muted-foreground">
                {ready ? `${summary?.due_cards ?? 0} cards · ${summary?.due_questions ?? 0} questions` : "Cards and questions"}
              </div>
            </button>
            <button type="button" onClick={() => setView("low")} className="rounded-xl border border-border bg-card px-3 py-3 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Low mastery</div>
              <div className="mt-1 text-2xl font-bold">{ready ? summary?.low_mastery_questions ?? 0 : "—"}</div>
              <div className="mt-1 text-xs text-muted-foreground">Questions only</div>
            </button>
          </div>

          <div className="mt-4 grid min-h-0 gap-3 lg:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Notes</h2>
                <span className="text-xs text-muted-foreground">One note per lecture</span>
              </div>
              <div className="max-h-[28rem] overflow-auto">
                {lectureNotes.map((lecture) => (
                  <button
                    key={lecture.id}
                    type="button"
                    onClick={() => openNote(lecture.id)}
                    className={`mb-1 block w-full rounded-md px-2 py-1.5 text-left text-sm ${activeLecture?.id === lecture.id ? "bg-primary/15" : "hover:bg-muted"}`}
                  >
                    <span className="font-medium">{lecture.label}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">{lecture.title || lecture.note_path}</span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      Last read {whenLabel(lecture.last_read_at)}
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-border bg-card p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">Questions</h2>
                <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setView("questions")}>
                  Open question database
                </button>
              </div>
              <p className="mb-2 text-xs text-muted-foreground">
                {!questionsReady ? "Loading questions…" : `${questionCount} questions`}
              </p>
              <div className="max-h-[28rem] space-y-2 overflow-auto">
                {questions.slice(0, 8).map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      markQuestion(q);
                      setView("questions");
                    }}
                    className="block w-full rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-muted"
                  >
                    <div className="text-muted-foreground">{questionAttrs(q)}</div>
                    <div className="mt-1 line-clamp-2 leading-relaxed">{plainPrompt(q.prompt)}</div>
                  </button>
                ))}
                {questionsReady && questions.length === 0 ? <p className="text-xs text-muted-foreground">No questions in the database yet.</p> : null}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {view === "notes" ? (
        <section className="study-library-page flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
            <p className="text-xs text-muted-foreground">
              {activeLecture?.label || "Note"}
              {activeLecture?.title ? ` · ${activeLecture.title}` : ""}
              {" · "}
              Last read {whenLabel(activeLecture?.last_read_at)}
            </p>
            <button type="button" className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs" onClick={() => void downloadLecture()} disabled={!notePath}>
              <Download className="h-3.5 w-3.5" /> Export markdown
            </button>
            {notePath ? (
              <Link className="rounded-md border border-border px-2 py-1 text-xs" to={`/notes?file=${encodeURIComponent(notePath)}${jumpTag ? `&topic=${encodeURIComponent(jumpTag)}` : ""}`}>
                Open in Notes
              </Link>
            ) : null}
            <button type="button" className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50" onClick={() => void startQuiz()} disabled={busy || !canQuiz}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {canQuiz ? "Quiz this lecture" : "No quiz attached"}
            </button>
          </div>
          {notePath ? (
            <StudyLibraryViewer
              mode="single"
              primaryTitle={activeLecture?.title || activeLecture?.label || "Lecture notes"}
              primaryContent={lectureMarkdown}
              loading={noteLoading || (!lectureMarkdown && Boolean(notePath))}
              relativePath={notePath}
              onScrollContainer={(el) => {
                noteScrollRef.current = el;
              }}
            />
          ) : selected && lectures.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">Opening the lecture…</p>
          ) : selected ? (
            <p className="p-4 text-sm text-muted-foreground">No lecture note is attached to this item.</p>
          ) : (
            <p className="p-4 text-sm text-muted-foreground">Choose a lecture from Learning.</p>
          )}
        </section>
      ) : null}

      {view === "questions" || view === "low" ? (
        <section className="min-h-0 flex-1 overflow-auto p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{view === "low" ? "Low mastery questions" : "Question database"}</h2>
            <input
              className="min-w-[180px] flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
              placeholder="Search questions"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {view === "questions"
              ? (["all", "due", "low"] as const).map((id) => (
                  <button key={id} type="button" className={`rounded px-2 py-0.5 text-xs ${filter === id ? "bg-muted" : "border border-border"}`} onClick={() => setFilter(id)}>
                    {id}
                  </button>
                ))
              : null}
            <select className="rounded border border-border bg-background px-2 py-1 text-xs" value={sort} onChange={(e) => setSort(e.target.value as "proficiency" | "due" | "read")}>
              <option value="proficiency">Sort by proficiency</option>
              <option value="due">Sort by due</option>
              <option value="read">Sort by last read</option>
            </select>
            {kinds.length > 0 ? (
              <select className="rounded border border-border bg-background px-2 py-1 text-xs" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">All types</option>
                {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            ) : null}
            {view === "low" ? (
              <button type="button" className="inline-flex items-center gap-1 rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground" onClick={() => void startLowMastery()} disabled={busy}>
                <Brain className="h-3.5 w-3.5" /> Start drill
              </button>
            ) : null}
          </div>
          <p className="mb-3 text-xs text-muted-foreground">
            {!questionsReady
              ? "Loading questions…"
              : view === "low"
                ? `${questionCount} low-mastery question${questionCount === 1 ? "" : "s"}`
                : `${questionCount} question${questionCount === 1 ? "" : "s"}`}
            {questionsReady && query.trim() ? " matching search" : ""}
            {questionsReady && questionCount > 40 ? " · showing the first 40" : ""}
          </p>
          {questionsReady && visibleQuestions.length === 0 ? <p className="text-sm text-muted-foreground">No questions in this view yet.</p> : null}
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {visibleQuestions.map((q) => (
              <button
                key={q.id}
                type="button"
                onClick={() => markQuestion(q)}
                className={`rounded-xl border bg-card px-3 py-2 text-left text-xs ${openQuestion === q.id ? "border-primary" : "border-border"}`}
              >
                <div className="text-muted-foreground">{questionAttrs(q)}</div>
                <div className="mt-1 leading-relaxed">{plainPrompt(q.prompt)}</div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {view === "review" ? (
        <section className="min-h-0 flex-1 overflow-auto p-4">
          <p className="mb-3 text-xs text-muted-foreground">
            {summary
              ? `Due review covers cards and questions. ${dueTotal} due · ${summary.due_cards ?? 0} cards · ${summary.due_questions ?? 0} questions.`
              : "Loading due review…"}
          </p>
          {currentDue ? (
            <div className="rounded-2xl border border-border bg-card p-5">
              <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="rounded-md bg-primary/15 px-2 py-0.5 font-semibold uppercase text-primary">{currentDue.kind === "flashcard" ? "card" : "question"}</span>
                <span>{currentDue.topic || "Review"}</span>
                <span className="ml-auto">{dueTotal} due</span>
              </div>
              <div className="text-base font-medium leading-relaxed">{plainPrompt(currentDue.front)}</div>
              {currentDue.hint && !revealed ? (
                showHint ? <p className="mt-3 text-xs text-muted-foreground">Hint: {currentDue.hint}</p> : (
                  <button type="button" className="mt-3 text-xs underline" onClick={() => setShowHint(true)}>Show hint</button>
                )
              ) : null}
              {currentDue.options && currentDue.options.length > 0 ? (
                <div className="mt-4 grid gap-2">
                  {currentDue.options.map((opt, idx) => (
                    <button
                      key={opt + idx}
                      type="button"
                      disabled={picked !== null || busy}
                      onClick={() => {
                        setPicked(idx);
                        setRevealed(true);
                      }}
                      className={`rounded-xl border px-3 py-2 text-left text-xs ${picked === idx ? "border-primary" : "border-border"}`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : null}
              {revealed ? <p className="mt-4 rounded-lg bg-muted/50 px-3 py-2 text-sm">{plainPrompt(currentDue.back || "") || "No answer stored."}</p> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                {!revealed ? (
                  <button type="button" className="rounded-md border border-border px-3 py-1.5 text-xs" onClick={() => setRevealed(true)}>Show answer</button>
                ) : (
                  <>
                    <button type="button" disabled={busy} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground" onClick={() => void gradeCurrent(true)}>Know</button>
                    <button type="button" disabled={busy} className="rounded-md border border-border px-3 py-1.5 text-xs" onClick={() => void gradeCurrent(false)}>Don't know</button>
                  </>
                )}
                {currentDue.topic ? (
                  <button type="button" className="rounded-md border border-border px-3 py-1.5 text-xs" onClick={() => openNote(currentDue.topic || selected)}>
                    Open note
                  </button>
                ) : null}
              </div>
            </div>
          ) : summary ? (
            <p className="text-sm text-muted-foreground">Nothing is due right now.</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export default FocusStudyPage;
