import { Suspense, lazy, useRef, useState } from "react";
import { Link } from "react-router";
import {
  BookOpen,
  BookOpenCheck,
  Check,
  Copy,
  FileAudio,
  Layers,
  Loader2,
  PenTool,
  RefreshCw,
  Settings,
  Sparkles,
  Upload,
} from "lucide-react";
import { learningApiUrl } from "@/api/learnHarnessClient";
import { ReadModeDrawer } from "@/components/notes/ReadModeDrawer";
import { CALT_NOTE_GENERATION_PROMPT } from "@/figures/notePrompt";

const LectureNotesPage = lazy(() =>
  import("@/pages/study/LectureNotesPage").then((m) => ({ default: m.LectureNotesPage })),
);

/**
 * Single Unified Notes Library (/notes) backed by ONE shared notes database (data/notes/):
 * Synced across Focus Notes, Android Phone Hub (:8767), MathCanvas (:8080),
 * Transcript Studio (/studio), and Learn Harness (/learn).
 */
export function FocusUnifiedNotesPage() {
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [readModeOpen, setReadModeOpen] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [syncingQuiz, setSyncingQuiz] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const handleSyncNotesToQuiz = async () => {
    setSyncingQuiz(true);
    setSyncMsg(null);
    try {
      const res = await fetch(learningApiUrl("/api/learn/srs/sync-note"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "" }),
      });
      if (res.ok) {
        const d = (await res.json()) as { created_quizzes: number; created_flashcards: number };
        const total = (d.created_quizzes || 0) + (d.created_flashcards || 0);
        setSyncMsg(total > 0 ? `+${total} synced to Cards` : "All notes synced");
        setTimeout(() => setSyncMsg(null), 3500);
      }
    } catch {
      setSyncMsg("Sync failed");
    } finally {
      setSyncingQuiz(false);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(CALT_NOTE_GENERATION_PROMPT);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleSync = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(learningApiUrl("/api/transcripts/library/sync"), {
        method: "POST",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setReloadKey((k) => k + 1);
      setNotice("Synced all notes from shared data/notes/ library.");
    } catch (e) {
      setNotice(e instanceof Error ? `Sync failed: ${e.message}` : "Sync failed");
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setNotice(null);
    let okCount = 0;
    try {
      for (const f of Array.from(files)) {
        const form = new FormData();
        form.append("file", f);
        form.append("folder", "");
        const res = await fetch(learningApiUrl("/api/transcripts/library/upload"), {
          method: "POST",
          body: form,
        });
        if (res.ok) okCount += 1;
      }
      setReloadKey((k) => k + 1);
      setNotice(`Added ${okCount} file(s) to the single shared Notes DB.`);
    } catch (e) {
      setNotice(e instanceof Error ? `Upload failed: ${e.message}` : "Upload failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/90 px-3 py-1.5 text-xs backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-2">
          <BookOpen className="h-4 w-4 text-primary" />
          <span className="font-semibold text-foreground">Notes Library</span>
          <span className="hidden rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400 sm:inline-block">
            Single Notes DB · Synced with Phone, MathCanvas &amp; Learn
          </span>
          {notice && (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
              {notice}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".md,.markdown,.txt,.pdf"
            className="hidden"
            onChange={(e) => {
              void handleUpload(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
            title="Add .md, .txt, or .pdf files to the single shared Notes DB"
          >
            <Upload className="h-3 w-3" /> Add Files
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSync()}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
            title="Rescan data/notes/ and prune stale entries"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            Sync All
          </button>
          <button
            type="button"
            onClick={() => void handleCopyPrompt()}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium ${
              promptCopied
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-border hover:bg-muted"
            }`}
            title="Copy the CALT Focus Master Note Generation Prompt (Markdown, KaTeX, Mermaid, 2D/3D Figure Shorts)"
          >
            {promptCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {promptCopied ? "Prompt Copied" : "Copy Note Prompt"}
          </button>
          <button
            type="button"
            onClick={() => setReadModeOpen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium ${
              readModeOpen
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border-border hover:bg-muted"
            }`}
            title="Offline Read Mode, non-blocking classifier & semantic Notes RAG"
          >
            <BookOpenCheck className="h-3 w-3" /> Read Mode &amp; RAG
          </button>
          <button
            type="button"
            onClick={() => void handleSyncNotesToQuiz()}
            disabled={syncingQuiz}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
            title="Auto-extract Check Yourself MCQs and bold definitions from your notes into Cards & Quiz (FSRS)"
          >
            <Layers className="h-3 w-3" />
            {syncingQuiz ? "Syncing…" : syncMsg ?? "Sync Notes → Quiz"}
          </button>
          <Link
            to="/cards"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
            title="Spaced Repetition Flashcards & Quiz Questions from your Notes"
          >
            <Layers className="h-3 w-3" /> Cards &amp; Quiz
          </Link>
          <Link
            to="/studio"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
            title="Open standalone Transcript Studio (Live Captions, Audio, PDF)"
          >
            <FileAudio className="h-3 w-3" /> Transcript Studio
          </Link>
          <Link
            to="/math-tutor"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
          >
            <PenTool className="h-3 w-3" /> MathCanvas
          </Link>
          <Link
            to="/productivity?tab=settings&section=learning"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
          >
            <Settings className="h-3 w-3" /> Settings
          </Link>
          <Link
            to="/learn"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
          >
            <Sparkles className="h-3 w-3" /> Learn
          </Link>
        </div>
      </div>

      {readModeOpen && <ReadModeDrawer onClose={() => setReadModeOpen(false)} />}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <Suspense
          fallback={
            <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
              Loading Notes Library…
            </div>
          }
        >
          <LectureNotesPage key={reloadKey} />
        </Suspense>
      </div>
    </div>
  );
}

export default FocusUnifiedNotesPage;
