import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  FileAudio,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
  XCircle,
} from "lucide-react";
import { learningApiUrl, learnHarnessApi, type LearnProvider } from "@/api/learnHarnessClient";
import { NoteDocumentView } from "@/features/note-renderer";

type StageState = "pending" | "running" | "done" | "error";

interface StudioJob {
  id: string;
  kind: string;
  label: string;
  folder: string;
  auto_save: boolean;
  ingest_graph: boolean;
  rules_version: number;
  stage: "capture" | "generate" | "review" | "save" | "done" | "error";
  stages: {
    capture: StageState;
    generate: StageState;
    save: StageState;
  };
  status: "running" | "ready_to_save" | "done" | "error";
  progress: string[];
  transcript_path: string | null;
  draft_markdown: string;
  note_path: string | null;
  error: string | null;
}

interface NoteGenerationRules {
  version: number;
  updated_by: string;
  updated_at?: string;
  last_change_note: string;
  style_preset: string;
  required_sections: string[];
  rules: string[];
  custom_instructions: string;
}

interface TranscriptStudioPanelProps {
  onNoteGenerated?: (notePath: string) => void;
}

const STYLE_PRESETS = [
  { id: "exam_rigorous", label: "Exam Rigorous (derivations + traps)" },
  { id: "cornell", label: "Cornell Study (cues + summary)" },
  { id: "concise_bullet", label: "Concise High-Yield Bullets" },
  { id: "visual_mermaid", label: "Visual First (Mermaid + Intuition)" },
  { id: "custom", label: "Custom" },
];

interface LiveCaptionsStatus {
  windows: boolean;
  deps_ok: boolean;
  live_captions_pid: number | null;
  hint: string;
  running: boolean;
  paused?: boolean;
  segment_count: number;
  preview: string;
  last_saved_path: string | null;
  error: string | null;
}

interface PausedNoteDraft {
  id: string;
  title: string;
  folder: string;
  pasteText: string;
  updatedAt: string;
}

const PAUSED_DRAFTS_KEY = "calt_studio_paused_drafts_v1";

function loadPausedDrafts(): PausedNoteDraft[] {
  try {
    const raw = window.localStorage.getItem(PAUSED_DRAFTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PausedNoteDraft[]) : [];
  } catch {
    return [];
  }
}

const EXTRA_MODEL_PRESETS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "google/gemini-2.5-flash",
  "anthropic/claude-3.7-sonnet",
  "openai/gpt-4o-mini",
  "meta/llama-3.3-70b-instruct",
  "qwen2.5:14b",
];

