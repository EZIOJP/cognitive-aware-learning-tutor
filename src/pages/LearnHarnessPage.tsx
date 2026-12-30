import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import {
  BookOpen,
  Brain,
  CheckCircle2,
  Database,
  Download,
  Eye,
  FileText,
  GitBranch,
  HelpCircle,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  PenTool,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { MarkdownNote } from "@/components/study/MarkdownNote";
import { MathGridCanvas } from "@/components/math-canvas/MathGridCanvas";
import type { MathCanvasHandle } from "@/components/math-canvas/types";
import {
  learnHarnessApi,
  streamLearnTurn,
  type ActiveCheck,
  type CanvasVerifyResult,
  type GraphIndexAllResult,
  type GraphMapResponse,
  type KnowledgeGraphResponse,
  type LearnProvider,
  type LearnSessionRecord,
  type LearnSessionSummary,
  type NoteTreeNode,
} from "@/api/learnHarnessClient";
import {
  LearnSpeechQueue,
  startVoiceDictation,
  type DictationHandle,
} from "@/lib/learnVoiceLoop";

type InspectorTab = "plan" | "graph" | "map" | "side" | "notes";
type GraphStatusFilter = "" | "gap" | "probed" | "taught" | "mastered";

const CONFIDENCE_LEVELS: Array<{ value: number; label: string; short: string }> = [
  { value: 1, label: "Guess", short: "1 · Guess" },
  { value: 2, label: "Unsure", short: "2 · Unsure" },
  { value: 3, label: "Okay", short: "3 · Okay" },
  { value: 4, label: "Confident", short: "4 · Confident" },
  { value: 5, label: "Certain", short: "5 · Certain" },
];

function flattenNotePaths(nodes: NoteTreeNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.type === "file") {
      if (!n.path.startsWith("rules/")) out.push(n.path);
    } else if (n.children) {
      out.push(...flattenNotePaths(n.children));
    }
  }
  return out;
}

function deterministicShuffleIndices(length: number, seedStr: string): number[] {
  const idx = Array.from({ length }, (_, i) => i);
  let seed = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    seed ^= seedStr.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  for (let i = idx.length - 1; i > 0; i--) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507) >>> 0;
    const j = seed % (i + 1);
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

function computeCalibration(correct: boolean, confidence: number | null): string | null {
  if (confidence == null) return null;
  if (!correct && confidence >= 4) return "Overconfident miss";
  if (correct && confidence <= 2) return "Fragile guess";
  if (correct && confidence >= 4) return "Well-calibrated";
  if (!correct && confidence <= 2) return "Honest gap";
  return "Calibrated";
}

const PHASES: Array<{ id: "probe" | "teach" | "practice"; label: string; desc: string }> = [
  { id: "probe", label: "1. Probe", desc: "Diagnose prior knowledge" },
  { id: "teach", label: "2. Teach", desc: "Mermaid DAG + stepwise checks" },
  { id: "practice", label: "3. Practice", desc: "Adaptive problems + Math Canvas" },
];

/** Hide <<<CHECK/PROBLEM>>> protocol so streamed answers and broken cards don't leak or vanish. */
function visibleHarnessText(raw: string): string {
  return raw.replace(/<<<(?:ACTION|TOOL|PROBLEM|CHECK)\b[\s\S]*?(?:>>>|$)/gi, "").trim();
}

function extractHarnessQuestion(raw: string): string | null {
  const match = raw.match(
    /<<<(?:CHECK|PROBLEM)\b[\s\S]*?"(?:question|prompt)"\s*:\s*"((?:\\.|[^"\\])*)"/i,
  );
  if (!match) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1].replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }
}

function questionLikelyDropped(content: string): boolean {
  return /(quick check|check card|first problem|practice problem)\b/i.test(content);
}

