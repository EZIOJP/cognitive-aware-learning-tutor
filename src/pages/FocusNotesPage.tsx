import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  FileText,
  FileType,
  RefreshCw,
  Search,
  Copy,
  Check,
  ExternalLink,
  BookOpen,
  Pencil,
  Save,
  Plus,
  Sparkles,
  Mic,
  X,
} from "lucide-react";
import { MarkdownNote } from "../components/study/MarkdownNote";
import { NoteDocumentView } from "../features/note-renderer";
import { TranscriptStudioPanel } from "../components/notes/TranscriptStudioPanel";
import { resolveApiUrl } from "../utils/resolveBackendUrl";

const HUB_BASE = "http://127.0.0.1:8767";
const HUB_KEY = "calt-local-wearables";

type NoteEntry = {
  path: string;
  name: string;
  ext: string;
};

type LoadedNote = {
  path: string;
  ext: string;
  text?: string;
  base64?: string;
};

function base64ToBlobUrl(b64: string, mime: string): string {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  return URL.createObjectURL(blob);
}

function prettyName(name: string): string {
  return name
    .replace(/\.(md|markdown|pdf|txt|mmd|mermaid)$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function studyAuthHeaders(): Record<string, string> {
  const token =
    typeof localStorage !== "undefined" ? localStorage.getItem("vocab:auth-token") : null;
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export function FocusNotesPage({
  studioSlot,
}: {
  studioSlot?: React.ReactNode;
}) {
  const navigate = useNavigate();
  const [files, setFiles] = useState<NoteEntry[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "md" | "pdf">("all");

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedNote | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Edit / New Note / Studio drawer state
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [newFilename, setNewFilename] = useState("");
  const [showStudio, setShowStudio] = useState(false);

  const [cache] = useState<Map<string, LoadedNote>>(() => new Map());

  const fetchList = useCallback(
    async (clearCache = false) => {
      setLoadingList(true);
      setListError(null);
      if (clearCache) cache.clear();
      try {
        const res = await fetch(`${HUB_BASE}/api/notes/tree`, {
          headers: { "X-CALT-Wearable-Key": HUB_KEY },
        });
        if (!res.ok) throw new Error(`Hub returned HTTP ${res.status}`);
        const data = await res.json();
        const list: NoteEntry[] = Array.isArray(data?.files) ? data.files : [];
        setFiles(list);
        setSelectedPath((prev) => {
          if (prev && list.some((f) => f.path === prev)) return prev;
          return list[0]?.path ?? null;
        });
      } catch (e) {
        // Fallback to Learning API (:8000) notes tree if hub :8767 is offline
        try {
          const r2 = await fetch(resolveApiUrl("/api/learn/notes/tree"), {
            headers: studyAuthHeaders(),
          });
          if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
          const d2 = await r2.json();
          const list: NoteEntry[] = Array.isArray(d2?.files) ? d2.files : [];
          setFiles(list);
          setSelectedPath((prev) => {
            if (prev && list.some((f) => f.path === prev)) return prev;
            return list[0]?.path ?? null;
          });
        } catch {
          setListError(
            e instanceof Error
              ? e.message
              : "Could not reach CALT hub (:8767) or Learning API (:8000)",
          );
        }
      } finally {
        setLoadingList(false);
      }
    },
    [cache],
  );

  useEffect(() => {
    void fetchList(false);
  }, [fetchList]);

  useEffect(() => {
    setEditing(false);
    setSaveNotice(null);
    if (!selectedPath) {
      setLoaded(null);
      return;
    }
    const cached = cache.get(selectedPath);
    if (cached) {
      setLoaded(cached);
      setFileError(null);
      return;
    }
    let cancelled = false;
    setLoadingFile(true);
    setFileError(null);
    (async () => {
      try {
        let data: Record<string, unknown> | null = null;
        try {
          const res = await fetch(
            `${HUB_BASE}/api/notes/file?path=${encodeURIComponent(selectedPath)}`,
            { headers: { "X-CALT-Wearable-Key": HUB_KEY } },
          );
          if (res.ok) data = await res.json();
        } catch {
          /* fall through to :8000 */
        }
        if (!data || !data.ok) {
          const r2 = await fetch(
            resolveApiUrl(`/api/learn/notes/file?path=${encodeURIComponent(selectedPath)}`),
            { headers: studyAuthHeaders() },
          );
          if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
          data = await r2.json();
        }
        if (!data?.ok) throw new Error(String(data?.detail || "Could not read note"));
        const entry: LoadedNote = {
          path: String(data.path || selectedPath),
          ext: String(data.ext || "").toLowerCase(),
          text: typeof data.text === "string" ? data.text : undefined,
          base64: typeof data.base64 === "string" ? data.base64 : undefined,
        };
        cache.set(selectedPath, entry);
        if (!cancelled) setLoaded(entry);
      } catch (e) {
        if (!cancelled) {
          setFileError(e instanceof Error ? e.message : "Failed to load note");
          setLoaded(null);
        }
      } finally {
        if (!cancelled) setLoadingFile(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedPath, cache]);

  useEffect(() => {
    if (loaded?.ext === "pdf" && loaded.base64) {
      const url = base64ToBlobUrl(loaded.base64, "application/pdf");
      setPdfUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setPdfUrl(null);
    return undefined;
  }, [loaded]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return files.filter((f) => {
      if (filter === "md" && f.ext !== "md" && f.ext !== "markdown") return false;
      if (filter === "pdf" && f.ext !== "pdf") return false;
      if (q && !f.name.toLowerCase().includes(q) && !f.path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [files, query, filter]);

  const handleCopy = async () => {
    if (!loaded?.text) return;
    try {
      await navigator.clipboard.writeText(loaded.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore */
    }
  };

  const persistNote = async (relPath: string, content: string) => {
    setSaving(true);
    setSaveNotice(null);
    try {
      // Primary: Learning API (:8000) writes anywhere under data/notes/
      const res = await fetch(resolveApiUrl("/api/learn/notes/file"), {
        method: "POST",
        headers: studyAuthHeaders(),
        body: JSON.stringify({ path: relPath, text: content }),
      });
      if (!res.ok) {
        // Fallback: hub :8767 for phone_imports/
        const r2 = await fetch(`${HUB_BASE}/api/notes/file`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CALT-Wearable-Key": HUB_KEY,
          },
          body: JSON.stringify({ path: relPath, text: content }),
        });
        if (!r2.ok) throw new Error(await r2.text());
      }
      const next: LoadedNote = {
        path: relPath,
        ext: relPath.split(".").pop()?.toLowerCase() || "md",
        text: content,
      };
      cache.set(relPath, next);
      setLoaded(next);
      setEditing(false);
      setSaveNotice("Saved to data/notes");
      setTimeout(() => setSaveNotice(null), 2000);
    } catch (e) {
      setSaveNotice(e instanceof Error ? `Save failed: ${e.message}` : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleCreateNote = async (e: React.FormEvent) => {
    e.preventDefault();
    let name = newFilename.trim();
    if (!name) return;
    if (!/\.(md|markdown|txt)$/i.test(name)) name += ".md";
    const starter = `# ${prettyName(name)}\n\n`;
    await persistNote(name, starter);
    setShowNew(false);
    setNewFilename("");
    await fetchList(true);
    setSelectedPath(name);
    setDraftText(starter);
    setEditing(true);
  };

  const isMarkdown = loaded?.ext === "md" || loaded?.ext === "markdown";

  return (
    <div className="flex h-full min-h-[calc(100vh-2rem)] w-full gap-4 p-4 md:p-6">
      {/* Left Library Rail */}
      <aside className="flex w-72 shrink-0 flex-col rounded-2xl border border-border/60 bg-card/70 p-3 backdrop-blur-md">
        <div className="mb-3 flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-primary" />
            <h1 className="text-sm font-semibold tracking-tight text-foreground">Notes</h1>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              {files.length}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowStudio((v) => !v)}
              title="Capture & Generate Notes (Transcript Studio)"
              className={`rounded-lg p-1.5 transition ${
                showStudio
                  ? "bg-primary/20 text-primary"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              <Mic className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              title="New markdown note"
              className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void fetchList(true)}
              title="Refresh notes"
              className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {showNew ? (
          <form onSubmit={(e) => void handleCreateNote(e)} className="mb-2.5 flex gap-1.5">
            <input
              value={newFilename}
              onChange={(e) => setNewFilename(e.target.value)}
              placeholder="folder/topic.md"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs outline-none focus:border-primary"
              autoFocus
            />
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
            >
              Add
            </button>
          </form>
        ) : null}

        <div className="relative mb-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notes…"
            className="w-full rounded-xl border border-border/60 bg-background/70 py-1.5 pl-8 pr-3 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/60"
          />
        </div>

        <div className="mb-3 flex gap-1.5">
          {(["all", "md", "pdf"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-medium transition ${
                filter === k
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/60 text-muted-foreground hover:text-foreground"
              }`}
            >
              {k === "all" ? "All" : k.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto pr-0.5">
          {listError ? (
            <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              {listError}
            </div>
          ) : loadingList && files.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">Loading notes…</p>
          ) : filtered.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">No matching notes.</p>
          ) : (
            filtered.map((f) => {
              const active = f.path === selectedPath && !showStudio;
              const isPdf = f.ext === "pdf";
              return (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    setShowStudio(false);
                    setSelectedPath(f.path);
                  }}
                  className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
                    active
                      ? "bg-primary/15 text-foreground ring-1 ring-primary/40"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  }`}
                >
                  {isPdf ? (
                    <FileType className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  ) : (
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-foreground">
                      {prettyName(f.name)}
                    </div>
                    <div className="mt-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                      {f.ext}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Reader / Editor / Studio Pane */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border/60 bg-card/70 backdrop-blur-md">
        {showStudio ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Transcript &amp; Audio Notes Studio</h2>
              <button
                type="button"
                onClick={() => {
                  setShowStudio(false);
                  void fetchList(true);
                }}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {studioSlot ?? (
              <TranscriptStudioPanel
                onNoteGenerated={(notePath) => {
                  setShowStudio(false);
                  void fetchList(true).then(() => {
                    setSelectedPath(notePath);
                  });
                }}
              />
            )}
          </div>
        ) : !selectedPath ? (
          <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
            Pick a note from the left to start reading.
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-5 py-3">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {prettyName(selectedPath.split("/").pop() || selectedPath)}
                </h2>
                <p className="truncate text-[11px] text-muted-foreground">
                  {selectedPath}
                  {saveNotice ? ` · ${saveNotice}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {isMarkdown && loaded?.text != null ? (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(`/learn?note=${encodeURIComponent(selectedPath)}`)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/15 px-2.5 py-1.5 text-xs font-medium text-primary transition hover:bg-primary/25"
                      title="Open this note in the Learning Agent Harness"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Teach with Agent
                    </button>
                    {editing ? (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void persistNote(selectedPath, draftText)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
                        >
                          <Save className="h-3.5 w-3.5" />
                          {saving ? "Saving…" : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditing(false)}
                          className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setDraftText(loaded.text || "");
                          setEditing(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs text-foreground transition hover:bg-muted"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        Edit
                      </button>
                    )}
                  </>
                ) : null}
                {loaded?.text ? (
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs text-foreground transition hover:bg-muted"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copied ? "Copied" : "Copy"}
                  </button>
                ) : null}
                {pdfUrl ? (
                  <a
                    href={pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs text-foreground transition hover:bg-muted"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open PDF
                  </a>
                ) : null}
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {loadingFile ? (
                <div className="p-6 text-sm text-muted-foreground">Loading note…</div>
              ) : fileError ? (
                <div className="m-6 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
                  {fileError}
                </div>
              ) : loaded?.ext === "pdf" && pdfUrl ? (
                <iframe
                  src={pdfUrl}
                  title={loaded.path}
                  className="h-full min-h-[75vh] w-full border-0"
                />
              ) : loaded?.base64 &&
                ["png", "jpg", "jpeg", "webp", "gif"].includes(loaded.ext) ? (
                <div className="flex items-center justify-center p-6">
                  <img
                    src={`data:image/${loaded.ext === "jpg" ? "jpeg" : loaded.ext};base64,${loaded.base64}`}
                    alt={loaded.path}
                    className="max-h-[80vh] max-w-full rounded-xl border border-border/50"
                  />
                </div>
              ) : isMarkdown && editing ? (
                <div className="grid h-full min-h-[70vh] grid-cols-1 divide-y divide-border/50 lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                  <textarea
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    className="h-full min-h-[60vh] w-full resize-none bg-background/40 p-5 font-mono text-xs leading-6 text-foreground outline-none"
                    placeholder="Write Markdown with LaTeX ($...$) or Mermaid..."
                  />
                  <div className="overflow-y-auto p-5">
                    <MarkdownNote content={draftText} previewMode="lite" />
                  </div>
                </div>
              ) : isMarkdown ? (
                <article className="study-library-page study-library-viewer-body">
                  <NoteDocumentView content={loaded?.text || ""} />
                </article>
              ) : (
                <pre className="whitespace-pre-wrap break-words p-6 font-mono text-xs leading-6 text-foreground">
                  {loaded?.text || ""}
                </pre>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
