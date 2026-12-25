import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import {
  BookOpen,
  Cpu,
  Download,
  FileCode2,
  FileSpreadsheet,
  FolderOpen,
  Loader2,
  PenTool,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { learningApiUrl } from "../../../api/learnHarnessClient";

interface FullMathCanvasStatus {
  running: boolean;
  url: string;
  port: number;
  dir: string;
  dir_exists: boolean;
  shared_notes_dir?: string;
  shared_notes_count?: number;
  sharp_volta_question_count?: number;
  ocr_status?: {
    gpu_name?: string;
    cuda_available?: boolean;
    loaded_engine?: string | null;
    xiaomi_downloaded?: boolean;
    device?: string;
  } | null;
  tutor_status?: {
    ollama_url?: string;
    ollama_model?: string;
    ollama_reachable?: boolean;
    providers?: Record<string, { ok?: boolean; detail?: string; model?: string }>;
  } | null;
}

interface LearnProviderItem {
  id: string;
  label: string;
  configured: boolean;
  default_model: string;
}

interface NoteRulesDoc {
  version?: number;
  updated_at?: string;
  updated_by?: string;
  rules_markdown: string;
}

/**
 * Reusable Unified Question Bank Import / Export card.
 * Used in Focus Settings -> Data, Focus Settings -> Learning, and /math-tutor -> Question Bank.
 * Imports into BOTH sharp-volta MathCanvas (:8080) AND Study custom Question Bank (:8000).
 */
export function LearningImportExportCard({
  compact = false,
  onImported,
}: {
  compact?: boolean;
  onImported?: () => void;
}) {
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImportFile = async (file: File) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/import-file"), {
        method: "POST",
        body: form,
      });
      if (!res.ok) throw new Error(await res.text());
      const out = await res.json();
      setNotice(
        `Imported ${out.imported_count ?? 0} question(s) into MathCanvas` +
          (out.mirrored_to_study_bank
            ? ` + ${out.mirrored_to_study_bank} synced to Study Question Bank.`
            : "."),
      );
      onImported?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  const handleImportPaste = async () => {
    if (!pasteText.trim()) return;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/import"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: pasteText,
          filename: "pasted_import.txt",
          mirror_to_study: true,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const out = await res.json();
      setPasteText("");
      setNotice(
        `Imported ${out.imported_count ?? 0} question(s) into MathCanvas` +
          (out.mirrored_to_study_bank
            ? ` + ${out.mirrored_to_study_bank} synced to Study Question Bank.`
            : "."),
      );
      onImported?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Parse & import failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-chrome__card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
            Learning &amp; Math Question Import / Export
          </h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            Drop or paste <code>.json</code>, <code>.csv</code>, <code>.txt</code>, or{" "}
            <code>.md</code> questions — synced to both <strong>MathCanvas Studio</strong> and the{" "}
            <strong>Study Question Bank</strong>.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <a
            href={learningApiUrl("/api/learn/math-canvas/templates/json")}
            download="sample_math_questions.json"
            className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] font-medium hover:bg-muted"
          >
            <FileCode2 className="h-3.5 w-3.5 text-primary" /> Sample JSON
          </a>
          <a
            href={learningApiUrl("/api/learn/math-canvas/templates/csv")}
            download="sample_math_questions.csv"
            className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] font-medium hover:bg-muted"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" /> Sample CSV
          </a>
          <a
            href={learningApiUrl("/api/learn/math-canvas/export/json")}
            download="calt_math_questions_export.json"
            className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] font-medium hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> Export JSON
          </a>
          <a
            href={learningApiUrl("/api/learn/math-canvas/export/csv")}
            download="calt_math_questions_export.csv"
            className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background/40 px-2.5 py-1.5 text-[11px] font-medium hover:bg-muted"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </a>
        </div>
      </div>

      {notice && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Drag & drop file importer */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => fileRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") fileRef.current?.click();
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void handleImportFile(f);
        }}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 ${
          compact ? "py-4" : "py-6"
        } text-center transition ${
          dragOver
            ? "border-primary bg-primary/10"
            : "border-border/60 bg-background/30 hover:border-primary/60 hover:bg-muted/30"
        }`}
      >
        <input
          ref={fileRef}
          type="file"
          accept=".json,.csv,.txt,.md"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleImportFile(f);
            e.target.value = "";
          }}
        />
        <Upload className="mb-1.5 h-5 w-5 text-primary/80" />
        <div className="text-xs font-medium text-foreground">
          {busy ? "Importing…" : "Drag & drop a question file here, or click to browse"}
        </div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">
          Supports .json, .csv, .txt, and Markdown blocks (Question / Topic / Tips / Solution / Answer)
        </div>
      </div>

      {/* Dumb-proof raw text / JSON / CSV paste */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="font-medium text-foreground/85">Or paste questions directly</span>
          <span>Auto-detects Question:/Solution: blocks, JSON, or CSV</span>
        </div>
        <textarea
          rows={compact ? 4 : 5}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={`Question: Evaluate \\int x e^x dx\nTopic: Calculus - Integration\nDifficulty: Medium\nTips: Use integration by parts with u = x, dv = e^x dx.\nSolution: x e^x - e^x + C\nAnswer: e^x(x - 1) + C`}
          className="w-full rounded-xl border border-border/60 bg-background/50 p-3 font-mono text-xs outline-none focus:border-primary/60"
        />
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || !pasteText.trim()}
            onClick={() => void handleImportPaste()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            Parse &amp; Sync to Both Banks
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Unified Focus Settings -> Learning panel:
 * Combines sharp-volta MathCanvas OCR/GPU/Tutor settings, LearnHarness LLM defaults,
 * Shared Notes + Final Note Generation Rules, and Unified Question Import/Export.
 */
export function LearningSettingsPanel() {
  const [status, setStatus] = useState<FullMathCanvasStatus | null>(null);
  const [providers, setProviders] = useState<LearnProviderItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Default LearnHarness / Notes Studio provider & custom model ID
  const [defaultProvider, setDefaultProvider] = useState<string>(() => {
    try {
      return localStorage.getItem("calt:learn-default-provider") || "gemini";
    } catch {
      return "gemini";
    }
  });
  const [defaultModel, setDefaultModel] = useState<string>(() => {
    try {
      return localStorage.getItem("calt:learn-default-model") || "";
    } catch {
      return "";
    }
  });

  // Live probe results for MathCanvas Tutor providers
  const [probeOut, setProbeOut] = useState<Record<string, { ok?: boolean; detail?: string }> | null>(null);

  // Shared Final Note Generation Rules
  const [noteRules, setNoteRules] = useState<NoteRulesDoc | null>(null);
  const [rulesDraft, setRulesDraft] = useState("");
  const [refinePrompt, setRefinePrompt] = useState("");
  const [rulesBusy, setRulesBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [stRes, provRes, rulesRes] = await Promise.allSettled([
        fetch(learningApiUrl("/api/learn/math-canvas/full-status")),
        fetch(learningApiUrl("/api/learn/providers")),
        fetch(learningApiUrl("/api/studio/rules")),
      ]);

      if (stRes.status === "fulfilled" && stRes.value.ok) {
        setStatus((await stRes.value.json()) as FullMathCanvasStatus);
      }
      if (provRes.status === "fulfilled" && provRes.value.ok) {
        const d = await provRes.value.json();
        if (Array.isArray(d?.providers)) setProviders(d.providers);
      }
      if (rulesRes.status === "fulfilled" && rulesRes.value.ok) {
        const r = (await rulesRes.value.json()) as NoteRulesDoc;
        setNoteRules(r);
        setRulesDraft(r.rules_markdown || "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Learning Service (:8000)");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runAction = async (label: string, path: string, body?: Record<string, unknown>) => {
    setActionBusy(label);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(learningApiUrl(path), {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) throw new Error(await res.text());
      const out = await res.json();
      if (path.endsWith("/tutor/probe")) {
        setProbeOut(out.providers || out);
        setNotice("Checked all Math AI Tutor providers.");
      } else {
        setNotice(out.message || `${label} complete.`);
      }
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : `${label} failed`);
    } finally {
      setActionBusy(null);
    }
  };

  const saveDefaultLlm = () => {
    try {
      localStorage.setItem("calt:learn-default-provider", defaultProvider);
      localStorage.setItem("calt:learn-default-model", defaultModel.trim());
      setNotice("Saved default Learning AI provider & model for LearnHarness + Notes Studio.");
    } catch {
      /* ignore */
    }
  };

  const saveRules = async () => {
    setRulesBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules_markdown: rulesDraft, updated_by: "settings" }),
      });
      if (!res.ok) throw new Error(await res.text());
      const out = (await res.json()) as NoteRulesDoc;
      setNoteRules(out);
      setNotice("Updated Final Note Generation Rules (shared across Notes Studio & LearnHarness).");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save note rules");
    } finally {
      setRulesBusy(false);
    }
  };

  const refineRulesWithAi = async () => {
    if (!refinePrompt.trim()) return;
    setRulesBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules/refine"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instruction: refinePrompt.trim(),
          provider: defaultProvider,
          model: defaultModel.trim() || undefined,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const out = (await res.json()) as NoteRulesDoc;
      setNoteRules(out);
      setRulesDraft(out.rules_markdown || "");
      setRefinePrompt("");
      setNotice("AI refined your Final Note Generation Rules.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "AI rule refine failed");
    } finally {
      setRulesBusy(false);
    }
  };

  const resetRules = async () => {
    setRulesBusy(true);
    try {
      const res = await fetch(learningApiUrl("/api/studio/rules/reset"), { method: "POST" });
      if (res.ok) {
        const out = (await res.json()) as NoteRulesDoc;
        setNoteRules(out);
        setRulesDraft(out.rules_markdown || "");
        setNotice("Reset Final Note Generation Rules to defaults.");
      }
    } finally {
      setRulesBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {notice && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* 1. MathCanvas Studio & OCR Engine (sharp-volta) */}
      <div className="settings-chrome__card space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-primary" />
              <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                MathCanvas Studio &amp; Handwriting OCR (sharp-volta)
              </h3>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                  status?.running
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-muted text-muted-foreground"
                }`}
              >
                {status?.running ? "Live :8080" : "Stopped"}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Controls the embedded <code>sharp-volta</code> canvas, Xiaomi-OCR-0 GPU VRAM, and Math
              AI Tutor sidecar.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
            <Link
              to="/math-tutor"
              className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/20"
            >
              <PenTool className="h-3.5 w-3.5" /> Open MathCanvas
            </Link>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border/50 bg-background/35 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Hardware &amp; OCR Engine
            </div>
            <div className="mt-1 text-xs font-medium text-foreground">
              {status?.ocr_status?.gpu_name ||
                (status?.ocr_status?.cuda_available ? "CUDA GPU Ready" : "CPU / On-Demand")}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Loaded: <strong>{status?.ocr_status?.loaded_engine || "none (0 VRAM)"}</strong>
            </div>
          </div>

          <div className="rounded-xl border border-border/50 bg-background/35 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              MathCanvas Question Bank
            </div>
            <div className="mt-1 text-xs font-medium text-foreground">
              {status?.sharp_volta_question_count ?? 0} questions in sharp-volta
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Synced with Study’s 57 banks &amp; custom imports
            </div>
          </div>

          <div className="rounded-xl border border-border/50 bg-background/35 p-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Unified Notes Library
            </div>
            <div className="mt-1 text-xs font-medium text-foreground">
              {status?.shared_notes_count ?? 0} Markdown notes shared
            </div>
            <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
              {status?.shared_notes_dir || "data/notes/"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!status?.running ? (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              onClick={() => void runAction("Start MathCanvas", "/api/learn/math-canvas/start")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" /> Start MathCanvas (:8080)
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(actionBusy)}
              onClick={() => void runAction("Stop MathCanvas", "/api/learn/math-canvas/stop")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs hover:text-rose-400 disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" /> Stop Sidecar
            </button>
          )}

          <button
            type="button"
            disabled={Boolean(actionBusy)}
            onClick={() =>
              void runAction("Load Xiaomi-OCR-0", "/api/learn/math-canvas/ocr/load", {
                engine: "xiaomi",
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/40 px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
          >
            {actionBusy === "Load Xiaomi-OCR-0" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Cpu className="h-3.5 w-3.5 text-emerald-400" />
            )}
            Load Xiaomi-OCR-0
          </button>

          <button
            type="button"
            disabled={Boolean(actionBusy)}
            onClick={() =>
              void runAction("Unload OCR", "/api/learn/math-canvas/ocr/unload")
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
          >
            Unload OCR (Free VRAM)
          </button>

          <button
            type="button"
            disabled={Boolean(actionBusy)}
            onClick={() =>
              void runAction("Probe Tutor Providers", "/api/learn/math-canvas/tutor/probe", {})
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
          >
            {actionBusy === "Probe Tutor Providers" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Check Math AI Providers
          </button>
        </div>

        {probeOut && (
          <div className="grid gap-2 sm:grid-cols-2">
            {Object.entries(probeOut).map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between rounded-lg border border-border/50 bg-background/40 px-3 py-2 text-xs"
              >
                <span className="font-medium capitalize">{k}</span>
                <span className={v?.ok ? "text-emerald-400" : "text-muted-foreground"}>
                  {v?.ok ? `Ready${v.detail ? ` · ${v.detail}` : ""}` : v?.detail || "Unavailable"}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. LearnHarness & Notes Studio AI Defaults */}
      <div className="settings-chrome__card space-y-4">
        <div>
          <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
            Learning AI Provider &amp; Model Defaults
          </h3>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Shared default provider &amp; custom model ID for <strong>Learn Harness</strong> and{" "}
            <strong>Live Captions &amp; Notes Studio</strong> (automatic 429/503 Gemini fallback is
            always on).
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Default Provider
            </label>
            <select
              value={defaultProvider}
              onChange={(e) => setDefaultProvider(e.target.value)}
              className="w-full rounded-lg border border-border/60 bg-background px-3 py-2 text-xs"
            >
              {(providers.length
                ? providers
                : [
                    { id: "gemini", label: "Gemini", configured: true, default_model: "gemini-3.5-flash-lite" },
                    { id: "openrouter", label: "OpenRouter", configured: false, default_model: "" },
                    { id: "nvidia", label: "NVIDIA NIM", configured: false, default_model: "" },
                    { id: "openai_compat", label: "OpenAI-Compatible", configured: false, default_model: "" },
                    { id: "ollama", label: "Local Ollama", configured: true, default_model: "" },
                  ]
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} {p.configured ? "✓" : "(no key)"}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
              Custom Model ID (blank = provider default)
            </label>
            <div className="flex gap-2">
              <input
                value={defaultModel}
                onChange={(e) => setDefaultModel(e.target.value)}
                placeholder="e.g. gemini-3.5-flash-lite, gemini-2.5-flash, qwen2.5:14b"
                className="flex-1 rounded-lg border border-border/60 bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary/60"
              />
              <button
                type="button"
                onClick={saveDefaultLlm}
                className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"
              >
                <Save className="h-3.5 w-3.5" /> Save
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Unified Notes & Final Note Generation Rules */}
      <div className="settings-chrome__card space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-primary" />
              <h3 className="text-[15px] font-semibold tracking-tight text-foreground">
                Unified Notes &amp; Final Note Generation Rules
              </h3>
            </div>
            <p className="mt-1 text-[12px] text-muted-foreground">
              One shared <code>data/notes/</code> library powers <strong>Study Library</strong>,{" "}
              <strong>Live Captions Studio</strong>, <strong>Learn Harness</strong>, and{" "}
              <strong>MathCanvas Notes/Quiz</strong>. Edit rules below or refine them with AI.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Link
              to="/notes"
              className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <FolderOpen className="h-3.5 w-3.5" /> Open Notes
            </Link>
            <button
              type="button"
              disabled={rulesBusy}
              onClick={() => void resetRules()}
              className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Rules
            </button>
          </div>
        </div>

        <div className="flex gap-2">
          <input
            value={refinePrompt}
            onChange={(e) => setRefinePrompt(e.target.value)}
            placeholder="Ask AI to update your note rules (e.g. 'Always add a 3-bullet Exam Pitfalls section and KaTeX summary table')"
            className="flex-1 rounded-lg border border-border/60 bg-background px-3 py-2 text-xs outline-none focus:border-primary/60"
          />
          <button
            type="button"
            disabled={rulesBusy || !refinePrompt.trim()}
            onClick={() => void refineRulesWithAi()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/10 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
          >
            {rulesBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
            AI Refine
          </button>
        </div>

        <textarea
          rows={6}
          value={rulesDraft}
          onChange={(e) => setRulesDraft(e.target.value)}
          className="w-full rounded-xl border border-border/60 bg-background/50 p-3 font-mono text-xs outline-none focus:border-primary/60"
        />

        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            {noteRules?.updated_at
              ? `Last updated ${noteRules.updated_at} (${noteRules.updated_by || "user"})`
              : "Live rules loaded from data/learn_harness/note_generation_rules.json"}
          </span>
          <button
            type="button"
            disabled={rulesBusy}
            onClick={() => void saveRules()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> Save Note Rules
          </button>
        </div>
      </div>

      {/* 4. Unified Question Bank Import / Export */}
      <LearningImportExportCard onImported={() => void loadAll()} />

      {/* 5. Google AI Edge (MediaPipe Tasks) On-Device Models */}
      <EdgeAiModelsCard />
    </div>
  );
}

interface EdgeModelInfo {
  label: string;
  filename: string;
  size_mb: number;
  category?: "vision" | "audio" | "text";
  used_by?: string;
  present: boolean;
  loaded?: boolean;
  sidecar_active?: boolean;
  running?: boolean;
  bytes: number;
  download?: { status?: string; progress?: number; error?: string } | null;
}

interface EdgeStatusResponse {
  mediapipe?: { installed?: boolean; version?: string };
  active_delegate?: string;
  loaded?: Record<string, boolean>;
  active_summary?: {
    total_models: number;
    downloaded_count: number;
    loaded_count: number;
    total_disk_mb: number;
    running_models: { key: string; label: string; category: string; source: string }[];
  };
  models?: Record<string, EdgeModelInfo>;
}

type ModelCategoryFilter = "all" | "vision" | "audio" | "text";

function EdgeAiModelsCard() {
  const [status, setStatus] = useState<EdgeStatusResponse | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [catFilter, setCatFilter] = useState<ModelCategoryFilter>("all");

  const load = useCallback(async () => {
    try {
      const res = await fetch(learningApiUrl("/api/edge/status"));
      if (res.ok) setStatus((await res.json()) as EdgeStatusResponse);
    } catch {
      /* offline */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Auto-poll while any model is actively downloading
  const anyDownloading = Object.values(status?.models ?? {}).some((m) => m.download?.status === "downloading");
  useEffect(() => {
    if (!anyDownloading) return;
    const t = window.setInterval(() => void load(), 1500);
    return () => window.clearInterval(t);
  }, [anyDownloading, load]);

  const startDownload = async (key: string) => {
    setBusyKey(key);
    setNotice(null);
    try {
      const res = await fetch(learningApiUrl("/api/edge/models/download"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_key: key }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotice(`Downloading ${key} in background…`);
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Download failed");
    } finally {
      setBusyKey(null);
    }
  };

  const loadModel = async (key: string) => {
    setBusyKey(`load:${key}`);
    setNotice(null);
    try {
      const res = await fetch(learningApiUrl("/api/edge/models/load"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model_key: key }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { detail?: string };
        throw new Error(d.detail || `HTTP ${res.status}`);
      }
      setNotice(`Loaded ${key} into RAM.`);
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Load failed");
    } finally {
      setBusyKey(null);
    }
  };

  const unloadTarget = async (target: string) => {
    setBusyKey(`unload:${target}`);
    setNotice(null);
    try {
      await fetch(learningApiUrl("/api/edge/unload"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
      setNotice(target === "all" ? "Unloaded all MediaPipe models from RAM." : `Unloaded ${target} from RAM.`);
      await load();
    } finally {
      setBusyKey(null);
    }
  };

  const deleteModel = async (key: string) => {
    setBusyKey(`del:${key}`);
    setNotice(null);
    try {
      const res = await fetch(learningApiUrl(`/api/edge/models/${encodeURIComponent(key)}`), {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setNotice(`Removed ${key} from disk.`);
      await load();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusyKey(null);
    }
  };

  const summary = status?.active_summary;
  const allModels = Object.entries(status?.models ?? {});
  const models = allModels.filter(([, info]) => catFilter === "all" || (info.category ?? "text") === catFilter);

  return (
    <div className="space-y-3 rounded-2xl border border-border/60 bg-card/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <Cpu className="h-4 w-4 text-primary" /> Google MediaPipe &amp; Edge AI Model Manager
          </h3>
          <p className="text-[11px] text-muted-foreground">
            Vision (Object, Pose, Hand, Face, Gesture, Segmenter), Audio (YAMNet), and Text/RAG models.
            {status?.mediapipe?.version ? ` · mediapipe ${status.mediapipe.version}` : ""}
            {summary ? ` · ${summary.downloaded_count}/${summary.total_models} on disk (${summary.total_disk_mb} MB)` : ""}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
          <button
            type="button"
            disabled={busyKey === "unload:all"}
            onClick={() => void unloadTarget("all")}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
          >
            <Square className="h-3 w-3" /> Unload All
          </button>
        </div>
      </div>

      {/* Currently Running banner */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border/50 bg-background/50 px-3 py-2 text-[11px]">
        <span className="font-semibold text-muted-foreground">Currently running:</span>
        {summary && summary.running_models.length > 0 ? (
          summary.running_models.map((rm) => (
            <span
              key={rm.key}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              {rm.label}
              {rm.source === "body_care_sidecar" ? " (Body Care)" : ""}
            </span>
          ))
        ) : (
          <span className="text-muted-foreground">None loaded in RAM (idle · 0 MB active)</span>
        )}
      </div>

      {/* Category filter tabs */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["all", "All"],
            ["vision", "Vision (Object, Pose, Hand, Face)"],
            ["audio", "Audio"],
            ["text", "Text & RAG"],
          ] as [ModelCategoryFilter, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setCatFilter(id)}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
              catFilter === id
                ? "bg-primary text-primary-foreground"
                : "border border-border bg-background/40 text-muted-foreground hover:bg-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && <p className="text-[11px] text-primary">{notice}</p>}

      <div className="grid gap-2 sm:grid-cols-2">
        {models.map(([key, info]) => {
          const dl = info.download;
          const pct = dl?.progress ? Math.round(dl.progress * 100) : 0;
          const isRunning = Boolean(info.running);
          const isInRam = Boolean(info.loaded);
          return (
            <div
              key={key}
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                isRunning ? "border-emerald-500/40 bg-emerald-500/5" : "border-border/50 bg-background/40"
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="truncate font-medium text-foreground">{info.label}</p>
                  {isRunning && (
                    <span className="shrink-0 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                      {info.sidecar_active && !isInRam ? "Sidecar" : "Running"}
                    </span>
                  )}
                </div>
                <p className="truncate text-[10px] text-muted-foreground">
                  ~{info.size_mb} MB · {info.used_by || info.category}
                </p>
                <p className="text-[10px] text-muted-foreground">
                  {info.present
                    ? isInRam
                      ? "Loaded in RAM"
                      : "Downloaded (idle)"
                    : dl?.status === "downloading"
                      ? `Downloading ${pct}%…`
                      : dl?.status === "error"
                        ? `Error: ${dl.error}`
                        : "Not downloaded"}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!info.present ? (
                  <button
                    type="button"
                    disabled={busyKey === key || dl?.status === "downloading"}
                    onClick={() => void startDownload(key)}
                    className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20 disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                    {dl?.status === "downloading" ? `${pct}%` : "Download"}
                  </button>
                ) : (
                  <>
                    {isInRam ? (
                      <button
                        type="button"
                        disabled={busyKey === `unload:${key}`}
                        onClick={() => void unloadTarget(key)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 disabled:opacity-40"
                      >
                        <Square className="h-3 w-3" /> Unload
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyKey === `load:${key}`}
                        onClick={() => void loadModel(key)}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
                      >
                        <Play className="h-3 w-3" /> Load
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyKey === `del:${key}`}
                      onClick={() => void deleteModel(key)}
                      title="Delete model file from disk"
                      aria-label={`Delete ${info.label}`}
                      className="inline-flex items-center rounded-lg border border-border p-1 text-muted-foreground hover:border-rose-500/40 hover:text-rose-400 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default LearningSettingsPanel;