export function LearnHarnessPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [providers, setProviders] = useState<LearnProvider[]>([]);
  const [activeProvider, setActiveProvider] = useState("auto");
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);

  const [sessions, setSessions] = useState<LearnSessionSummary[]>([]);
  const [session, setSession] = useState<LearnSessionRecord | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);

  // New session form
  const [creating, setCreating] = useState(false);
  const [newTopic, setNewTopic] = useState(() => searchParams.get("tag") || "");
  const [newNotePath, setNewNotePath] = useState("");
  const [availableNotes, setAvailableNotes] = useState<string[]>([]);
  const [noteFolders, setNoteFolders] = useState<Array<{ path: string; name: string; depth: number; notes: number }>>([]);
  const [newScopeFolder, setNewScopeFolder] = useState("");

  // Turn composer + self-reported Confidence (1-5)
  const [message, setMessage] = useState("");
  const [thinkOutLoud, setThinkOutLoud] = useState("");
  const [confidence, setConfidence] = useState<number | null>(3);
  const [showThinkBox, setShowThinkBox] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [streamDraft, setStreamDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Interactive Check Card state (MCQ / Recall)
  const [checkSelectedIdx, setCheckSelectedIdx] = useState<number | null>(null);
  const [checkRecallText, setCheckRecallText] = useState("");
  const [revealedCheck, setRevealedCheck] = useState<{
    check: ActiveCheck;
    correct: boolean | null;
    chosenLabel: string;
    calibration: string | null;
  } | null>(null);

  // Committed-solution Practice toggles
  const [showProblemHint, setShowProblemHint] = useState(false);
  const [showProblemSolution, setShowProblemSolution] = useState(false);

  // Inline Math Canvas
  const [showCanvas, setShowCanvas] = useState(false);
  const [verifyingCanvas, setVerifyingCanvas] = useState(false);
  const [verifyResult, setVerifyResult] = useState<CanvasVerifyResult | null>(null);
  const canvasRef = useRef<MathCanvasHandle | null>(null);

  // Right inspector + Graph search/indexing
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("graph");
  const [graph, setGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [graphSearch, setGraphSearch] = useState("");
  const [graphStatus, setGraphStatus] = useState<GraphStatusFilter>("");
  const [indexingGraph, setIndexingGraph] = useState(false);
  const [indexSummary, setIndexSummary] = useState<GraphIndexAllResult | null>(null);
  const [newPropText, setNewPropText] = useState("");

  // Side question state
  const [sideExcerpt, setSideExcerpt] = useState("");
  const [sideQuestion, setSideQuestion] = useState("");
  const [sideBusy, setSideBusy] = useState(false);

  // Voice mode (barge-in TTS queue + local/browser STT dictation)
  const [voiceSpeakEnabled, setVoiceSpeakEnabled] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const speechQueueRef = useRef<LearnSpeechQueue | null>(null);
  const dictationRef = useRef<DictationHandle | null>(null);

  useEffect(() => {
    speechQueueRef.current = new LearnSpeechQueue();
    return () => {
      speechQueueRef.current?.stop();
      dictationRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    const tag = searchParams.get("tag");
    if (tag) setNewTopic((prev) => prev || tag);
  }, [searchParams]);

  useEffect(() => {
    if (!voiceSpeakEnabled) speechQueueRef.current?.stop();
  }, [voiceSpeakEnabled]);

  const toggleDictation = useCallback(() => {
    if (voiceListening) {
      dictationRef.current?.stop();
      dictationRef.current = null;
      setVoiceListening(false);
      return;
    }
    // Barge-in: immediately interrupt agent TTS when learner starts speaking
    speechQueueRef.current?.stop();
    setVoiceListening(true);
    dictationRef.current = startVoiceDictation({
      onTranscript: (text, isFinal) => {
        if (isFinal) {
          setMessage((prev) => (prev ? `${prev} ${text}` : text));
        }
      },
      onEnd: () => {
        dictationRef.current = null;
        setVoiceListening(false);
      },
      onError: (msg) => setError(`Voice STT: ${msg}`),
    });
  }, [voiceListening]);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const refreshGraph = useCallback(
    async (opts?: { topic?: string; q?: string; status?: GraphStatusFilter }) => {
      try {
        const g = await learnHarnessApi.getGraph({
          topic: opts?.topic,
          q: opts?.q ?? (graphSearch.trim() || undefined),
          status: opts?.status !== undefined ? opts.status || undefined : graphStatus || undefined,
          limit: 100,
        });
        setGraph(g);
      } catch {
        // ignore
      }
    },
    [graphSearch, graphStatus],
  );

  const refreshSessions = useCallback(async () => {
    try {
      const [provRes, sessRes, treeRes, folderRes] = await Promise.all([
        learnHarnessApi.providers(),
        learnHarnessApi.listSessions(),
        learnHarnessApi.notesTree().catch(() => ({ tree: [] as NoteTreeNode[] })),
        learnHarnessApi.noteFolders().catch(() => ({ folders: [] })),
      ]);
      setProviders(provRes.providers);
      setSessions(sessRes.sessions);
      setAvailableNotes(flattenNotePaths(treeRes.tree));
      setNoteFolders(folderRes.folders);
      setBackendOnline(true);
    } catch {
      setBackendOnline(false);
    }
  }, []);

  const openSession = useCallback(
    async (id: string) => {
      setLoadingSession(true);
      setError(null);
      setVerifyResult(null);
      setRevealedCheck(null);
      setCheckSelectedIdx(null);
      setCheckRecallText("");
      setShowProblemHint(false);
      setShowProblemSolution(false);
      try {
        const rec = await learnHarnessApi.getSession(id);
        setSession(rec);
        setActiveProvider(rec.provider || "auto");
        setShowCanvas(Boolean(rec.active_problem?.use_canvas));
        void refreshGraph();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load session");
      } finally {
        setLoadingSession(false);
      }
    },
    [refreshGraph],
  );

  useEffect(() => {
    void refreshSessions();
    void refreshGraph();
  }, [refreshSessions, refreshGraph]);

  // Keyboard shortcut Alt+1..5 for rapid Confidence selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key >= "1" && e.key <= "5") {
        e.preventDefault();
        setConfidence(Number(e.key));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Support deep links from Notes (/learn?note=...) and Cards & Quiz (/learn?topic=...&note=...)
  useEffect(() => {
    const noteParam = searchParams.get("note");
    const topicParam = searchParams.get("topic");
    if (noteParam || topicParam) {
      setCreating(true);
      if (noteParam && !noteParam.startsWith("math:")) setNewNotePath(noteParam);
      if (topicParam) {
        setNewTopic(topicParam.slice(0, 120));
      } else if (noteParam && !newTopic) {
        const stem = noteParam.split("/").pop()?.replace(/\.[^.]+$/, "") ?? noteParam;
        setNewTopic(stem.replace(/[_-]+/g, " "));
      }
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, newTopic]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [
    session?.turns.length,
    streamDraft,
    session?.active_check?.id,
    session?.active_problem?.prompt,
  ]);

  const startNewSession = async (
    topicText: string,
    notePath?: string,
    phase: "probe" | "teach" | "practice" = "probe",
    scopeFolder: string = newScopeFolder,
  ) => {
    const cleanTopic = topicText.trim();
    if (!cleanTopic) return;
    setError(null);
    setRevealedCheck(null);
    setCheckSelectedIdx(null);
    setCheckRecallText("");
    setShowProblemHint(false);
    setShowProblemSolution(false);
    try {
      const rec = await learnHarnessApi.createSession({
        topic: cleanTopic,
        phase,
        provider: activeProvider,
        attached_notes: notePath?.trim() ? [notePath.trim()] : [],
        scope_folder: scopeFolder,
      });
      setSession(rec);
      setCreating(false);
      setNewTopic("");
      setNewNotePath("");
      setNewScopeFolder("");
      await refreshSessions();
      void refreshGraph();
      const opener =
        phase === "practice"
          ? `I want to practice "${rec.topic}". Please give me a well-calibrated problem targeting my gaps.`
          : `I want to learn "${rec.topic}". Please start by probing my current understanding with a diagnostic check.`;
      void sendTurnForSession(rec, opener, "", null, null, false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create session");
    }
  };

  const handleCreateSession = async () => {
    await startNewSession(newTopic, newNotePath, "probe");
  };

  const sendTurnForSession = async (
    targetSession: LearnSessionRecord,
    msgText: string,
    thinkText: string,
    confVal: number | null = confidence,
    calibrationTag: string | null = null,
    checkAnswered = false,
  ) => {
    if (!msgText.trim() || streaming) return;
    setStreaming(true);
    setStreamDraft("");
    setError(null);

    // Optimistic user turn
    setSession((prev) =>
      prev && prev.id === targetSession.id
        ? {
            ...prev,
            active_check: checkAnswered ? null : prev.active_check,
            turns: [
              ...prev.turns,
              {
                id: `tmp_${Date.now()}`,
                role: "user",
                phase: prev.phase,
                content: msgText.trim(),
                think_out_loud: thinkText.trim(),
                confidence: confVal,
                calibration: calibrationTag,
              },
            ],
          }
        : prev,
    );

    let accum = "";
    await streamLearnTurn(
      targetSession.id,
      {
        message: msgText.trim(),
        think_out_loud: thinkText.trim(),
        confidence: confVal,
        calibration: calibrationTag,
        check_answered: checkAnswered,
        provider: activeProvider,
      },
      {
        onDelta: (delta) => {
          accum += delta;
          setStreamDraft(accum);
          if (voiceSpeakEnabled) speechQueueRef.current?.pushDelta(delta);
        },
        onDone: (payload) => {
          if (voiceSpeakEnabled) speechQueueRef.current?.flush();
          setSession((prev) =>
            prev
              ? {
                  ...prev,
                  phase: payload.phase,
                  plan_mermaid: payload.plan_mermaid || prev.plan_mermaid,
                  plan_steps: payload.plan_steps?.length ? payload.plan_steps : prev.plan_steps,
                  active_problem: payload.active_problem,
                  active_check: payload.active_check ?? null,
                  calibration_stats: payload.calibration_stats ?? prev.calibration_stats,
                  generated_notes: payload.generated_notes || prev.generated_notes,
                  turns: [...prev.turns, payload.turn],
                }
              : prev,
          );
          if (payload.active_check) {
            setCheckSelectedIdx(null);
            setCheckRecallText("");
          }
          if (payload.active_problem) {
            setShowProblemHint(false);
            setShowProblemSolution(Boolean(payload.active_problem.revealed));
            setShowCanvas(Boolean(payload.active_problem.use_canvas));
          }
          if (payload.plan_mermaid) setInspectorTab("plan");
          setStreamDraft("");
          void refreshGraph();
          void refreshSessions();
        },
        onError: (detail) => {
          setError(detail);
        },
      },
    );
    setStreaming(false);
  };

  const handleSend = () => {
    if (!session || !message.trim() || streaming) return;
    const m = message;
    const t = thinkOutLoud;
    setMessage("");
    setThinkOutLoud("");
    void sendTurnForSession(session, m, t, confidence, null, false);
  };

  const handleSubmitCheck = () => {
    if (!session?.active_check || streaming) return;
    const chk = session.active_check;
    if (chk.mode === "mcq") {
      if (checkSelectedIdx === null || !chk.options?.[checkSelectedIdx]) return;
      const chosenText = chk.options[checkSelectedIdx];
      const correct = checkSelectedIdx === (chk.correct_index ?? 0);
      const cal = computeCalibration(correct, confidence);
      setRevealedCheck({
        check: chk,
        correct,
        chosenLabel: chosenText,
        calibration: cal,
      });
      const tol = thinkOutLoud.trim();
      setThinkOutLoud("");
      setCheckSelectedIdx(null);
      const summary = `[Check (${chk.concept || session.topic}) — ${correct ? "Correct" : "Incorrect"}]: Selected "${chosenText}"`;
      void sendTurnForSession(session, summary, tol, confidence, cal, true);
    } else {
      const answer = checkRecallText.trim();
      if (!answer) return;
      setRevealedCheck({
        check: chk,
        correct: null,
        chosenLabel: answer,
        calibration: null,
      });
      const tol = thinkOutLoud.trim();
      setThinkOutLoud("");
      setCheckRecallText("");
      const summary = `[Recall Check (${chk.concept || session.topic})]: ${answer}`;
      void sendTurnForSession(session, summary, tol, confidence, null, true);
    }
  };

  const handleIndexAllGraph = async () => {
    setIndexingGraph(true);
    setError(null);
    try {
      const res = await learnHarnessApi.indexAllToGraph();
      setIndexSummary(res);
      await refreshGraph();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to index Knowledge Graph");
    } finally {
      setIndexingGraph(false);
    }
  };

  const handleExportSession = async () => {
    if (!session) return;
    try {
      const { filename, markdown } = await learnHarnessApi.exportSession(session.id);
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to export transcript");
    }
  };

  const handleSwitchPhase = async (phase: "probe" | "teach" | "practice") => {
    if (!session) return;
    try {
      const updated = await learnHarnessApi.patchSession(session.id, { phase });
      setSession(updated);
      if (phase === "practice") setShowCanvas(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to switch phase");
    }
  };

  const handleVerifyCanvas = async () => {
    if (!session || !canvasRef.current) return;
    setVerifyingCanvas(true);
    setVerifyResult(null);
    setError(null);
    try {
      const img = await canvasRef.current.exportPng();
      if (!img) {
        setError("Draw your answer on the canvas first.");
        setVerifyingCanvas(false);
        return;
      }
      const paths = await canvasRef.current.exportPaths();
      const expected = session.active_problem?.expected_answer || "";
      const res = await learnHarnessApi.verifyCanvas(session.id, {
        expected_answer: expected,
        canvas_image: img,
        paths_json: paths ? JSON.stringify(paths) : undefined,
      });
      setVerifyResult(res);
      if (res.recognized) {
        setMessage(
          `[Math Canvas OCR: ${res.recognized}] (${res.correct ? "Verified equivalent" : res.detail})`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Canvas verification failed");
    } finally {
      setVerifyingCanvas(false);
    }
  };

  const handleAskSideQuestion = async () => {
    if (!session || !sideQuestion.trim() || sideBusy) return;
    setSideBusy(true);
    setError(null);
    try {
      const entry = await learnHarnessApi.sideChat(
        session.id,
        sideExcerpt.trim() || session.topic,
        sideQuestion.trim(),
      );
      setSession((prev) =>
        prev ? { ...prev, side_threads: [...prev.side_threads, entry] } : prev,
      );
      setSideQuestion("");
      setSideExcerpt("");
      setInspectorTab("side");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Side question failed");
    } finally {
      setSideBusy(false);
    }
  };

  const captureSelectionForSideChat = () => {
    const sel = window.getSelection()?.toString().trim();
    if (sel) {
      setSideExcerpt(sel.slice(0, 350));
      setInspectorTab("side");
    }
  };

  const handleAddProposition = async () => {
    if (!newPropText.trim()) return;
    try {
      await learnHarnessApi.upsertProposition({
        statement: newPropText.trim(),
        topic: session?.topic || "General",
        status: "taught",
      });
      setNewPropText("");
      void refreshGraph({ topic: session?.topic });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add proposition");
    }
  };

  const activeCheckOrder = useMemo(() => {
    const chk = session?.active_check;
    if (!chk || chk.mode !== "mcq" || !chk.options?.length) return [];
    return deterministicShuffleIndices(chk.options.length, `${chk.id}:${chk.question}`);
  }, [session?.active_check]);

  const topGap = useMemo(
    () => (graph?.propositions ?? []).find((p) => p.status === "gap") ?? null,
    [graph?.propositions],
  );

  const [graphMap, setGraphMap] = useState<GraphMapResponse | null>(null);
  const [graphMapLoading, setGraphMapLoading] = useState(false);

  const refreshGraphMap = useCallback(async () => {
    setGraphMapLoading(true);
    try {
      const m = await learnHarnessApi.graphMap(30);
      setGraphMap(m);
    } catch {
      setGraphMap(null);
    } finally {
      setGraphMapLoading(false);
    }
  }, []);

  useEffect(() => {
    if (inspectorTab !== "map") return;
    void refreshGraphMap();
  }, [inspectorTab, graph?.total_chains, refreshGraphMap]);

  const graphVisualMarkdown = useMemo(() => {
    if (!graphMap || graphMap.edges.length === 0) return "";
    const index = new Map(graphMap.nodes.map((n, i) => [n.id, `n${i}`]));
    const lines: string[] = ["flowchart LR"];
    graphMap.nodes.forEach((n, i) => lines.push(`  n${i}["${n.label}"]`));
    graphMap.edges.forEach((e) => {
      const a = index.get(e.from);
      const b = index.get(e.to);
      if (a && b) lines.push(`  ${a} --> ${b}`);
    });
    return `\`\`\`mermaid\n${lines.join("\n")}\n\`\`\``;
  }, [graphMap]);

  const planMarkdown = useMemo(() => {
    if (!session?.plan_mermaid) return "";
    return `\`\`\`mermaid\n${session.plan_mermaid}\n\`\`\``;
  }, [session?.plan_mermaid]);

  return (
    <div className="mx-auto flex h-full max-w-[1440px] flex-col gap-3 p-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold">Learn Harness</h1>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  backendOnline
                    ? "bg-emerald-500/15 text-emerald-400"
                    : backendOnline === false
                      ? "bg-rose-500/15 text-rose-400"
                      : "bg-muted text-muted-foreground"
                }`}
              >
                {backendOnline
                  ? "Learning API :8000"
                  : backendOnline === false
                    ? "Learning API offline"
                    : "Connecting…"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              Probe → Mermaid Plan DAG → Stepwise Teach → Adaptive Practice + Knowledge Graph
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeProvider}
            onChange={(e) => setActiveProvider(e.target.value)}
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
            title="LLM Provider"
          >
            <option value="auto">Provider: Auto</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} {p.configured ? "✓" : "(not set)"}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setVoiceSpeakEnabled((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              voiceSpeakEnabled
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            }`}
            title="Toggle spoken TTS teaching"
          >
            {voiceSpeakEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            Voice
          </button>

          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            New Session
          </button>

          <Link
            to="/knowledge-graph"
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20"
          >
            <GitBranch className="h-3.5 w-3.5" />
            Knowledge Graph
          </Link>

          <Link
            to="/math-tutor"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted"
          >
            <Brain className="h-3.5 w-3.5" />
            Math Tutor
          </Link>
        </div>
      </div>

      {/* Offline Banner */}
      {backendOnline === false && (
        <div className="flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span>
            Python Learning Service (<code>127.0.0.1:8000</code>) is not running. SoftLand &amp;
            Arm enforcement continue independently in C++ <code>calt_enforcer</code>. Start the
            Learning Service to use Learn Harness, Math OCR, and Notes Studio.
          </span>
          <button
            type="button"
            onClick={() => void refreshSessions()}
            className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 px-2.5 py-1 hover:bg-amber-500/20"
          >
            <RefreshCw className="h-3 w-3" /> Retry
          </button>
        </div>
      )}

      {/* New Session Drawer */}
      {creating && (
        <div className="grid gap-3 rounded-xl border border-primary/30 bg-card p-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              What do you want to understand or practice? (Any subject)
            </label>
            <input
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleCreateSession()}
              placeholder="e.g. Eukaryotic Organelles, Eigenvalues, Transformer Attention, Japanese Te-form…"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
              autoFocus
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Attach Note ({availableNotes.length} available)
            </label>
            <input
              list="learnharness-notes-list"
              value={newNotePath}
              onChange={(e) => setNewNotePath(e.target.value)}
              placeholder="Search or pick a note…"
              className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
            />
            <datalist id="learnharness-notes-list">
              {availableNotes.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
          <div className="sm:col-span-3">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Study scope: learn only from one notes folder (optional)
            </label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setNewScopeFolder("")}
                className={`rounded-md border px-2.5 py-1 text-xs transition ${
                  newScopeFolder === ""
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                }`}
              >
                Whole library
              </button>
              {noteFolders
                .filter((f) => f.notes > 0)
                .map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => {
                      setNewScopeFolder(f.path);
                      if (!newTopic.trim()) setNewTopic(f.name.replace(/[_-]+/g, " "));
                    }}
                    title={`data/notes/${f.path} (${f.notes} notes)`}
                    className={`rounded-md border px-2.5 py-1 text-xs transition ${
                      newScopeFolder === f.path
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {f.path} <span className="opacity-60">({f.notes})</span>
                  </button>
                ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-3">
            {topGap ? (
              <button
                type="button"
                onClick={() => {
                  setNewTopic(topGap.statement.slice(0, 120));
                  if (topGap.source_note && !topGap.source_note.startsWith("math:")) {
                    setNewNotePath(topGap.source_note);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200 hover:bg-rose-500/20"
                title={topGap.statement}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Fill Top Gap: {topGap.statement.slice(0, 48)}
                {topGap.statement.length > 48 ? "…" : ""}
              </button>
            ) : (
              <span className="text-[11px] text-muted-foreground">
                Tip: click <strong>Index Notes &amp; Questions</strong> in the Graph tab to surface gaps automatically.
              </span>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void startNewSession(newTopic, newNotePath, "practice")}
                disabled={!newTopic.trim()}
                className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
              >
                Jump to Practice
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSession()}
                disabled={!newTopic.trim()}
                className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                Start Probing
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Main 3-Column Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Left: Sessions List */}
        <aside className="flex flex-col rounded-xl border border-border bg-card p-3 lg:col-span-2">
          <div className="mb-2 flex items-center justify-between text-xs font-semibold text-muted-foreground">
            <span>Sessions ({sessions.length})</span>
            <button
              type="button"
              onClick={() => void refreshSessions()}
              className="rounded p-1 hover:bg-muted"
              title="Refresh"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto">
            {sessions.length === 0 && (
              <p className="py-6 text-center text-xs text-muted-foreground">
                No sessions yet. Click <strong>New Session</strong> to begin.
              </p>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => void openSession(s.id)}
                className={`group flex cursor-pointer items-start justify-between gap-1 rounded-lg px-2.5 py-2 text-xs transition ${
                  session?.id === s.id
                    ? "bg-primary/15 text-primary"
                    : "hover:bg-muted/70 text-foreground"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{s.title}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span className="uppercase">{s.phase}</span>
                    <span>·</span>
                    <span>{s.turn_count} turns</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void learnHarnessApi.deleteSession(s.id).then(() => {
                      if (session?.id === s.id) setSession(null);
                      void refreshSessions();
                    });
                  }}
                  className="opacity-0 group-hover:opacity-100 rounded p-1 text-muted-foreground hover:text-rose-400"
                  title="Delete session"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </aside>

        {/* Center: Active Lesson / Practice Loop */}
        <section className="flex min-h-[540px] flex-col rounded-xl border border-border bg-card lg:col-span-6">
          {/* Phase Stepper */}
          {session && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-1.5">
                {PHASES.map((p) => {
                  const active = session.phase === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => void handleSwitchPhase(p.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted/60 text-muted-foreground hover:text-foreground"
                      }`}
                      title={p.desc}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {session.scope_folder && (
                  <span
                    className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200"
                    title="The tutor teaches only from this notes folder"
                  >
                    Scope: {session.scope_folder}
                  </span>
                )}
                {session.calibration_stats && session.calibration_stats.total_rated > 0 && (
                  <span
                    className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200"
                    title="Confidence calibration across this session"
                  >
                    Calibrated {session.calibration_stats.well_calibrated}/
                    {session.calibration_stats.total_rated}
                    {session.calibration_stats.overconfident_misses > 0
                      ? ` · ${session.calibration_stats.overconfident_misses} overconf.`
                      : ""}
                  </span>
                )}
                <button
                  type="button"
                  onClick={captureSelectionForSideChat}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
                  title="Highlight any text in the lesson and click to ask a non-blocking side question"
                >
                  <HelpCircle className="h-3 w-3" /> Side Q
                </button>
                <button
                  type="button"
                  onClick={() => setShowCanvas((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] ${
                    showCanvas
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border hover:bg-muted"
                  }`}
                >
                  <PenTool className="h-3 w-3" /> Canvas
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportSession()}
                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
                  title="Export session transcript (answers, confidence, think-out-loud, plan) as Markdown"
                >
                  <Download className="h-3 w-3" /> Export
                </button>
              </div>
            </div>
          )}

          {/* Transcript */}
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {loadingSession && (
              <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading session…
              </div>
            )}

            {!loadingSession && !session && (
              <div className="flex h-full flex-col items-center justify-center gap-3 py-16 text-center">
                <Sparkles className="h-10 w-10 text-primary/60" />
                <div className="max-w-md space-y-1">
                  <h2 className="text-base font-semibold">Start a Learning Harness Session</h2>
                  <p className="text-xs text-muted-foreground">
                    The agent probes your current mental model, builds a Mermaid dependency DAG,
                    teaches step-by-step with &ldquo;Think out loud&rdquo; checks, and practices with
                    inline Math Canvas + SymPy verification.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  className="rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
                >
                  Create First Session
                </button>
              </div>
            )}

            {session?.turns.map((t) => (
              <div
                key={t.id}
                className={`rounded-xl border p-3.5 text-sm ${
                  t.role === "user"
                    ? "ml-8 border-primary/25 bg-primary/5"
                    : "mr-4 border-border bg-background/70"
                }`}
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
                  <span className="font-semibold uppercase tracking-wide">
                    {t.role === "user" ? "You" : `Agent · ${t.phase}`}
                  </span>
                  {t.role === "user" && (t.confidence != null || t.calibration) && (
                    <div className="flex items-center gap-1.5">
                      {t.confidence != null && (
                        <span className="rounded-full border border-border bg-background/80 px-2 py-0.5 text-[10px] font-medium text-foreground">
                          Conf {t.confidence}/5 ·{" "}
                          {CONFIDENCE_LEVELS.find((c) => c.value === t.confidence)?.label ?? ""}
                        </span>
                      )}
                      {t.calibration && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            t.calibration.toLowerCase().includes("overconfident")
                              ? "bg-rose-500/20 text-rose-300"
                              : t.calibration.toLowerCase().includes("fragile")
                                ? "bg-amber-500/20 text-amber-200"
                                : "bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {t.calibration}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                {t.think_out_loud && (
                  <div className="mb-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 text-xs text-amber-200/90">
                    <span className="font-semibold">Think out loud:</span> {t.think_out_loud}
                  </div>
                )}
                <MarkdownNote content={visibleHarnessText(t.content) || t.content} />
                {(() => {
                  const rescued = extractHarnessQuestion(t.content);
                  if (!rescued) return null;
                  if (session?.active_check?.question === rescued) return null;
                  if (session?.active_problem?.prompt === rescued) return null;
                  return (
                    <div className="mt-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-2 text-sm">
                      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-sky-300">
                        Question
                      </div>
                      <MarkdownNote content={rescued} />
                    </div>
                  );
                })()}
                {t.tool_results && t.tool_results.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {t.tool_results.map((tr, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {tr.name}
                        {typeof tr.result?.path === "string" ? `: ${tr.result.path}` : ""}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {streaming && (
              <div className="mr-4 rounded-xl border border-primary/30 bg-background/80 p-3.5 text-sm">
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase text-primary">
                  <Loader2 className="h-3 w-3 animate-spin" /> Agent thinking…
                </div>
                <MarkdownNote content={visibleHarnessText(streamDraft) || "…"} />
              </div>
            )}

            {/* Last Revealed Check Explanation ("Why" / Committed Reference Answer) */}
            {revealedCheck && (
              <div
                className={`rounded-xl border p-3.5 text-xs ${
                  revealedCheck.correct === true
                    ? "border-emerald-500/35 bg-emerald-500/5"
                    : revealedCheck.correct === false
                      ? "border-rose-500/35 bg-rose-500/5"
                      : "border-sky-500/35 bg-sky-500/5"
                }`}
              >
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {revealedCheck.correct === true
                      ? "✓ Check Correct"
                      : revealedCheck.correct === false
                        ? "✗ Misconception Spotted"
                        : "Reference Answer Revealed"}
                    {revealedCheck.check.concept ? ` · ${revealedCheck.check.concept}` : ""}
                  </span>
                  <div className="flex items-center gap-2">
                    {revealedCheck.calibration && (
                      <span className="rounded-full bg-background/80 px-2 py-0.5 text-[10px] font-medium">
                        {revealedCheck.calibration}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setRevealedCheck(null)}
                      className="text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
                {revealedCheck.check.mode === "mcq" &&
                  revealedCheck.check.options &&
                  revealedCheck.check.correct_index != null && (
                    <div className="mb-1 text-emerald-300">
                      Correct answer:{" "}
                      <strong>{revealedCheck.check.options[revealedCheck.check.correct_index]}</strong>
                    </div>
                  )}
                {revealedCheck.check.reference_answer && (
                  <div className="mb-1.5 rounded-lg border border-border bg-background/70 p-2">
                    <div className="mb-0.5 text-[10px] font-semibold uppercase text-muted-foreground">
                      Committed Reference
                    </div>
                    <MarkdownNote content={revealedCheck.check.reference_answer} />
                  </div>
                )}
                {revealedCheck.check.why && (
                  <div className="text-muted-foreground">
                    <strong className="text-foreground">Why: </strong>
                    {revealedCheck.check.why}
                  </div>
                )}
              </div>
            )}

            {/* Active Interactive Check Card (Broad-spectrum MCQ or Free Recall) */}
            {session?.active_check && !streaming && (
              <div className="rounded-xl border border-violet-500/40 bg-violet-500/5 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-violet-300">
                    {session.active_check.mode === "mcq"
                      ? "Quick Check (Multiple Choice)"
                      : "Think & Recall Check"}
                    {session.active_check.concept ? ` · ${session.active_check.concept}` : ""}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    Rate your confidence below before submitting
                  </span>
                </div>
                <div className="text-sm">
                  <MarkdownNote content={session.active_check.question} />
                </div>

                {session.active_check.mode === "mcq" && session.active_check.options ? (
                  <div className="grid gap-1.5">
                    {activeCheckOrder.map((origIdx, displayIdx) => {
                      const opt = session.active_check?.options?.[origIdx] ?? "";
                      const selected = checkSelectedIdx === origIdx;
                      return (
                        <button
                          key={origIdx}
                          type="button"
                          onClick={() => setCheckSelectedIdx(origIdx)}
                          className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                            selected
                              ? "border-violet-400 bg-violet-500/20 text-foreground"
                              : "border-border bg-background/70 text-foreground hover:border-violet-500/40"
                          }`}
                        >
                          <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-semibold">
                            {String.fromCharCode(65 + displayIdx)}
                          </span>
                          <span>{opt}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <textarea
                    value={checkRecallText}
                    onChange={(e) => setCheckRecallText(e.target.value)}
                    rows={3}
                    placeholder="Explain in your own words before revealing the committed reference answer…"
                    className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-xs"
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div
                    className="flex flex-1 min-w-[200px] max-w-[300px] items-center gap-2.5"
                    title="Self-reported confidence (shortcut: Alt+1 to Alt+5)"
                  >
                    <span className="shrink-0 text-[11px] text-muted-foreground">Confidence:</span>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      step={1}
                      value={confidence ?? 3}
                      onChange={(e) => setConfidence(Number(e.target.value))}
                      className="h-1.5 flex-1 cursor-pointer accent-violet-500"
                    />
                    <span className="w-[82px] shrink-0 text-right text-[11px] font-medium text-violet-200">
                      {confidence ?? 3}/5 ·{" "}
                      {CONFIDENCE_LEVELS.find((c) => c.value === (confidence ?? 3))?.label}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleSubmitCheck}
                    disabled={
                      session.active_check.mode === "mcq"
                        ? checkSelectedIdx === null
                        : !checkRecallText.trim()
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Submit &amp; Reveal Why
                  </button>
                </div>
              </div>
            )}

            {/* Active Practice Problem Card (Committed Hidden Solution) */}
            {session?.active_problem && (
              <div className="rounded-xl border border-sky-500/35 bg-sky-500/5 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-sky-300">Active Practice Problem</span>
                  <div className="flex items-center gap-1.5">
                    {session.active_problem.hint && (
                      <button
                        type="button"
                        onClick={() => setShowProblemHint((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-background/60 px-2 py-0.5 text-[11px] text-sky-200 hover:bg-sky-500/15"
                      >
                        <Lightbulb className="h-3 w-3" />
                        {showProblemHint ? "Hide Hint" : "Show Hint"}
                      </button>
                    )}
                    {(session.active_problem.solution_steps || session.active_problem.expected_answer) && (
                      <button
                        type="button"
                        onClick={() => setShowProblemSolution((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-background/60 px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        <Eye className="h-3 w-3" />
                        {showProblemSolution || session.active_problem.revealed
                          ? "Hide Solution"
                          : "Reveal Committed Solution"}
                      </button>
                    )}
                  </div>
                </div>
                <MarkdownNote content={session.active_problem.prompt} />
                {showProblemHint && session.active_problem.hint && (
                  <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-100">
                    <strong>Hint:</strong> {session.active_problem.hint}
                  </div>
                )}
                {(showProblemSolution || session.active_problem.revealed) && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs space-y-1">
                    <div className="font-semibold text-emerald-300">
                      Committed Answer: {session.active_problem.expected_answer}
                    </div>
                    {session.active_problem.solution_steps && (
                      <MarkdownNote content={session.active_problem.solution_steps} />
                    )}
                  </div>
                )}
              </div>
            )}

            {session &&
              !streaming &&
              !session.active_check &&
              !session.active_problem &&
              (() => {
                const last = [...session.turns].reverse().find((t) => t.role !== "user");
                return Boolean(last && questionLikelyDropped(last.content));
              })() && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                  <div className="font-semibold text-amber-50">The question card did not appear.</div>
                  <p className="mt-1 text-amber-100/80">
                    The tutor referred to a check or problem, but the question itself never showed up.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      void sendTurnForSession(
                        session,
                        "Please show the full question again. The previous question card did not appear.",
                        "",
                        confidence,
                        null,
                        false,
                      )
                    }
                    className="mt-2 rounded-lg bg-amber-500/90 px-3 py-1.5 text-[11px] font-medium text-black hover:bg-amber-400"
                  >
                    Show the question again
                  </button>
                </div>
              )}

            {session && showCanvas && (
              <div className="rounded-xl border border-border bg-background p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold">Inline Math Canvas (ONNX OCR + SymPy)</span>
                  <div className="flex items-center gap-2">
                    <Link
                      to="/math-tutor"
                      className="rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      Open MathCanvas Studio
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleVerifyCanvas()}
                      disabled={verifyingCanvas}
                      className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      {verifyingCanvas ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3 w-3" />
                      )}
                      Recognize &amp; Verify
                    </button>
                  </div>
                </div>
                <div className="h-[260px] w-full overflow-hidden rounded-lg border border-border">
                  <MathGridCanvas ref={canvasRef} />
                </div>
                {verifyResult && (
                  <div
                    className={`mt-2 flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                      verifyResult.correct
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-amber-500/15 text-amber-200"
                    }`}
                  >
                    {verifyResult.correct ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0" />
                    )}
                    <span>
                      Recognized: <code>{verifyResult.recognized || "(empty)"}</code> —{" "}
                      {verifyResult.detail} ({verifyResult.engine})
                    </span>
                  </div>
                )}
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          {/* Composer */}
          {session && (
            <div className="border-t border-border p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  className="flex flex-1 min-w-[200px] max-w-[300px] items-center gap-2.5"
                  title="Self-reported confidence (shortcut: Alt+1 to Alt+5)"
                >
                  <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                    Confidence:
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={5}
                    step={1}
                    value={confidence ?? 3}
                    onChange={(e) => setConfidence(Number(e.target.value))}
                    className="h-1.5 flex-1 cursor-pointer accent-primary"
                  />
                  <span className="w-[82px] shrink-0 text-right text-[11px] font-medium text-foreground">
                    {confidence ?? 3}/5 ·{" "}
                    {CONFIDENCE_LEVELS.find((c) => c.value === (confidence ?? 3))?.label}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowThinkBox((v) => !v)}
                    className="text-[11px] font-medium text-amber-300/90 hover:underline"
                  >
                    {showThinkBox ? "▾ Hide" : "▸ Show"} Think out loud
                  </button>
                  <button
                    type="button"
                    onClick={toggleDictation}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] ${
                      voiceListening
                        ? "bg-rose-500/20 text-rose-300"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {voiceListening ? <MicOff className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
                    {voiceListening ? "Listening…" : "Dictate"}
                  </button>
                </div>
              </div>
              {showThinkBox && (
                <textarea
                  value={thinkOutLoud}
                  onChange={(e) => setThinkOutLoud(e.target.value)}
                  rows={2}
                  placeholder="Think out loud: share your intuition, uncertainty, or step-by-step reasoning…"
                  className="w-full resize-none rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-1.5 text-xs placeholder:text-muted-foreground/70"
                />
              )}
              <div className="flex gap-2">
                <input
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder="Type your answer, prediction, or question…"
                  className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm"
                  disabled={streaming}
                />
                <button
                  type="button"
                  onClick={handleSend}
                  disabled={streaming || !message.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
                >
                  {streaming ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  Send
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Right: Dockable Inspector (Plan DAG / Knowledge Graph / Side Questions / Notes) */}
        <aside className="flex flex-col rounded-xl border border-border bg-card lg:col-span-4">
          <div className="flex border-b border-border text-xs">
            {(
              [
                ["plan", "Plan", GitBranch],
                ["graph", "Graph", Brain],
                ["map", "Map", Sparkles],
                ["side", "Side Qs", MessageSquarePlus],
                ["notes", "Notes", BookOpen],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setInspectorTab(id)}
                className={`flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2.5 font-medium transition ${
                  inspectorTab === id
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 text-xs">
            {inspectorTab === "plan" && (
              <div className="space-y-3">
                {planMarkdown ? (
                  <>
                    <div className="rounded-lg border border-border bg-background p-2">
                      <MarkdownNote content={planMarkdown} />
                    </div>
                    {session?.plan_steps && session.plan_steps.length > 0 && (
                      <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
                        {session.plan_steps.map((step, idx) => (
                          <li key={idx} className="text-foreground">
                            {step}
                          </li>
                        ))}
                      </ol>
                    )}
                  </>
                ) : (
                  <p className="py-8 text-center text-muted-foreground">
                    The Teacher generates a validated Mermaid dependency DAG automatically after the
                    Prober finishes diagnosing your starting point.
                  </p>
                )}
              </div>
            )}

            {inspectorTab === "graph" && (
              <div className="space-y-3">
                {/* Unified One-Click Indexer (Notes + FSRS Cards/Quizzes + Math Bank) */}
                <div className="rounded-lg border border-primary/25 bg-primary/5 p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-foreground">Unified Knowledge Graph</div>
                      <div className="text-[10px] text-muted-foreground">
                        {graph?.total_propositions ?? 0} propositions · {graph?.total_chains ?? 0}{" "}
                        chains
                        {graph?.status_counts
                          ? ` · ${graph.status_counts.gap} gaps · ${graph.status_counts.mastered} mastered`
                          : ""}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleIndexAllGraph()}
                        disabled={indexingGraph}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                        title="Index all Markdown notes, FSRS flashcards/quizzes, and Math Question Bank into your Knowledge Graph"
                      >
                        {indexingGraph ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Database className="h-3 w-3" />
                        )}
                        {indexingGraph ? "Syncing…" : "Sync Notes"}
                      </button>
                    </div>
                  </div>
                  {indexSummary && (
                    <div className="rounded bg-background/80 px-2 py-1 text-[10px] text-emerald-300">
                      Indexed {indexSummary.notes_scanned} notes, {indexSummary.cards_scanned} FSRS
                      cards/quizzes &amp; {indexSummary.math_questions_scanned} math problems (+
                      {indexSummary.note_propositions_added +
                        indexSummary.card_propositions_added +
                        indexSummary.math_propositions_added}{" "}
                      new, +{indexSummary.chains_added} chains).
                    </div>
                  )}
                </div>

                {/* Search + Status Filter Pills */}
                <div className="space-y-1.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                      value={graphSearch}
                      onChange={(e) => {
                        const val = e.target.value;
                        setGraphSearch(val);
                        void refreshGraph({ q: val, status: graphStatus });
                      }}
                      placeholder="Filter propositions or topics…"
                      className="w-full rounded-lg border border-border bg-background py-1.5 pl-8 pr-2.5 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        ["", "All"],
                        ["gap", `Gaps (${graph?.status_counts?.gap ?? 0})`],
                        ["probed", "Probed"],
                        ["taught", "Taught"],
                        ["mastered", "Mastered"],
                      ] as Array<[GraphStatusFilter, string]>
                    ).map(([st, label]) => (
                      <button
                        key={st || "all"}
                        type="button"
                        onClick={() => {
                          setGraphStatus(st);
                          void refreshGraph({ q: graphSearch, status: st });
                        }}
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                          graphStatus === st
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Quick manual proposition add */}
                <div className="flex gap-1.5">
                  <input
                    value={newPropText}
                    onChange={(e) => setNewPropText(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void handleAddProposition()}
                    placeholder="Add a proposition or concept…"
                    className="flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddProposition()}
                    className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-muted"
                  >
                    Add
                  </button>
                </div>

                <div className="space-y-1.5">
                  {(graph?.propositions ?? []).length === 0 && (
                    <p className="py-6 text-center text-muted-foreground">
                      No matching propositions yet. Click <strong>Index Notes &amp; Qs</strong> above
                      to populate your Knowledge Graph from your notes, quizzes, and math bank.
                    </p>
                  )}
                  {(graph?.propositions ?? []).map((p) => (
                    <div
                      key={p.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background/60 p-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-foreground">{p.statement}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                          <span
                            className={`rounded px-1.5 py-0.5 font-medium uppercase ${
                              p.status === "mastered"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : p.status === "gap"
                                  ? "bg-rose-500/15 text-rose-300"
                                  : "bg-sky-500/15 text-sky-300"
                            }`}
                          >
                            {p.status}
                          </span>
                          <span>{p.topic}</span>
                          {p.source_kind && (
                            <span className="rounded bg-muted px-1 py-0.5 text-[9px] uppercase">
                              {p.source_kind}
                            </span>
                          )}
                          <span>· {Math.round(p.mastery * 100)}%</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            void startNewSession(
                              p.statement.slice(0, 110),
                              p.source_note && !p.source_note.startsWith("math:")
                                ? p.source_note
                                : undefined,
                              p.status === "gap" ? "probe" : "practice",
                            )
                          }
                          className="inline-flex items-center gap-0.5 rounded border border-primary/35 bg-primary/10 px-1.5 py-1 text-[10px] font-medium text-primary hover:bg-primary/20"
                          title={
                            p.status === "gap"
                              ? "Launch a Probe → Teach session to repair this gap"
                              : "Practice this concept"
                          }
                        >
                          <Play className="h-2.5 w-2.5" />
                          {p.status === "gap" ? "Fix" : "Drill"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void learnHarnessApi
                              .deleteProposition(p.id)
                              .then(() => refreshGraph({ q: graphSearch, status: graphStatus }))
                          }
                          className="rounded p-1 text-muted-foreground hover:text-rose-400"
                          title="Delete proposition"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {inspectorTab === "map" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-foreground">Topics &amp; Notes Map</div>
                    <div className="text-[10px] text-muted-foreground">
                      {graphMap
                        ? `${graphMap.nodes.length} nodes · ${graphMap.edges.length} links (topics & notes only)`
                        : "Topics and notes reasoning map"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Link
                      to="/knowledge-graph"
                      className="inline-flex items-center gap-1 rounded-lg bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90"
                    >
                      Full Screen →
                    </Link>
                    <button
                      type="button"
                      onClick={() => void refreshGraphMap()}
                      disabled={graphMapLoading}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                    >
                      {graphMapLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : "Refresh"}
                    </button>
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-background p-2">
                  {graphMapLoading && !graphMap ? (
                    <p className="py-8 text-center text-muted-foreground">Building map…</p>
                  ) : graphVisualMarkdown ? (
                    <MarkdownNote content={graphVisualMarkdown} />
                  ) : (
                    <p className="py-8 text-center text-muted-foreground">
                      No topic or note links yet. Click <strong>Index Notes &amp; Qs</strong> in the
                      Graph tab to build links from your notes and topics.
                    </p>
                  )}
                </div>
              </div>
            )}

            {inspectorTab === "side" && (
              <div className="space-y-3">
                <div className="space-y-1.5 rounded-lg border border-border bg-background p-2.5">
                  <input
                    value={sideExcerpt}
                    onChange={(e) => setSideExcerpt(e.target.value)}
                    placeholder="Highlighted excerpt (or click Side Q after selecting text)"
                    className="w-full rounded border border-border bg-card px-2 py-1 text-xs"
                  />
                  <div className="flex gap-1.5">
                    <input
                      value={sideQuestion}
                      onChange={(e) => setSideQuestion(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void handleAskSideQuestion()}
                      placeholder="Ask a quick side question without derailing the lesson…"
                      className="flex-1 rounded border border-border bg-card px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAskSideQuestion()}
                      disabled={sideBusy || !session || !sideQuestion.trim()}
                      className="rounded bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      {sideBusy ? "…" : "Ask"}
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {(session?.side_threads ?? []).map((st) => (
                    <div key={st.id} className="rounded-lg border border-border bg-background/60 p-2.5">
                      <div className="mb-1 border-l-2 border-primary/50 pl-2 text-[11px] italic text-muted-foreground">
                        {st.selected_text}
                      </div>
                      <div className="mb-1 font-semibold text-foreground">{st.question}</div>
                      <MarkdownNote content={st.answer} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {inspectorTab === "notes" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">Session Notes</span>
                  <Link to="/notes" className="text-primary hover:underline">
                    Open Notes →
                  </Link>
                </div>
                {session?.generated_notes && session.generated_notes.length > 0 ? (
                  <div className="space-y-1.5">
                    {session.generated_notes.map((p) => (
                      <Link
                        key={p}
                        to={`/notes?file=${encodeURIComponent(p)}`}
                        className="flex items-center gap-2 rounded-lg border border-border bg-background/60 px-2.5 py-2 hover:bg-muted"
                      >
                        <FileText className="h-3.5 w-3.5 text-primary" />
                        <span className="truncate">{p}</span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    Ask the Teacher to save a summary note — it writes directly to shared{" "}
                    <code>data/notes/</code> (visible in Focus Notes and synced to your Android
                    phone).
                  </p>
                )}

                {session?.attached_notes && session.attached_notes.length > 0 && (
                  <div className="space-y-1.5 pt-2">
                    <div className="text-[11px] font-semibold text-muted-foreground">
                      Attached Notes
                    </div>
                    {session.attached_notes.map((p) => (
                      <div
                        key={p}
                        className="flex items-center justify-between rounded-lg border border-border bg-background/60 px-2.5 py-1.5"
                      >
                        <span className="truncate">{p}</span>
                        <button
                          type="button"
                          onClick={() =>
                            void learnHarnessApi
                              .importNoteToGraph(p, session.topic)
                              .then(() => refreshGraph({ topic: session.topic }))
                          }
                          className="text-[11px] text-primary hover:underline"
                        >
                          Ingest → Graph
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
export default LearnHarnessPage;