export function TranscriptStudioPanel({ onNoteGenerated }: TranscriptStudioPanelProps) {
  const [mode, setMode] = useState<"captions" | "upload" | "paste">("captions");
  const [providers, setProviders] = useState<LearnProvider[]>([]);
  const [selectedProvider, setSelectedProvider] = useState("auto");
  const [customModel, setCustomModel] = useState("");
  const [lcStatus, setLcStatus] = useState<LiveCaptionsStatus | null>(null);
  const [lcBusy, setLcBusy] = useState(false);

  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("studio");
  const [contentMode, setContentMode] = useState<"lecture" | "sermon">("lecture");
  const [audioLang, setAudioLang] = useState("auto");
  const [whisperModel, setWhisperModel] = useState("small");
  const [pasteText, setPasteText] = useState("");
  const [pausedDrafts, setPausedDrafts] = useState<PausedNoteDraft[]>(() => loadPausedDrafts());
  const [ingestGraph, setIngestGraph] = useState(true);
  const [autoSave, setAutoSave] = useState(false); // default: pause at Stage 3 Review & Save
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<StudioJob[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [draftEdit, setDraftEdit] = useState("");
  const [savePath, setSavePath] = useState("");
  const [previewRaw, setPreviewRaw] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Final Note Generation Rules (editable by User, AI refine, or LearnHarness Agent)
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesDoc, setRulesDoc] = useState<NoteGenerationRules | null>(null);
  const [newRuleText, setNewRuleText] = useState("");
  const [sectionsInput, setSectionsInput] = useState("");
  const [customInstr, setCustomInstr] = useState("");
  const [stylePreset, setStylePreset] = useState("exam_rigorous");
  const [aiRulePrompt, setAiRulePrompt] = useState("");
  const [rulesBusy, setRulesBusy] = useState(false);

  const loadRules = useCallback(async () => {
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules"));
      if (res.ok) {
        const doc = (await res.json()) as NoteGenerationRules;
        setRulesDoc(doc);
        setStylePreset(doc.style_preset || "exam_rigorous");
        setSectionsInput((doc.required_sections || []).join(", "));
        setCustomInstr(doc.custom_instructions || "");
      }
    } catch {
      // ignore if backend offline
    }
  }, []);

  const pollJobs = useCallback(async () => {
    try {
      const res = await fetch(learningApiUrl("/api/studio/jobs"));
      if (res.ok) {
        const data = (await res.json()) as { jobs: StudioJob[] };
        const list = data.jobs || [];
        setJobs(list);
        if (!activeJobId && list.length > 0) {
          setActiveJobId(list[0].id);
        }
      }
    } catch {
      // ignore
    }
  }, [activeJobId]);

  const loadLiveCaptionsStatus = useCallback(async () => {
    try {
      const res = await fetch(learningApiUrl("/api/studio/live-captions/status"));
      if (res.ok) setLcStatus((await res.json()) as LiveCaptionsStatus);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadRules();
    void pollJobs();
    void loadLiveCaptionsStatus();
    void learnHarnessApi
      .providers()
      .then((r) => setProviders(r.providers))
      .catch(() => {});
  }, [loadRules, pollJobs, loadLiveCaptionsStatus]);

  useEffect(() => {
    if (!lcStatus?.running) return;
    const t = window.setInterval(() => void loadLiveCaptionsStatus(), 1500);
    return () => window.clearInterval(t);
  }, [lcStatus?.running, loadLiveCaptionsStatus]);

  const persistDrafts = useCallback((next: PausedNoteDraft[]) => {
    setPausedDrafts(next);
    try {
      window.localStorage.setItem(PAUSED_DRAFTS_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota errors */
    }
  }, []);

  const handlePauseNoteDraft = () => {
    const text = pasteText.trim();
    if (!text && !title.trim()) return;
    const draft: PausedNoteDraft = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: title.trim() || `Untitled Note ${new Date().toLocaleTimeString()}`,
      folder: folder.trim() || "studio",
      pasteText,
      updatedAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };
    persistDrafts([draft, ...pausedDrafts]);
    setTitle("");
    setPasteText("");
  };

  const handleResumeNoteDraft = (draft: PausedNoteDraft) => {
    let remaining = pausedDrafts.filter((d) => d.id !== draft.id);
    // Auto-park any active unsaved note so nothing is lost when switching notes
    if (pasteText.trim() || title.trim()) {
      remaining = [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: title.trim() || `Untitled Note ${new Date().toLocaleTimeString()}`,
          folder: folder.trim() || "studio",
          pasteText,
          updatedAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
        ...remaining,
      ];
    }
    persistDrafts(remaining);
    setTitle(draft.title);
    setFolder(draft.folder);
    setPasteText(draft.pasteText);
    setMode("paste");
  };

  const handleDeletePausedDraft = (id: string) => {
    persistDrafts(pausedDrafts.filter((d) => d.id !== id));
  };

  const handleStartLiveCaptions = async () => {
    setLcBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/live-captions/start"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto_launch: true }),
      });
      if (!res.ok) throw new Error(await res.text());
      await loadLiveCaptionsStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start Live Captions");
    } finally {
      setLcBusy(false);
    }
  };

  const handlePauseLiveCaptions = async () => {
    setLcBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/live-captions/pause"), { method: "POST" });
      if (!res.ok) throw new Error(await res.text());
      await loadLiveCaptionsStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to pause Live Captions");
    } finally {
      setLcBusy(false);
    }
  };

  const handleResumeLiveCaptions = async () => {
    setLcBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/live-captions/resume"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auto_launch: true }),
      });
      if (!res.ok) throw new Error(await res.text());
      await loadLiveCaptionsStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to resume Live Captions");
    } finally {
      setLcBusy(false);
    }
  };

  const handleStopLiveCaptions = async (generateImmediately: boolean) => {
    setLcBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/live-captions/stop"), { method: "POST" });
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as { text?: string; transcript_path?: string };
      await loadLiveCaptionsStatus();
      const captured = (data.text || "").trim();
      if (!captured) {
        setError("No caption text captured yet. Make sure Windows Live Captions (Win+Ctrl+L) is showing speech.");
        return;
      }
      setPasteText(captured);
      if (generateImmediately) {
        const noteTitle = title.trim() || `Live Captions ${new Date().toLocaleTimeString()}`;
        const gRes = await fetch(learningApiUrl("/api/studio/generate-from-text"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: noteTitle,
            text: captured,
            folder: folder.trim() || "studio",
            provider: selectedProvider,
            model: customModel.trim(),
            ingest_graph: ingestGraph,
            auto_save: autoSave,
          }),
        });
        if (!gRes.ok) throw new Error(await gRes.text());
        const job = (await gRes.json()) as StudioJob;
        setJobs((prev) => [job, ...prev]);
        setActiveJobId(job.id);
      } else {
        setMode("paste");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to stop Live Captions");
    } finally {
      setLcBusy(false);
    }
  };

  useEffect(() => {
    if (!jobs.some((j) => j.status === "running")) return;
    const t = window.setInterval(() => void pollJobs(), 1800);
    return () => window.clearInterval(t);
  }, [jobs, pollJobs]);

  const activeJob = jobs.find((j) => j.id === activeJobId) || jobs[0] || null;

  // Sync draft editor when switching active job or when Stage 2 completes
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.draft_markdown) {
      setDraftEdit(activeJob.draft_markdown);
    }
    const slug = activeJob.label
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_|_$/g, "");
    setSavePath(activeJob.note_path || `${activeJob.folder || "studio"}/${slug || "note"}.md`);
  }, [activeJob?.id, activeJob?.draft_markdown, activeJob?.note_path]);

  const handleUpload = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("title", title.trim() || file.name.replace(/\.[^.]+$/, ""));
      fd.append("folder", folder.trim() || "studio");
      fd.append("provider", selectedProvider);
      fd.append("model", customModel.trim());
      fd.append("ingest_graph", String(ingestGraph));
      fd.append("auto_save", String(autoSave));
      fd.append("mode", contentMode);
      fd.append("language", audioLang);
      fd.append("whisper_model", whisperModel);
      const res = await fetch(learningApiUrl("/api/studio/upload"), {
        method: "POST",
        body: fd,
      });
      if (!res.ok) throw new Error(await res.text());
      const job = (await res.json()) as StudioJob;
      setJobs((prev) => [job, ...prev]);
      setActiveJobId(job.id);
      setTitle("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateFromText = async () => {
    if (!title.trim() || pasteText.trim().length < 10) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/generate-from-text"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          text: pasteText.trim(),
          folder: folder.trim() || "studio",
          provider: selectedProvider,
          model: customModel.trim(),
          ingest_graph: ingestGraph,
          auto_save: autoSave,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const job = (await res.json()) as StudioJob;
      setJobs((prev) => [job, ...prev]);
      setActiveJobId(job.id);
      setTitle("");
      setPasteText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generation failed");
    } finally {
      setBusy(false);
    }
  };

  const handleRegenerateJob = async (jobId: string) => {
    setError(null);
    try {
      const res = await fetch(learningApiUrl(`/api/studio/jobs/${jobId}/regenerate`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: selectedProvider,
          model: customModel.trim(),
          auto_save: false,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const updated = (await res.json()) as StudioJob;
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Regenerate failed");
    }
  };

  const handleSaveStage = async (jobId: string) => {
    setSavingDraft(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl(`/api/studio/jobs/${jobId}/save`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          markdown: draftEdit,
          path: savePath.trim() || undefined,
          ingest_graph: ingestGraph,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const updated = (await res.json()) as StudioJob;
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
      if (updated.note_path && onNoteGenerated) {
        onNoteGenerated(updated.note_path);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleSaveRulesManual = async (nextRules?: string[]) => {
    setRulesBusy(true);
    setError(null);
    try {
      const sections = sectionsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(learningApiUrl("/api/studio/rules"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          style_preset: stylePreset,
          required_sections: sections,
          rules: nextRules ?? rulesDoc?.rules ?? [],
          custom_instructions: customInstr,
          change_note: "Edited manually in Studio Rules",
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const doc = (await res.json()) as NoteGenerationRules;
      setRulesDoc(doc);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save rules");
    } finally {
      setRulesBusy(false);
    }
  };

  const handleRefineRulesWithAi = async () => {
    if (aiRulePrompt.trim().length < 3) return;
    setRulesBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules/refine"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction: aiRulePrompt.trim(),
          provider: selectedProvider,
          model: customModel.trim(),
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const doc = (await res.json()) as NoteGenerationRules;
      setRulesDoc(doc);
      setStylePreset(doc.style_preset || "exam_rigorous");
      setSectionsInput((doc.required_sections || []).join(", "));
      setCustomInstr(doc.custom_instructions || "");
      setAiRulePrompt("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI rule update failed");
    } finally {
      setRulesBusy(false);
    }
  };

  const handleResetRules = async () => {
    setRulesBusy(true);
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules/reset"), { method: "POST" });
      if (res.ok) {
        const doc = (await res.json()) as NoteGenerationRules;
        setRulesDoc(doc);
        setStylePreset(doc.style_preset);
        setSectionsInput(doc.required_sections.join(", "));
        setCustomInstr(doc.custom_instructions);
      }
    } finally {
      setRulesBusy(false);
    }
  };

  const stagePill = (label: string, state: StageState) => (
    <div
      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
        state === "done"
          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
          : state === "running"
            ? "border-primary/40 bg-primary/15 text-primary"
            : state === "error"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : "border-border bg-background/60 text-muted-foreground"
      }`}
    >
      {state === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
      {state === "done" && <CheckCircle2 className="h-3 w-3" />}
      {state === "error" && <XCircle className="h-3 w-3" />}
      <span>{label}</span>
    </div>
  );

  return (
    <div className="space-y-3 rounded-xl border border-primary/25 bg-card p-4 text-xs">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold">
          <FileAudio className="h-4 w-4 text-primary" />
          <span>Transcript Studio · 3-Stage Notes Pipeline</span>
          {rulesDoc && (
            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-medium text-primary">
              Rules v{rulesDoc.version} ({rulesDoc.updated_by})
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setRulesOpen((v) => !v);
              if (!rulesOpen) void loadRules();
            }}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
              rulesOpen
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-background hover:bg-muted"
            }`}
          >
            <Sliders className="h-3 w-3" />
            Final Note Rules
          </button>
          <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
            <button
              type="button"
              onClick={() => setMode("captions")}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                mode === "captions" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              Live Captions
            </button>
            <button
              type="button"
              onClick={() => setMode("upload")}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                mode === "upload" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              Audio / PDF / File
            </button>
            <button
              type="button"
              onClick={() => setMode("paste")}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                mode === "paste" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              Paste Transcript
            </button>
          </div>
        </div>
      </div>

      {/* Extra Model & Provider Switcher (works for Stage 2 Note Generation & AI Rule Updates) */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/70 px-3 py-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
          <Cpu className="h-3.5 w-3.5 text-primary" />
          <span>Model:</span>
        </div>
        <select
          value={selectedProvider}
          onChange={(e) => setSelectedProvider(e.target.value)}
          className="rounded-md border border-border bg-card px-2 py-1 text-xs"
          title="LLM Provider"
        >
          <option value="auto">Provider: Auto</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} {p.configured ? "✓" : "(not configured)"}
            </option>
          ))}
        </select>
        <input
          list="studio-extra-models"
          value={customModel}
          onChange={(e) => setCustomModel(e.target.value)}
          placeholder="Default model (or pick / type any extra model ID…)"
          className="min-w-[240px] flex-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs"
        />
        <datalist id="studio-extra-models">
          {EXTRA_MODEL_PRESETS.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>

      {/* Collapsible Final Note Generation Rules (User + AI + Agent updatable) */}
      {rulesOpen && rulesDoc && (
        <div className="space-y-3 rounded-xl border border-primary/30 bg-background/80 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-foreground">
                Final Note Generation Rules (v{rulesDoc.version})
              </div>
              <div className="text-[10px] text-muted-foreground">
                Last updated by <strong>{rulesDoc.updated_by}</strong> — {rulesDoc.last_change_note}.
                Also updatable directly by the LearnHarness Agent via <code>update_note_rules</code>.
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleResetRules()}
              disabled={rulesBusy}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3" /> Reset defaults
            </button>
          </div>

          {/* Ask AI to update rules */}
          <div className="flex gap-1.5 rounded-lg border border-primary/25 bg-primary/5 p-2">
            <input
              value={aiRulePrompt}
              onChange={(e) => setAiRulePrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleRefineRulesWithAi()}
              placeholder="Tell AI how to update your final note rules (e.g. 'Always add intuition before formulas & a 5-bullet cheat sheet')…"
              className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() => void handleRefineRulesWithAi()}
              disabled={rulesBusy || aiRulePrompt.trim().length < 3}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-[11px] font-medium text-primary-foreground disabled:opacity-50"
            >
              {rulesBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" />}
              Update with AI
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[10px] font-medium text-muted-foreground">
                Style Preset
              </label>
              <select
                value={stylePreset}
                onChange={(e) => setStylePreset(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              >
                {STYLE_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-medium text-muted-foreground">
                Required Sections (comma-separated)
              </label>
              <input
                value={sectionsInput}
                onChange={(e) => setSectionsInput(e.target.value)}
                className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {/* Individual Rules List */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-medium text-muted-foreground">
              Active Rules ({rulesDoc.rules.length})
            </div>
            {rulesDoc.rules.map((r, idx) => (
              <div
                key={idx}
                className="flex items-start justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5"
              >
                <span className="flex-1 text-foreground">
                  {idx + 1}. {r}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next = rulesDoc.rules.filter((_, i) => i !== idx);
                    void handleSaveRulesManual(next);
                  }}
                  className="text-muted-foreground hover:text-rose-400"
                  title="Remove rule"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
            <div className="flex gap-1.5">
              <input
                value={newRuleText}
                onChange={(e) => setNewRuleText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newRuleText.trim()) {
                    const next = [...rulesDoc.rules, newRuleText.trim()];
                    setNewRuleText("");
                    void handleSaveRulesManual(next);
                  }
                }}
                placeholder="Add a rule (e.g. 'Highlight exam traps in blockquotes')…"
                className="flex-1 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newRuleText.trim()) return;
                  const next = [...rulesDoc.rules, newRuleText.trim()];
                  setNewRuleText("");
                  void handleSaveRulesManual(next);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 hover:bg-muted"
              >
                <Plus className="h-3 w-3" /> Add
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[10px] font-medium text-muted-foreground">
              Custom Instructions (optional)
            </label>
            <textarea
              value={customInstr}
              onChange={(e) => setCustomInstr(e.target.value)}
              rows={2}
              placeholder="Extra formatting or domain-specific instructions…"
              className="w-full rounded-lg border border-border bg-card p-2 text-xs"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSaveRulesManual()}
              disabled={rulesBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" /> Save Rules
            </button>
          </div>
        </div>
      )}

      {/* Stage 1: Capture / Source Input */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px]">
        <span className="font-medium text-muted-foreground">Mode:</span>
        <div className="inline-flex rounded-md border border-border p-0.5">
          <button
            type="button"
            onClick={() => setContentMode("lecture")}
            className={`rounded px-2 py-0.5 ${
              contentMode === "lecture" ? "bg-primary/20 text-primary font-medium" : "text-muted-foreground"
            }`}
          >
            Lecture
          </button>
          <button
            type="button"
            onClick={() => setContentMode("sermon")}
            className={`rounded px-2 py-0.5 ${
              contentMode === "sermon" ? "bg-amber-500/20 text-amber-300 font-medium" : "text-muted-foreground"
            }`}
            title="Auto-detect & highlight Bible verses with Key Scripture Index"
          >
            Sermon (Bible Verses)
          </button>
        </div>
        <select
          value={audioLang}
          onChange={(e) => setAudioLang(e.target.value)}
          className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px]"
          title="Audio transcription language"
        >
          <option value="auto">Auto / Multilingual</option>
          <option value="en">English</option>
          <option value="hi">Hindi</option>
          <option value="ta">Tamil</option>
          <option value="te">Telugu</option>
          <option value="ml">Malayalam</option>
          <option value="es">Spanish</option>
        </select>
        <select
          value={whisperModel}
          onChange={(e) => setWhisperModel(e.target.value)}
          className="rounded-md border border-border bg-card px-2 py-0.5 text-[11px]"
          title="faster-whisper model size"
        >
          <option value="small">Whisper small (fast)</option>
          <option value="medium">Whisper medium</option>
          <option value="large-v3-turbo">Whisper large-v3-turbo (best multilingual)</option>
        </select>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Note title (e.g. Lecture 04 — Backprop)"
          className="rounded-lg border border-border bg-background px-2.5 py-1.5 sm:col-span-2"
        />
        <input
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="Folder (studio)"
          className="rounded-lg border border-border bg-background px-2.5 py-1.5"
        />
      </div>

      {mode === "captions" ? (
        <div className="space-y-2.5 rounded-lg border border-border bg-background/60 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Radio
                className={`h-4 w-4 ${
                  lcStatus?.running
                    ? "animate-pulse text-rose-400"
                    : lcStatus?.paused
                      ? "text-amber-400"
                      : "text-muted-foreground"
                }`}
              />
              <div>
                <div className="font-medium text-foreground">
                  Windows 11 Live Captions Capture{" "}
                  {lcStatus?.running
                    ? `(${lcStatus.segment_count} segments)`
                    : lcStatus?.paused
                      ? `(Paused · ${lcStatus.segment_count} segments kept)`
                      : ""}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {lcStatus?.hint || "Press Win+Ctrl+L or click Start Live Captions."}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!lcStatus?.running && !lcStatus?.paused ? (
                <button
                  type="button"
                  onClick={() => void handleStartLiveCaptions()}
                  disabled={lcBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
                >
                  {lcBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radio className="h-3.5 w-3.5" />}
                  Start Live Captions
                </button>
              ) : (
                <>
                  {lcStatus?.running ? (
                    <button
                      type="button"
                      onClick={() => void handlePauseLiveCaptions()}
                      disabled={lcBusy}
                      className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                    >
                      <Pause className="h-3 w-3" /> Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleResumeLiveCaptions()}
                      disabled={lcBusy}
                      className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" /> Resume
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleStopLiveCaptions(false)}
                    disabled={lcBusy}
                    className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted"
                  >
                    <Square className="h-3 w-3" /> Stop &amp; Edit Text
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStopLiveCaptions(true)}
                    disabled={lcBusy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Stop &amp; Produce Notes
                  </button>
                </>
              )}
            </div>
          </div>
          {lcStatus?.preview && (
            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-card p-2.5 font-mono text-[11px] text-muted-foreground">
              {lcStatus.preview}
            </pre>
          )}
        </div>
      ) : mode === "upload" ? (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-background/60 p-4 text-center hover:border-primary/60">
          <Upload className="h-5 w-5 text-muted-foreground" />
          <span className="font-medium">
            Stage 1: Drop or upload audio, video, PDF, VTT, SRT, or TXT
          </span>
          <span className="text-[11px] text-muted-foreground">
            Extracts transcript → generates draft using active Final Note Rules → lets you review &amp; save to{" "}
            <code>data/notes/</code>
          </span>
          <input
            type="file"
            className="hidden"
            accept=".mp3,.wav,.m4a,.ogg,.flac,.webm,.mp4,.mkv,.pdf,.txt,.vtt,.srt,.md"
            disabled={busy}
            onChange={(e) => void handleUpload(e.target.files?.[0] ?? null)}
          />
        </label>
      ) : (
        <div className="space-y-2">
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={4}
            placeholder="Stage 1: Paste lecture transcript, captions, or raw study material…"
            className="w-full rounded-lg border border-border bg-background p-2.5"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleGenerateFromText()}
              disabled={busy || !title.trim() || pasteText.trim().length < 10}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              Produce Notes
            </button>
            <button
              type="button"
              onClick={handlePauseNoteDraft}
              disabled={!pasteText.trim() && !title.trim()}
              title="Park this note draft so you can start another note and resume later"
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
            >
              <Pause className="h-3.5 w-3.5" /> Pause Note (Take Another)
            </button>
          </div>
          {pausedDrafts.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-border bg-card/60 p-2.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                Paused Notes ({pausedDrafts.length}) — click to resume
              </div>
              <div className="flex flex-wrap gap-1.5">
                {pausedDrafts.map((d) => (
                  <div
                    key={d.id}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => handleResumeNoteDraft(d)}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary"
                      title={`Resume "${d.title}" (${d.pasteText.length} chars)`}
                    >
                      <Play className="h-3 w-3 text-emerald-400" />
                      <span className="max-w-[160px] truncate">{d.title}</span>
                      <span className="text-[10px] text-muted-foreground">{d.updatedAt}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePausedDraft(d.id)}
                      aria-label={`Delete paused note ${d.title}`}
                      className="ml-0.5 text-muted-foreground hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={!autoSave}
            onChange={(e) => setAutoSave(!e.target.checked)}
          />
          Pause at Stage 3 (Review &amp; edit draft before saving)
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={ingestGraph}
            onChange={(e) => setIngestGraph(e.target.checked)}
          />
          Auto-ingest into LearnHarness Knowledge Graph on save
        </label>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-rose-300">
          {error}
        </div>
      )}

      {/* Active Job 3-Stage Stepper + Stage 2/3 Draft Review & Save */}
      {activeJob && (
        <div className="space-y-3 rounded-xl border border-border bg-background/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-foreground">
              {activeJob.label}{" "}
              <span className="font-normal text-muted-foreground">
                (Rules v{activeJob.rules_version})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {stagePill("1. Capture", activeJob.stages.capture)}
              {stagePill("2. Generate Notes", activeJob.stages.generate)}
              {stagePill("3. Save to Notes", activeJob.stages.save)}
            </div>
          </div>

          <div className="text-[11px] text-muted-foreground">
            {activeJob.error || activeJob.progress[activeJob.progress.length - 1]}
          </div>

          {/* Stage 3 Review, Regenerate & Save Workspace */}
          {Array.isArray((activeJob as unknown as { verses?: { ref: string; verse_text?: string }[] }).verses) &&
            ((activeJob as unknown as { verses?: { ref: string; verse_text?: string }[] }).verses?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px]">
                <span className="font-medium text-amber-300">Detected Scripture:</span>
                {((activeJob as unknown as { verses?: { ref: string; verse_text?: string }[] }).verses ?? []).map(
                  (v, idx) => (
                    <span
                      key={`${v.ref}-${idx}`}
                      title={v.verse_text || v.ref}
                      className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-medium text-amber-100"
                    >
                      {v.ref}
                    </span>
                  ),
                )}
              </div>
            )}
          {activeJob.draft_markdown && (
            <div className="space-y-2 border-t border-border pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-1 items-center gap-2">
                  <span className="text-[11px] font-medium text-muted-foreground">Save path:</span>
                  <input
                    value={savePath}
                    onChange={(e) => setSavePath(e.target.value)}
                    className="flex-1 rounded-md border border-border bg-card px-2 py-1 text-xs"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPreviewRaw((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted"
                  >
                    <Pencil className="h-3 w-3" />
                    {previewRaw ? "Rendered Preview" : "Edit Markdown"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRegenerateJob(activeJob.id)}
                    disabled={activeJob.status === "running"}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                    title="Regenerate draft using latest Final Note Generation Rules"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Regenerate (Latest Rules)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveStage(activeJob.id)}
                    disabled={savingDraft || !draftEdit.trim()}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {savingDraft ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Save className="h-3 w-3" />
                    )}
                    {activeJob.stages.save === "done" ? "Save Updated Note" : "Save Final Note"}
                  </button>
                  {activeJob.note_path && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const r = await fetch(learningApiUrl("/api/learn/srs/generate"), {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ note_path: activeJob.note_path, kind: "mixed", count: 6 }),
                          });
                          const j = await r.json();
                          setError(null);
                          setNotice(`Generated ${j.created?.length ?? 0} flashcards & quiz questions from ${activeJob.note_path}! Open Cards & Quiz to review.`);
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "Failed to generate flashcards");
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
                      title="Generate spaced-repetition flashcards & quiz questions from this saved note"
                    >
                      <Sparkles className="h-3 w-3" />
                      Make Flashcards &amp; Quiz
                    </button>
                  )}
                </div>
              </div>

              {previewRaw ? (
                <textarea
                  value={draftEdit}
                  onChange={(e) => setDraftEdit(e.target.value)}
                  rows={14}
                  className="w-full rounded-lg border border-border bg-card p-3 font-mono text-xs"
                />
              ) : (
                <div className="max-h-[360px] overflow-y-auto rounded-lg border border-border bg-card p-3.5">
                  <NoteDocumentView content={draftEdit} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Recent Jobs Switcher */}
      {jobs.length > 1 && (
        <div className="space-y-1 border-t border-border pt-2">
          <div className="text-[10px] font-semibold text-muted-foreground">Recent Studio Runs</div>
          <div className="flex flex-wrap gap-1.5">
            {jobs.slice(0, 6).map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => setActiveJobId(j.id)}
                className={`rounded-md border px-2 py-1 text-[11px] ${
                  activeJob?.id === j.id
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-background hover:bg-muted"
                }`}
              >
                {j.label} · {j.stage}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
