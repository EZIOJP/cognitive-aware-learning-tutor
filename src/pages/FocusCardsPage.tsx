import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Tag,
  Trash2,
  XCircle,
} from "lucide-react";
import { learningApiUrl } from "@/api/learnHarnessClient";

type CardKind = "flashcard" | "quiz" | "math_problem";
type Rating = "again" | "hard" | "good" | "easy";
type ModeTab = "review" | "generate" | "browse" | "prefs";

interface SrsPrefs {
  streak_goal: "daily" | "5_per_week" | "3_per_week";
  daily_card_target: number;
  time_per_question_sec: number;
  notify_srs: boolean;
  notify_streak: boolean;
  notify_challenge: boolean;
  preferred_time: string;
  soft_block_weave: boolean;
  soft_block_max_cards: number;
}

interface SrsMeta {
  mastery: number;
  ease: number;
  stability: number;
  difficulty: number;
  interval_days: number;
  due_date: string | null;
  times_asked: number;
  times_correct: number;
  consecutive_correct: number;
  lapses: number;
}

interface SrsCard {
  id: string;
  kind: CardKind;
  front: string;
  back: string;
  options: string[];
  answer_index: number;
  hint: string;
  tags: string[];
  source_note: string;
  source_snippet: string;
  srs: SrsMeta;
  is_due: boolean;
  preview_intervals: Record<Rating, string>;
  score?: number;
}

interface TagRow {
  tag: string;
  note_count: number;
  notes: string[];
  card_count: number;
  due_count: number;
}

interface NoteFileRow {
  path: string;
  kind: string;
  tags: string[];
}

interface SrsStats {
  total: number;
  flashcards: number;
  quizzes: number;
  due_now: number;
  mastered: number;
  lapses: number;
  vector_engine: string;
}

interface Remediation {
  note_hits: Array<{ path: string; snippet: string; score: number }>;
  related_cards: SrsCard[];
}

