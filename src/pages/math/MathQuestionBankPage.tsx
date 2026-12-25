import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import {
  ArrowLeft,
  Database,
  Plus,
  Search,
  Trash2,
  Upload,
  RefreshCw,
  Send,
} from "lucide-react";
import { resolveApiUrl } from "../../utils/resolveBackendUrl";
import { learningApiUrl } from "../../api/learnHarnessClient";
import { LearningImportExportCard } from "../../components/productivity/settings/LearningSettingsPanel";
import { Badge } from "../../app/components/ui/badge";
import { Button } from "../../app/components/ui/button";
import { Card } from "../../app/components/ui/card";

type BankQuestion = {
  id: number;
  topic: string;
  prompt: string;
  expected_answer: string;
  explanation?: string | null;
  latex?: string | null;
  difficulty: number;
  tags: string[];
  source?: string | null;
};

type TopicCount = { topic: string; count: number };

function authHeaders(): Record<string, string> {
  const token =
    typeof localStorage !== "undefined" ? localStorage.getItem("vocab:auth-token") : null;
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export function MathQuestionBankPage({ onSentToCanvas }: { onSentToCanvas?: () => void } = {}) {
  const [topics, setTopics] = useState<TopicCount[]>([]);
  const [selectedTopic, setSelectedTopic] = useState<string>("");
  const [search, setSearch] = useState("");
  const [questions, setQuestions] = useState<BankQuestion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [sendingId, setSendingId] = useState<number | null>(null);
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add form state
  const [showAdd, setShowAdd] = useState(false);
  const [newTopic, setNewTopic] = useState("Algebra");
  const [newPrompt, setNewPrompt] = useState("");
  const [newLatex, setNewLatex] = useState("");
  const [newAnswer, setNewAnswer] = useState("");
  const [newExplanation, setNewExplanation] = useState("");
  const [newDifficulty, setNewDifficulty] = useState(2);
  const [newTags, setNewTags] = useState("");
  const [saving, setSaving] = useState(false);

  // Unified Import / Export drawer state
  const [showImport, setShowImport] = useState(false);

  const loadTopics = useCallback(async () => {
    try {
      const res = await fetch(resolveApiUrl("/api/math/questions/topics"), {
        headers: authHeaders(),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.topics)) setTopics(data.topics);
    } catch {
      /* ignore */
    }
  }, []);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "80", offset: "0" });
      if (selectedTopic) params.set("topic", selectedTopic);
      if (search.trim()) params.set("search", search.trim());
      const res = await fetch(resolveApiUrl(`/api/math/questions?${params.toString()}`), {
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} — sign in / start Learning API (:8000)`);
      const data = await res.json();
      setQuestions(Array.isArray(data?.questions) ? data.questions : []);
      setTotal(Number(data?.pagination?.total ?? 0));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load question bank");
    } finally {
      setLoading(false);
    }
  }, [selectedTopic, search]);

  useEffect(() => {
    void loadTopics();
  }, [loadTopics]);

  useEffect(() => {
    const t = window.setTimeout(() => void loadQuestions(), 180);
    return () => window.clearTimeout(t);
  }, [loadQuestions]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPrompt.trim() || !newTopic.trim()) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(resolveApiUrl("/api/math/questions"), {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          topic: newTopic.trim(),
          prompt: newPrompt.trim(),
          expected_answer: newAnswer.trim(),
          explanation: newExplanation.trim() || undefined,
          latex: newLatex.trim() || undefined,
          difficulty: newDifficulty,
          tags: newTags
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          source: "custom",
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      setNewPrompt("");
      setNewLatex("");
      setNewAnswer("");
      setNewExplanation("");
      setNewTags("");
      setShowAdd(false);
      setNotice("Question added to custom bank and DB.");
      void loadTopics();
      void loadQuestions();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save question");
    } finally {
      setSaving(false);
    }
  };

  const handleSyncShownToMathCanvas = async () => {
    if (questions.length === 0) return;
    setBulkSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const payload = questions.slice(0, 50).map((q) => ({
        topic: q.topic || "Algebra",
        difficulty: q.difficulty <= 1 ? "Easy" : q.difficulty >= 4 ? "Hard" : "Medium",
        question: q.latex ? `${q.prompt}\n$$${q.latex}$$` : q.prompt,
        answer: q.expected_answer || "",
        solution: q.explanation || "",
        tips: q.tags || [],
      }));
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/sync-bulk"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questions: payload }),
      });
      if (!res.ok) throw new Error(await res.text());
      const out = await res.json();
      setNotice(
        `Synced ${out.added ?? 0} question(s) into sharp-volta MathCanvas (${out.skipped ?? 0} already present).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk sync failed");
    } finally {
      setBulkSyncing(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      const res = await fetch(resolveApiUrl(`/api/math/questions/${id}`), {
        method: "DELETE",
        headers: authHeaders(),
      });
      if (!res.ok) throw new Error(await res.text());
      setQuestions((prev) => prev.filter((q) => q.id !== id));
      setTotal((t) => Math.max(0, t - 1));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleSendToMathCanvas = async (q: BankQuestion) => {
    setSendingId(q.id);
    setError(null);
    setNotice(null);
    const diffLabel = q.difficulty <= 1 ? "Easy" : q.difficulty >= 4 ? "Hard" : "Medium";
    try {
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/sync-question"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: q.topic || "Algebra",
          difficulty: diffLabel,
          question: q.latex ? `${q.prompt}\n$$${q.latex}$$` : q.prompt,
          answer: q.expected_answer || "",
          solution: q.explanation || "",
          tips: q.tags || [],
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      setNotice(`Sent "${q.prompt.slice(0, 52)}…" to sharp-volta MathCanvas Practice Drawer.`);
      onSentToCanvas?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send question to MathCanvas");
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/math-tutor"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border/60 bg-card/70 text-muted-foreground hover:text-foreground"
            title="Back to Math Tutor"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <Database className="h-5 w-5 text-primary" />
              <h1 className="text-xl font-semibold tracking-tight">Math Question Bank</h1>
              <Badge variant="secondary" className="rounded-full">
                {total} questions
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Browse built-in banks or add custom questions for Math Canvas practice and the Learning Agent.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => void loadQuestions()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleSyncShownToMathCanvas()}
            disabled={bulkSyncing || questions.length === 0}
          >
            <Send className="mr-1.5 h-3.5 w-3.5" />
            {bulkSyncing ? "Syncing…" : `Sync Shown (${Math.min(50, questions.length)}) → MathCanvas`}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setShowImport((v) => !v)}>
            <Upload className="mr-1.5 h-3.5 w-3.5" />
            Import / Export
          </Button>
          <Button size="sm" onClick={() => setShowAdd((v) => !v)}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Add Question
          </Button>
        </div>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
          {error}
        </div>
      ) : null}

      {showAdd ? (
        <Card className="p-5">
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-3">
            <h2 className="text-sm font-semibold">Add custom question</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Topic</label>
                <input
                  value={newTopic}
                  onChange={(e) => setNewTopic(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                  placeholder="Algebra, Calculus, Linear Algebra..."
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Expected Answer</label>
                <input
                  value={newAnswer}
                  onChange={(e) => setNewAnswer(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                  placeholder="e.g. 6 or x^2 + C"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Difficulty (1-5)</label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={newDifficulty}
                  onChange={(e) => setNewDifficulty(Number(e.target.value))}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">Prompt</label>
              <textarea
                rows={2}
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="Write the math problem prompt..."
                required
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">LaTeX (optional)</label>
                <input
                  value={newLatex}
                  onChange={(e) => setNewLatex(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 font-mono text-xs"
                  placeholder="\\int_0^1 x^2 \\, dx"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Tags (comma-separated)</label>
                <input
                  value={newTags}
                  onChange={(e) => setNewTags(e.target.value)}
                  className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
                  placeholder="exam, derivatives, chain-rule"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">Explanation (optional)</label>
              <textarea
                rows={2}
                value={newExplanation}
                onChange={(e) => setNewExplanation(e.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                placeholder="Step-by-step solution..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowAdd(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? "Saving..." : "Save Question"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {showImport ? (
        <LearningImportExportCard
          onImported={() => {
            void loadTopics();
            void loadQuestions();
          }}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search prompts, topics, explanations..."
            className="w-full rounded-xl border border-border/60 bg-card/70 py-2 pl-9 pr-3 text-xs outline-none focus:border-primary/60"
          />
        </div>
        <select
          value={selectedTopic}
          onChange={(e) => setSelectedTopic(e.target.value)}
          className="rounded-xl border border-border/60 bg-card/70 px-3 py-2 text-xs outline-none"
        >
          <option value="">All topics ({topics.reduce((a, b) => a + b.count, 0)})</option>
          {topics.map((t) => (
            <option key={t.topic} value={t.topic}>
              {t.topic} ({t.count})
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {questions.map((q) => (
          <Card key={q.id} className="flex flex-col justify-between gap-3 p-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary" className="text-[10px]">
                    {q.topic}
                  </Badge>
                  <Badge variant="outline" className="text-[10px]">
                    L{q.difficulty}
                  </Badge>
                  {q.source ? (
                    <span className="text-[10px] text-muted-foreground">{q.source}</span>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleSendToMathCanvas(q)}
                    disabled={sendingId === q.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2 py-1 text-[10px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                    title="Send this problem into sharp-volta MathCanvas Studio"
                  >
                    <Send className="h-3 w-3" />
                    {sendingId === q.id ? "Sending…" : "MathCanvas"}
                  </button>
                  {(q.source || "").startsWith("custom") || (q.source || "").startsWith("agent") ? (
                    <button
                      type="button"
                      onClick={() => void handleDelete(q.id)}
                      className="rounded-lg p-1.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                      title="Delete custom question"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>
              <p className="text-sm font-medium leading-snug text-foreground">{q.prompt}</p>
              {q.expected_answer ? (
                <p className="text-xs text-muted-foreground">
                  Answer: <code className="rounded bg-muted px-1 py-0.5 text-foreground">{q.expected_answer}</code>
                </p>
              ) : null}
              {q.explanation ? (
                <p className="text-xs text-muted-foreground/85">{q.explanation}</p>
              ) : null}
            </div>
          </Card>
        ))}
        {!loading && questions.length === 0 ? (
          <div className="col-span-full rounded-xl border border-border/60 p-8 text-center text-xs text-muted-foreground">
            No questions match this filter. Click "Add Question" or "Import JSON" to add some.
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default MathQuestionBankPage;
