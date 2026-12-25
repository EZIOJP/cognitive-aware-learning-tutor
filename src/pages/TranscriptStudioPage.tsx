import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  BookOpen,
  FileAudio,
  FilePlus2,
  FileText,
  PenTool,
  Radio,
  RefreshCw,
  Save,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import { TranscriptStudioPanel } from "@/components/notes/TranscriptStudioPanel";
import { learningApiUrl } from "@/api/learnHarnessClient";

interface TranscriptMeta {
  name: string;
  size_bytes: number;
  modified_at: string;
  preview: string;
}

/**
 * Dedicated Transcript Studio route (/studio) with two clean views:
 * 1. Saved Transcripts — standalone file manager to create, edit, save, delete, and convert transcripts.
 * 2. Capture & Pipeline — Live Captions, Audio/PDF upload, Paste, and 3-Stage Notes Pipeline.
 */
export function TranscriptStudioPage() {
  const navigate = useNavigate();
  const [tab, setTab] = useState<"transcripts" | "capture">("transcripts");

  // Saved transcripts state
  const [items, setItems] = useState<TranscriptMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftText, setDraftText] = useState("");
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(learningApiUrl("/api/studio/transcripts"));
      if (res.ok) {
        const data = (await res.json()) as { transcripts: TranscriptMeta[] };
        setItems(data.transcripts || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  async function openTranscript(name: string) {
    setStatusMsg(null);
    setSelectedName(name);
    setDraftName(name);
    try {
      const res = await fetch(learningApiUrl(`/api/studio/transcripts/${encodeURIComponent(name)}`));
      if (res.ok) {
        const data = (await res.json()) as { name: string; text: string };
        setDraftName(data.name);
        setDraftText(data.text);
      }
    } catch {
      setStatusMsg("Failed to load transcript.");
    }
  }

  function startNewTranscript() {
    setSelectedName(null);
    const stamp = new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "-");
    setDraftName(`transcript_${stamp}.txt`);
    setDraftText("");
    setStatusMsg(null);
  }

  async function handleSave() {
    const clean = draftName.trim();
    if (!clean) {
      setStatusMsg("Enter a filename first.");
      return;
    }
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await fetch(learningApiUrl("/api/studio/transcripts"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: clean, text: draftText }),
      });
      if (!res.ok) throw new Error(await res.text());
      const out = (await res.json()) as { name: string };
      setSelectedName(out.name);
      setDraftName(out.name);
      setStatusMsg(`Saved ${out.name}`);
      await loadList();
    } catch (e) {
      setStatusMsg(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(name: string) {
    if (!window.confirm(`Delete transcript "${name}"?`)) return;
    setStatusMsg(null);
    try {
      const res = await fetch(learningApiUrl(`/api/studio/transcripts/${encodeURIComponent(name)}`), {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(await res.text());
      if (selectedName === name) {
        setSelectedName(null);
        setDraftName("");
        setDraftText("");
      }
      setStatusMsg(`Deleted ${name}`);
      await loadList();
    } catch (e) {
      setStatusMsg(`Delete failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function handleGenerateNotes() {
    if (!draftText.trim()) {
      setStatusMsg("Transcript is empty.");
      return;
    }
    setGenerating(true);
    setStatusMsg(null);
    try {
      const title = draftName.replace(/\.(txt|md)$/i, "") || "Transcript Note";
      const res = await fetch(learningApiUrl("/api/studio/generate-from-text"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, text: draftText, folder: "studio", mode: "lecture" }),
      });
      if (!res.ok) throw new Error(await res.text());
      setStatusMsg("Sent to 3-Stage Pipeline — switching to Capture & Pipeline view.");
      setTab("capture");
    } catch (e) {
      setStatusMsg(`Generate failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGenerating(false);
    }
  }

  const filtered = items.filter(
    (it) =>
      !search.trim() ||
      it.name.toLowerCase().includes(search.toLowerCase()) ||
      it.preview.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/90 px-4 py-2 text-xs backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <FileAudio className="h-4 w-4 text-primary" />
            <span className="font-semibold text-foreground">Transcript Studio</span>
          </div>

          <div className="flex items-center rounded-lg border border-border bg-background p-0.5">
            <button
              type="button"
              onClick={() => {
                setTab("transcripts");
                void loadList();
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                tab === "transcripts"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Saved Transcripts ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("capture")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                tab === "capture"
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              Capture &amp; Pipeline
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            to="/notes"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
          >
            <BookOpen className="h-3 w-3" /> Notes Library
          </Link>
          <Link
            to="/math-tutor"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
          >
            <PenTool className="h-3 w-3" /> MathCanvas
          </Link>
          <Link
            to="/productivity?tab=settings&section=learning"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
          >
            <Settings className="h-3 w-3" /> Note Rules
          </Link>
          <Link
            to="/learn"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
          >
            <Sparkles className="h-3 w-3" /> Learn
          </Link>
        </div>
      </div>

      {/* Main Content */}
      {tab === "transcripts" ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Sidebar: Saved Transcript Files */}
          <div className="flex w-72 shrink-0 flex-col border-r border-border bg-card/40">
            <div className="flex items-center gap-1.5 border-b border-border p-2.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search transcripts..."
                  className="w-full rounded-md border border-border bg-background py-1 pl-7 pr-2 text-xs outline-none focus:border-primary"
                />
              </div>
              <button
                type="button"
                onClick={startNewTranscript}
                title="New transcript"
                className="inline-flex items-center justify-center rounded-md border border-primary/40 bg-primary/10 p-1.5 text-primary hover:bg-primary/20"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void loadList()}
                title="Refresh list"
                className="inline-flex items-center justify-center rounded-md border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-2 space-y-1">
              {filtered.length === 0 ? (
                <div className="px-2 py-8 text-center text-xs text-muted-foreground">
                  {items.length === 0
                    ? "No saved transcripts yet. Click + to create one, or record in Capture & Pipeline."
                    : "No transcripts match your search."}
                </div>
              ) : (
                filtered.map((it) => {
                  const active = selectedName === it.name;
                  return (
                    <div
                      key={it.name}
                      onClick={() => void openTranscript(it.name)}
                      className={`group flex cursor-pointer items-start justify-between gap-2 rounded-lg border px-2.5 py-2 transition ${
                        active
                          ? "border-primary/50 bg-primary/10"
                          : "border-transparent hover:border-border hover:bg-muted/50"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-foreground">{it.name}</div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                          {it.preview || "(empty)"}
                        </div>
                        <div className="mt-1 text-[10px] text-muted-foreground/70">
                          {(it.size_bytes / 1024).toFixed(1)} KB · {new Date(it.modified_at).toLocaleDateString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(it.name);
                        }}
                        title="Delete transcript"
                        className="rounded p-1 text-muted-foreground opacity-60 hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Editor Pane */}
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <div className="flex flex-wrap items-center gap-2 pb-3">
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="transcript_name.txt"
                className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm font-medium outline-none focus:border-primary"
              />
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? "Saving..." : "Save File"}
              </button>
              <button
                type="button"
                onClick={() => void handleGenerateNotes()}
                disabled={generating || !draftText.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {generating ? "Sending..." : "Generate Notes →"}
              </button>
              {selectedName && (
                <button
                  type="button"
                  onClick={() => void handleDelete(selectedName)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              )}
            </div>

            {statusMsg && (
              <div className="mb-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground">
                {statusMsg}
              </div>
            )}

            <textarea
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder="Select a saved transcript on the left, or click + to start a new one..."
              className="min-h-0 flex-1 resize-none rounded-xl border border-border bg-card/50 p-3.5 font-mono text-xs leading-relaxed outline-none focus:border-primary"
            />
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-5xl p-4 md:p-6">
            <TranscriptStudioPanel onNoteGenerated={() => navigate("/notes")} />
          </div>
        </div>
      )}
    </div>
  );
}

export default TranscriptStudioPage;