export function FocusCardsPage() {
  const [searchParams] = useSearchParams();
  const initKind = searchParams.get("kind");
  const [mode, setMode] = useState<ModeTab>("review");
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [kindFilter, setKindFilter] = useState<"" | CardKind>(
    initKind === "flashcard" || initKind === "quiz" || initKind === "math_problem" ? initKind : "",
  );
  const [syncingUnified, setSyncingUnified] = useState(false);

  const [stats, setStats] = useState<SrsStats | null>(null);
  const [tags, setTags] = useState<TagRow[]>([]);
  const [noteFiles, setNoteFiles] = useState<NoteFileRow[]>([]);
  const [dueQueue, setDueQueue] = useState<SrsCard[]>([]);
  const [allCards, setAllCards] = useState<SrsCard[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Review session state
  const [revealed, setRevealed] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [pickedOption, setPickedOption] = useState<number | null>(null);
  const [remediation, setRemediation] = useState<Remediation | null>(null);
  const [lastOutcome, setLastOutcome] = useState<{ correct: boolean; nextInterval: string } | null>(
    null,
  );
  const [submittingReview, setSubmittingReview] = useState(false);

  // Review preferences + live question timer
  const [prefs, setPrefs] = useState<SrsPrefs>({
    streak_goal: "daily",
    daily_card_target: 15,
    time_per_question_sec: 30,
    notify_srs: true,
    notify_streak: true,
    notify_challenge: false,
    preferred_time: "09:00",
    soft_block_weave: true,
    soft_block_max_cards: 1,
  });
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(30);

  // Generate form state
  const [genSource, setGenSource] = useState<"tag" | "note" | "topic">("tag");
  const [genTag, setGenTag] = useState("");
  const [genNote, setGenNote] = useState("");
  const [genTopic, setGenTopic] = useState("");
  const [genKind, setGenKind] = useState<"mixed" | "flashcard" | "quiz">("mixed");
  const [genCount, setGenCount] = useState(6);
  const [generating, setGenerating] = useState(false);
  const [genResult, setGenResult] = useState<{
    created: SrsCard[];
    skipped_duplicates: number;
    engine: string;
    message?: string;
  } | null>(null);

  // Manual add form state
  const [addOpen, setAddOpen] = useState(false);
  const [newKind, setNewKind] = useState<CardKind>("flashcard");
  const [newFront, setNewFront] = useState("");
  const [newBack, setNewBack] = useState("");
  const [newTags, setNewTags] = useState("");
  const [newOpts, setNewOpts] = useState(["", "", "", ""]);
  const [newAnsIdx, setNewAnsIdx] = useState(0);

  const loadAll = useCallback(
    async (opts?: { q?: string }) => {
      try {
        const qsDue = new URLSearchParams();
        if (selectedTag) qsDue.set("tag", selectedTag);
        if (kindFilter) qsDue.set("kind", kindFilter);
        qsDue.set("limit", "40");

        const qsAll = new URLSearchParams();
        if (selectedTag) qsAll.set("tag", selectedTag);
        if (kindFilter) qsAll.set("kind", kindFilter);
        const qVal = (opts?.q ?? searchQuery).trim();
        if (qVal) qsAll.set("q", qVal);
        qsAll.set("limit", "150");

        const [stRes, tgRes, dueRes, allRes, filesRes, prefsRes] = await Promise.all([
          fetch(learningApiUrl("/api/learn/srs/stats")),
          fetch(learningApiUrl("/api/learn/srs/tags")),
          fetch(learningApiUrl(`/api/learn/srs/due?${qsDue.toString()}`)),
          fetch(learningApiUrl(`/api/learn/srs/cards?${qsAll.toString()}`)),
          fetch(learningApiUrl("/api/learn/rag/files")),
          fetch(learningApiUrl("/api/learn/srs/prefs")),
        ]);

        if (stRes.ok) setStats(await stRes.json());
        if (prefsRes.ok) {
          const p: SrsPrefs = await prefsRes.json();
          setPrefs(p);
        }
        if (tgRes.ok) {
          const j = await tgRes.json();
          const list: TagRow[] = j.tags || [];
          setTags(list);
          if (!genTag && list.length > 0) setGenTag(list[0].tag);
        }
        if (dueRes.ok) {
          const j = await dueRes.json();
          setDueQueue(j.cards || []);
        }
        if (allRes.ok) {
          const j = await allRes.json();
          setAllCards(j.cards || []);
        }
        if (filesRes.ok) {
          const j = await filesRes.json();
          const fl: NoteFileRow[] = j.files || [];
          setNoteFiles(fl);
          if (!genNote && fl.length > 0) setGenNote(fl[0].path);
        }
      } catch (e) {
        setNotice(e instanceof Error ? `Could not reach :8000 (${e.message})` : "Backend offline");
      }
    },
    [selectedTag, kindFilter, searchQuery, genTag, genNote],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const currentCard = dueQueue[0] ?? null;

  // Live countdown per question (0 = disabled)
  useEffect(() => {
    const limit = prefs.time_per_question_sec;
    setSecondsLeft(limit);
    if (mode !== "review" || !currentCard || revealed || limit <= 0) return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          setRevealed(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [mode, currentCard?.id, revealed, prefs.time_per_question_sec]);

  const handleSavePrefs = async (patch: Partial<SrsPrefs>) => {
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    setSavingPrefs(true);
    try {
      const res = await fetch(learningApiUrl("/api/learn/srs/prefs"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) setPrefs(await res.json());
    } catch {
      /* keep optimistic */
    } finally {
      setSavingPrefs(false);
    }
  };

  const resetCardUi = () => {
    setRevealed(false);
    setShowHint(false);
    setPickedOption(null);
    setRemediation(null);
    setLastOutcome(null);
  };

  const handleGrade = useCallback(
    async (rating: Rating, selectedOption?: number) => {
      if (!currentCard || submittingReview) return;
      setSubmittingReview(true);
      try {
        const res = await fetch(learningApiUrl(`/api/learn/srs/review/${currentCard.id}`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rating,
            selected_option: selectedOption ?? null,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const nextDays = data.card?.srs?.interval_days ?? 0;
        const label = nextDays <= 0 ? "10m" : `${nextDays}d`;

        if (!data.correct && data.remediation) {
          setRemediation(data.remediation);
          setLastOutcome({ correct: false, nextInterval: label });
          // Refresh stats in background, keep remediation visible until user clicks Next
          void loadAll();
        } else {
          resetCardUi();
          setDueQueue((prev) => prev.slice(1));
          void loadAll();
        }
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Failed to save review");
      } finally {
        setSubmittingReview(false);
      }
    },
    [currentCard, submittingReview, loadAll],
  );

  // Keyboard shortcuts during Review
  useEffect(() => {
    if (mode !== "review" || !currentCard) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (e.code === "Space" && currentCard.kind === "flashcard" && !revealed) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && !remediation) {
        if (e.key === "1") void handleGrade("again");
        else if (e.key === "2") void handleGrade("hard");
        else if (e.key === "3") void handleGrade("good");
        else if (e.key === "4") void handleGrade("easy");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, currentCard, revealed, remediation, handleGrade]);

  const handleReindex = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(learningApiUrl("/api/learn/rag/reindex"), { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      setNotice(`Indexed ${j.total_files} notes (${j.indexed} updated) via ${j.engine}`);
      await loadAll();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Reindex failed");
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = async (overrideTag?: string) => {
    setGenerating(true);
    setGenResult(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = {
        kind: genKind,
        count: genCount,
      };
      if (overrideTag) {
        payload.tag = overrideTag;
      } else if (genSource === "tag") {
        payload.tag = genTag || selectedTag;
      } else if (genSource === "note") {
        payload.note_path = genNote;
      } else {
        payload.topic = genTopic;
      }
      const res = await fetch(learningApiUrl("/api/learn/srs/generate"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setGenResult(data);
      await loadAll();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setGenerating(false);
    }
  };

  const handleCreateManual = async () => {
    if (!newFront.trim() || !newBack.trim()) return;
    setBusy(true);
    try {
      const tagList = newTags
        .split(/[,#\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await fetch(learningApiUrl("/api/learn/srs/cards"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: newKind,
          front: newFront.trim(),
          back: newBack.trim(),
          options: newKind === "quiz" ? newOpts.filter((o) => o.trim()) : [],
          answer_index: newKind === "quiz" ? newAnsIdx : 0,
          tags: tagList.length ? tagList : selectedTag ? [selectedTag] : [],
          dedupe: false,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNewFront("");
      setNewBack("");
      setNewTags("");
      setNewOpts(["", "", "", ""]);
      setAddOpen(false);
      await loadAll();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Create failed");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCard = async (id: string) => {
    try {
      await fetch(learningApiUrl(`/api/learn/srs/cards/${id}`), { method: "DELETE" });
      setAllCards((prev) => prev.filter((c) => c.id !== id));
      setDueQueue((prev) => prev.filter((c) => c.id !== id));
      void loadAll();
    } catch {
      /* ignore */
    }
  };

  const topTags = useMemo(() => tags.slice(0, 24), [tags]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            <h1 className="text-lg font-semibold tracking-tight text-foreground">
              Cards &amp; Quiz · Spaced Repetition
            </h1>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            FSRS scheduler backed by your Notes RAG vector store ({stats?.vector_engine || "offline"})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleReindex()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
            title="Re-scan data/notes/ to pick up new #tags and content"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Sync Note Tags
          </button>
          <Link
            to="/notes"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted"
          >
            <BookOpen className="h-3.5 w-3.5" /> Notes Library
          </Link>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-primary">
          {notice}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <div className="rounded-xl border border-border bg-card/80 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Due Now</div>
          <div className="mt-0.5 text-xl font-bold text-primary">{stats?.due_now ?? 0}</div>
        </div>
        <div className="rounded-xl border border-border bg-card/80 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Total Items</div>
          <div className="mt-0.5 text-xl font-bold text-foreground">{stats?.total ?? 0}</div>
        </div>
        <div className="rounded-xl border border-border bg-card/80 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Flashcards</div>
          <div className="mt-0.5 text-xl font-bold text-foreground">{stats?.flashcards ?? 0}</div>
        </div>
        <div className="rounded-xl border border-border bg-card/80 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Quiz MCQs</div>
          <div className="mt-0.5 text-xl font-bold text-foreground">{stats?.quizzes ?? 0}</div>
        </div>
        <div className="rounded-xl border border-border bg-card/80 px-3 py-2.5">
          <div className="text-[11px] text-muted-foreground">Mastered</div>
          <div className="mt-0.5 text-xl font-bold text-emerald-400">{stats?.mastered ?? 0}</div>
        </div>
      </div>

      {/* Mode Tabs + Type Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex items-center gap-1.5">
          {(
            [
              ["review", `Review (${dueQueue.length})`],
              ["generate", "Generate from Notes"],
              ["browse", `Browse & Search (${allCards.length})`],
              ["prefs", "Preferences"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                mode === id
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-card/60 text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 text-xs">
          {(
            [
              ["", "All"],
              ["flashcard", "Flashcards"],
              ["quiz", "Quiz"],
              ["math_problem", "Math"],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k || "all"}
              type="button"
              onClick={() => {
                setKindFilter(k);
                resetCardUi();
              }}
              className={`rounded-md px-2 py-1 text-[11px] ${
                kindFilter === k
                  ? "bg-muted font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Note Tags Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        <Tag className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <button
          type="button"
          onClick={() => {
            setSelectedTag("");
            resetCardUi();
          }}
          className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] ${
            !selectedTag
              ? "border-primary bg-primary/15 font-medium text-primary"
              : "border-border text-muted-foreground hover:text-foreground"
          }`}
        >
          All tags
        </button>
        {topTags.map((t) => (
          <button
            key={t.tag}
            type="button"
            onClick={() => {
              setSelectedTag(t.tag === selectedTag ? "" : t.tag);
              setGenTag(t.tag);
              resetCardUi();
            }}
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
              selectedTag === t.tag
                ? "border-primary bg-primary/15 font-medium text-primary"
                : "border-border text-muted-foreground hover:text-foreground"
            }`}
            title={`${t.note_count} note(s) · ${t.card_count} card(s)`}
          >
            <span>#{t.tag}</span>
            {t.due_count > 0 ? (
              <span className="rounded-full bg-primary/20 px-1.5 text-[10px] font-semibold text-primary">
                {t.due_count}
              </span>
            ) : (
              <span className="text-[10px] opacity-60">{t.note_count}n</span>
            )}
          </button>
        ))}
      </div>

      {/* ── MODE 1: REVIEW (FSRS) ── */}
      {mode === "review" && (
        <div className="flex flex-col gap-3">
          {!currentCard ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-card/50 px-6 py-12 text-center">
              <CheckCircle2 className="h-9 w-9 text-emerald-400" />
              <div className="text-sm font-semibold text-foreground">
                {stats && stats.total > 0
                  ? "All caught up for now!"
                  : "No flashcards or quiz questions yet"}
              </div>
              <p className="max-w-md text-xs text-muted-foreground">
                {stats && stats.total > 0
                  ? "Every card in this filter is scheduled for later by FSRS. Generate more from your notes or pick another tag."
                  : "Generate flashcards & quiz questions straight from your indexed notes using your RAG vector store."}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  disabled={syncingUnified}
                  onClick={async () => {
                    setSyncingUnified(true);
                    try {
                      const res = await fetch(learningApiUrl("/api/learn/srs/sync-note"), {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ path: "" }),
                      });
                      if (res.ok) {
                        const d = (await res.json()) as { created_quizzes: number; created_flashcards: number };
                        setNotice(`Synced ${d.created_quizzes} Check Yourself quizzes & ${d.created_flashcards} flashcards from your notes.`);
                        await loadAll();
                      }
                    } finally {
                      setSyncingUnified(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Sync Notes (Check Yourself)
                </button>
                <button
                  type="button"
                  disabled={syncingUnified}
                  onClick={async () => {
                    setSyncingUnified(true);
                    try {
                      const res = await fetch(learningApiUrl("/api/learn/srs/sync-math"), {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ topic: selectedTag, limit: 15 }),
                      });
                      if (res.ok) {
                        const d = (await res.json()) as { created: number };
                        setNotice(`Synced ${d.created} math problems into your unified FSRS queue.`);
                        await loadAll();
                      }
                    } finally {
                      setSyncingUnified(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <Layers className="h-3.5 w-3.5" />
                  Sync Math Bank
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              {/* Card meta */}
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-md bg-primary/15 px-2 py-0.5 font-semibold uppercase tracking-wide text-primary">
                    {currentCard.kind === "quiz"
                      ? "Quiz MCQ"
                      : currentCard.kind === "math_problem"
                        ? "Math Problem"
                        : "Flashcard"}
                  </span>
                  {currentCard.kind === "math_problem" && (
                    <Link
                      to="/math-tutor"
                      className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300 hover:bg-sky-500/20"
                    >
                      Solve on MathCanvas →
                    </Link>
                  )}
                  {currentCard.tags.map((tg) => (
                    <span
                      key={tg}
                      className="rounded-full border border-border px-2 py-0.5 text-[10px]"
                    >
                      #{tg}
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  {prefs.time_per_question_sec > 0 && !revealed && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        secondsLeft <= 5
                          ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                          : "border-border bg-muted/40 text-muted-foreground"
                      }`}
                    >
                      <Clock className="h-3 w-3" /> {secondsLeft}s
                    </span>
                  )}
                  {currentCard.source_note && (
                    <span className="inline-flex items-center gap-1 text-[10px]">
                      <FileText className="h-3 w-3" /> {currentCard.source_note}
                    </span>
                  )}
                  <Link
                    to={`/learn?topic=${encodeURIComponent(currentCard.front.slice(0, 110))}${currentCard.source_note ? `&note=${encodeURIComponent(currentCard.source_note)}` : ""}`}
                    title="Ask Learn Harness tutor to walk through this question"
                    className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20"
                  >
                    <Sparkles className="h-3 w-3" /> Ask Tutor
                  </Link>
                  <span>{dueQueue.length} left</span>
                </div>
              </div>

              {/* Front / Question */}
              <div className="my-4 text-base font-medium leading-relaxed text-foreground">
                {currentCard.front}
              </div>

              {currentCard.hint && !revealed && (
                <div className="mb-3">
                  {showHint ? (
                    <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                      Hint: {currentCard.hint}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowHint(true)}
                      className="text-xs text-muted-foreground underline hover:text-foreground"
                    >
                      Show hint
                    </button>
                  )}
                </div>
              )}

              {/* QUIZ OPTIONS */}
              {currentCard.kind === "quiz" && currentCard.options.length > 0 && (
                <div className="mt-3 grid gap-2">
                  {currentCard.options.map((opt, idx) => {
                    const isPicked = pickedOption === idx;
                    const isRight = idx === currentCard.answer_index;
                    let cls =
                      "border-border bg-background/60 hover:border-primary/50 hover:bg-muted/40";
                    if (pickedOption !== null) {
                      if (isRight) cls = "border-emerald-500/60 bg-emerald-500/15 text-emerald-200";
                      else if (isPicked) cls = "border-rose-500/60 bg-rose-500/15 text-rose-200";
                      else cls = "border-border/60 opacity-60";
                    }
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={pickedOption !== null}
                        onClick={() => {
                          setPickedOption(idx);
                          setRevealed(true);
                          if (idx !== currentCard.answer_index) {
                            void handleGrade("again", idx);
                          }
                        }}
                        className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-left text-xs transition ${cls}`}
                      >
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-semibold">
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="leading-relaxed">{opt}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* FLASHCARD REVEAL BUTTON */}
              {currentCard.kind === "flashcard" && !revealed && (
                <div className="mt-5 flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">Press Space to flip</span>
                  <button
                    type="button"
                    onClick={() => setRevealed(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90"
                  >
                    <Eye className="h-3.5 w-3.5" /> Show Answer
                  </button>
                </div>
              )}

              {/* ANSWER + FSRS RATING BUTTONS */}
              {revealed && (
                <div className="mt-4 space-y-4 border-t border-border pt-4">
                  <div className="rounded-xl bg-muted/50 px-3.5 py-3 text-sm leading-relaxed text-foreground">
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Answer / Explanation
                    </div>
                    {currentCard.back}
                  </div>

                  {/* RAG Remediation on miss */}
                  {remediation ? (
                    <div className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                          <XCircle className="h-4 w-4" />
                          Missed — re-queued in {lastOutcome?.nextInterval || "10m"}. Here&apos;s your note context:
                        </div>
                        <div className="flex items-center gap-2">
                          <Link
                            to={`/learn?topic=${encodeURIComponent(currentCard.front.slice(0, 110))}${currentCard.source_note ? `&note=${encodeURIComponent(currentCard.source_note)}` : ""}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/20"
                          >
                            <Sparkles className="h-3 w-3" /> Tutor Me (Learn Harness) →
                          </Link>
                          <button
                            type="button"
                            onClick={() => {
                              resetCardUi();
                              setDueQueue((prev) => prev.slice(1));
                            }}
                            className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground"
                          >
                            Next Card →
                          </button>
                        </div>
                      </div>
                      {remediation.note_hits.length > 0 && (
                        <div className="space-y-2">
                          {remediation.note_hits.map((h, i) => (
                            <div
                              key={i}
                              className="rounded-lg border border-border/60 bg-background/80 p-2.5 text-xs"
                            >
                              <div className="mb-1 font-medium text-primary">{h.path}</div>
                              <div className="line-clamp-4 whitespace-pre-wrap text-[11px] text-muted-foreground">
                                {h.snippet}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {remediation.related_cards.length > 0 && (
                        <div className="text-[11px] text-muted-foreground">
                          <span className="font-medium text-foreground">Related cards: </span>
                          {remediation.related_cards.map((rc) => rc.front).join(" · ")}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>How well did you recall it? (Keys 1–4)</span>
                        <Link
                          to={`/learn?topic=${encodeURIComponent(currentCard.front.slice(0, 110))}${currentCard.source_note ? `&note=${encodeURIComponent(currentCard.source_note)}` : ""}`}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                        >
                          <Sparkles className="h-3 w-3" /> Stuck? Tutor Me →
                        </Link>
                      </div>
                      <div className="grid grid-cols-4 gap-2">
                        {(
                          [
                            ["again", "Again", "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"],
                            ["hard", "Hard", "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"],
                            ["good", "Good", "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"],
                            ["easy", "Easy", "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20"],
                          ] as const
                        ).map(([r, label, cls]) => (
                          <button
                            key={r}
                            type="button"
                            disabled={submittingReview}
                            onClick={() => void handleGrade(r, pickedOption ?? undefined)}
                            className={`flex flex-col items-center rounded-xl border px-2 py-2 text-xs font-medium transition disabled:opacity-50 ${cls}`}
                          >
                            <span>{label}</span>
                            <span className="mt-0.5 text-[10px] opacity-80">
                              {currentCard.preview_intervals?.[r] || ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── MODE 2: GENERATE FROM NOTES (RAG) ── */}
      {mode === "generate" && (
        <div className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                Sync &amp; Generate Flashcards, Quizzes &amp; Math Problems
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                1-click sync pulls Check Yourself MCQs, bold definitions, and Math Question Bank problems into one FSRS queue (auto-deduplicated).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={syncingUnified}
                onClick={async () => {
                  setSyncingUnified(true);
                  try {
                    const res = await fetch(learningApiUrl("/api/learn/srs/sync-note"), {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ path: "" }),
                    });
                    if (res.ok) {
                      const d = (await res.json()) as { created_quizzes: number; created_flashcards: number };
                      setNotice(`Synced ${d.created_quizzes} Check Yourself quizzes & ${d.created_flashcards} flashcards from notes.`);
                      await loadAll();
                    }
                  } finally {
                    setSyncingUnified(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" /> Sync Notes → Cards
              </button>
              <button
                type="button"
                disabled={syncingUnified}
                onClick={async () => {
                  setSyncingUnified(true);
                  try {
                    const res = await fetch(learningApiUrl("/api/learn/srs/sync-math"), {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ topic: selectedTag, limit: 15 }),
                    });
                    if (res.ok) {
                      const d = (await res.json()) as { created: number };
                      setNotice(`Synced ${d.created} math problems into FSRS.`);
                      await loadAll();
                    }
                  } finally {
                    setSyncingUnified(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
              >
                <Layers className="h-3.5 w-3.5" /> Sync Math Bank
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">Source</label>
              <div className="flex gap-1">
                {(
                  [
                    ["tag", "By #tag"],
                    ["note", "By Note"],
                    ["topic", "By Topic"],
                  ] as const
                ).map(([s, lbl]) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setGenSource(s)}
                    className={`flex-1 rounded-lg border px-2 py-1.5 text-xs ${
                      genSource === s
                        ? "border-primary bg-primary/15 font-medium text-primary"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {genSource === "tag"
                  ? "Pick Note Tag"
                  : genSource === "note"
                    ? "Pick Note File"
                    : "Topic / Concept"}
              </label>
              {genSource === "tag" ? (
                <select
                  value={genTag}
                  onChange={(e) => setGenTag(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                >
                  {tags.map((t) => (
                    <option key={t.tag} value={t.tag}>
                      #{t.tag} ({t.note_count} notes)
                    </option>
                  ))}
                </select>
              ) : genSource === "note" ? (
                <select
                  value={genNote}
                  onChange={(e) => setGenNote(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                >
                  {noteFiles.map((f) => (
                    <option key={f.path} value={f.path}>
                      {f.path}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={genTopic}
                  onChange={(e) => setGenTopic(e.target.value)}
                  placeholder="e.g. numpy broadcasting, eigenvalues…"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">Type</label>
                <select
                  value={genKind}
                  onChange={(e) => setGenKind(e.target.value as "mixed" | "flashcard" | "quiz")}
                  className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                >
                  <option value="mixed">Mixed (Cards + Quiz)</option>
                  <option value="flashcard">Flashcards only</option>
                  <option value="quiz">Quiz MCQs only</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">Count</label>
                <select
                  value={genCount}
                  onChange={(e) => setGenCount(Number(e.target.value))}
                  className="w-full rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                >
                  <option value={4}>4</option>
                  <option value={6}>6</option>
                  <option value={10}>10</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {generating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {generating ? "Generating from RAG…" : "Generate Cards & Quiz"}
            </button>
          </div>

          {genResult && (
            <div className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium text-emerald-300">
                  Created {genResult.created.length} item(s) · Skipped {genResult.skipped_duplicates}{" "}
                  duplicate(s) ({genResult.engine})
                </div>
                {genResult.created.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      resetCardUi();
                      setMode("review");
                    }}
                    className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground"
                  >
                    Start Reviewing Now →
                  </button>
                )}
              </div>
              {genResult.message && <div className="text-muted-foreground">{genResult.message}</div>}
              {genResult.created.length > 0 && (
                <div className="space-y-1.5">
                  {genResult.created.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-lg border border-border/60 bg-background/80 px-3 py-2"
                    >
                      <span className="mr-2 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-primary">
                        {c.kind}
                      </span>
                      <span className="font-medium text-foreground">{c.front}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── MODE 3: BROWSE & SEMANTIC SEARCH ── */}
      {mode === "browse" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Semantic vector search across all cards & quizzes…"
                className="w-full rounded-lg border border-border bg-card py-1.5 pl-8 pr-3 text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => setAddOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted"
            >
              <Plus className="h-3.5 w-3.5" /> Add Card
            </button>
          </div>

          {addOpen && (
            <div className="space-y-2.5 rounded-xl border border-border bg-card p-4 text-xs">
              <div className="flex items-center gap-2">
                <select
                  value={newKind}
                  onChange={(e) => setNewKind(e.target.value as CardKind)}
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs"
                >
                  <option value="flashcard">Flashcard</option>
                  <option value="quiz">Quiz MCQ</option>
                </select>
                <input
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  placeholder="Tags (comma separated, e.g. numpy, math)"
                  className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs"
                />
              </div>
              <input
                value={newFront}
                onChange={(e) => setNewFront(e.target.value)}
                placeholder="Front / Question"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              />
              <textarea
                value={newBack}
                onChange={(e) => setNewBack(e.target.value)}
                rows={2}
                placeholder="Back / Answer or Explanation"
                className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              />
              {newKind === "quiz" && (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {newOpts.map((opt, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        checked={newAnsIdx === idx}
                        onChange={() => setNewAnsIdx(idx)}
                        title="Correct answer"
                      />
                      <input
                        value={opt}
                        onChange={(e) =>
                          setNewOpts((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                        }
                        placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                        className="flex-1 rounded-lg border border-border bg-background px-2 py-1 text-xs"
                      />
                    </div>
                  ))}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAddOpen(false)}
                  className="rounded-lg border border-border px-3 py-1 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateManual()}
                  className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground"
                >
                  Save
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {allCards.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                No cards match this filter yet.
              </div>
            ) : (
              allCards.map((c) => (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-border bg-card/80 px-3.5 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-primary">
                        {c.kind}
                      </span>
                      {c.is_due ? (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          Due
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          Next: {c.srs.interval_days}d
                        </span>
                      )}
                      {c.tags.map((tg) => (
                        <span
                          key={tg}
                          className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        >
                          #{tg}
                        </span>
                      ))}
                    </div>
                    <div className="font-medium text-foreground">{c.front}</div>
                    <div className="line-clamp-2 text-[11px] text-muted-foreground">{c.back}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteCard(c.id)}
                    className="rounded-lg p-1.5 text-muted-foreground hover:bg-rose-500/15 hover:text-rose-400"
                    title="Delete card"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* ── MODE 4: REVIEW PREFERENCES ── */}
      {mode === "prefs" && (
        <div className="space-y-4 rounded-2xl border border-border bg-card p-5 text-xs">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Settings className="h-4 w-4 text-primary" /> Review Preferences
              </h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Configure FSRS cadence, question timer, reminders, and gentle YouTube/SoftLand study nudges.
              </p>
            </div>
            {savingPrefs && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" /> Saving…
              </span>
            )}
          </div>

          {/* Streak & Timer */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 rounded-xl border border-border bg-background/50 p-3.5">
              <div className="font-medium text-foreground">Streak goal</div>
              <div className="text-[11px] text-muted-foreground">How often you want to practice</div>
              <select
                value={prefs.streak_goal}
                onChange={(e) =>
                  void handleSavePrefs({
                    streak_goal: e.target.value as SrsPrefs["streak_goal"],
                  })
                }
                className="mt-1 w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              >
                <option value="daily">Every day (Daily streak)</option>
                <option value="5_per_week">5 days / week</option>
                <option value="3_per_week">3 days / week</option>
              </select>
              <div className="mt-2 flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-muted-foreground">Daily card target</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={prefs.daily_card_target}
                  onChange={(e) =>
                    void handleSavePrefs({ daily_card_target: Number(e.target.value) || 15 })
                  }
                  className="w-20 rounded-lg border border-border bg-card px-2 py-1 text-right text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5 rounded-xl border border-border bg-background/50 p-3.5">
              <div className="font-medium text-foreground">Time per question</div>
              <div className="text-[11px] text-muted-foreground">
                Seconds allowed for each question (0 = unlimited)
              </div>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={300}
                  value={prefs.time_per_question_sec}
                  onChange={(e) =>
                    void handleSavePrefs({ time_per_question_sec: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-24 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                />
                <span className="text-[11px] text-muted-foreground">seconds</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {[0, 15, 30, 45, 60].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => void handleSavePrefs({ time_per_question_sec: sec })}
                    className={`rounded-md border px-2 py-0.5 text-[11px] ${
                      prefs.time_per_question_sec === sec
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {sec === 0 ? "Off" : `${sec}s`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Notifications & Reminder Time */}
          <div className="space-y-2.5 rounded-xl border border-border bg-background/50 p-3.5">
            <div className="font-medium text-foreground">Reminder preferences</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {(
                [
                  ["notify_srs", "Spaced repetition notifications"],
                  ["notify_streak", "Streak notifications"],
                  ["notify_challenge", "Challenge notifications"],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
                >
                  <span className="text-[11px] text-foreground">{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[key])}
                    onChange={(e) => void handleSavePrefs({ [key]: e.target.checked })}
                  />
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div>
                <div className="font-medium text-foreground">Preferred time</div>
                <div className="text-[11px] text-muted-foreground">
                  When you&apos;d like to receive daily FSRS reminders
                </div>
              </div>
              <input
                type="time"
                value={prefs.preferred_time}
                onChange={(e) => void handleSavePrefs({ preferred_time: e.target.value })}
                className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {/* Soft Block Weave */}
          <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="font-medium text-foreground">
                  Softly weave due cards into YouTube / SoftLand blocks
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Show a quick FSRS flashcard or quiz question on SoftLand / Study Shorts overlays (never changes Hard-Block / Arm rules).
                </div>
              </div>
              <input
                type="checkbox"
                checked={prefs.soft_block_weave}
                onChange={(e) => void handleSavePrefs({ soft_block_weave: e.target.checked })}
              />
            </label>
            {prefs.soft_block_weave && (
              <div className="flex items-center justify-between pt-1">
                <span className="text-[11px] text-muted-foreground">Cards shown per soft block nudge</span>
                <select
                  value={prefs.soft_block_max_cards}
                  onChange={(e) =>
                    void handleSavePrefs({ soft_block_max_cards: Number(e.target.value) })
                  }
                  className="rounded-lg border border-border bg-card px-2.5 py-1 text-xs"
                >
                  <option value={1}>1 card</option>
                  <option value={2}>2 cards</option>
                  <option value={3}>3 cards</option>
                </select>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default FocusCardsPage;
