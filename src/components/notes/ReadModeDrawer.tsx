import { useRef, useState } from "react";
import { BookOpenCheck, Loader2, Search, Sparkles, Square, Volume2, X } from "lucide-react";
import { learningApiUrl } from "@/api/learnHarnessClient";

interface ClassificationResult {
  selected_key: "productive" | "neutral" | "distracting" | string;
  confidence: number;
  probabilities: Record<string, number>;
  engine: string;
}

interface SummarizeResult {
  title: string;
  char_count: number;
  summary: string;
  points: string[];
  mode: string;
  engine: string;
  classification: ClassificationResult | null;
}

interface RagHit {
  path: string;
  kind: string;
  score: number;
  snippet: string;
}

const LABEL_BADGE: Record<string, string> = {
  productive: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  neutral: "border-sky-500/40 bg-sky-500/15 text-sky-300",
  distracting: "border-amber-500/40 bg-amber-500/15 text-amber-300",
};

/**
 * Offline Read Mode + Non-blocking Content Classifier + Semantic Notes Search drawer.
 * Backed by /api/edge/summarize, /api/edge/classify-content, and /api/learn/rag/search.
 * Classification is strictly telemetry/analytics only — never triggers SoftLand/Arm blocking.
 */
export function ReadModeDrawer({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<"read" | "rag">("read");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"tldr" | "key_points">("key_points");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SummarizeResult | null>(null);

  const [ragQuery, setRagQuery] = useState("");
  const [ragHits, setRagHits] = useState<RagHit[]>([]);
  const [ragEngine, setRagEngine] = useState<string>("");
  const [ragBusy, setRagBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voice, setVoice] = useState("en-US-AvaMultilingualNeural");
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const stopSpeaking = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  };

  const speakText = async (spoken: string) => {
    const clean = spoken.trim().slice(0, 600);
    if (!clean) return;
    stopSpeaking();
    setSpeaking(true);
    try {
      const res = await fetch(learningApiUrl("/api/voice/tts"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: clean, voice, rate: "+4%" }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const urlObj = URL.createObjectURL(blob);
      const audio = new Audio(urlObj);
      audioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(urlObj);
        setSpeaking(false);
      };
      audio.onerror = () => {
        URL.revokeObjectURL(urlObj);
        setSpeaking(false);
      };
      await audio.play();
    } catch {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(clean);
        u.onend = () => setSpeaking(false);
        u.onerror = () => setSpeaking(false);
        window.speechSynthesis.speak(u);
      } else {
        setSpeaking(false);
      }
    }
  };

  const buildYapScript = (r: SummarizeResult) => {
    const label = r.classification?.selected_key || "neutral";
    if (label === "distracting") {
      return `Hey! Quick check-in: this looks like distracting content. Take a breath, close the tab when you're ready, and jump back into your next study block!`;
    }
    if (label === "productive") {
      return `Nice work — this looks productive! Here's your quick takeaway: ${r.summary}`;
    }
    return `Here's the quick summary: ${r.summary}. Stay intentional and get back to your main focus block when you're done!`;
  };

  const runReadMode = async () => {
    if (!text.trim() && !url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/edge/summarize"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: url.trim(),
          text: text.trim(),
          mode,
          classify: true,
          log_telemetry: true,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.detail || `HTTP ${res.status}`);
      }
      setResult((await res.json()) as SummarizeResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Read Mode failed");
    } finally {
      setBusy(false);
    }
  };

  const runRagSearch = async (reindex = false) => {
    setRagBusy(true);
    setError(null);
    try {
      if (reindex) {
        await fetch(learningApiUrl("/api/learn/rag/reindex"), { method: "POST" });
      }
      if (!ragQuery.trim()) {
        setRagBusy(false);
        return;
      }
      const res = await fetch(
        learningApiUrl(`/api/learn/rag/search?q=${encodeURIComponent(ragQuery.trim())}&limit=8`),
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setRagHits(data.results || []);
      setRagEngine(data.engine || "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Semantic search failed");
    } finally {
      setRagBusy(false);
    }
  };

  return (
    <div className="border-b border-border bg-card/95 px-4 py-3 text-xs shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab("read")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
              tab === "read"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-muted"
            }`}
          >
            <BookOpenCheck className="h-3.5 w-3.5" /> Read Mode &amp; Classifier
          </button>
          <button
            type="button"
            onClick={() => setTab("rag")}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium ${
              tab === "rag"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-muted"
            }`}
          >
            <Search className="h-3.5 w-3.5" /> Semantic Notes RAG
          </button>
          <span className="hidden text-[10px] text-muted-foreground sm:inline">
            Classification only · never blocks SoftLand
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="Close Read Mode"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {error && (
        <p className="mb-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </p>
      )}

      {tab === "read" ? (
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="Optional article URL (https://…)"
              className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
            />
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={4}
              placeholder="Or paste article / lecture / sermon text to summarize & classify…"
              className="w-full resize-y rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-border p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMode("tldr")}
                  className={`rounded-md px-2 py-0.5 ${
                    mode === "tldr" ? "bg-primary/20 text-primary" : "text-muted-foreground"
                  }`}
                >
                  TL;DR
                </button>
                <button
                  type="button"
                  onClick={() => setMode("key_points")}
                  className={`rounded-md px-2 py-0.5 ${
                    mode === "key_points" ? "bg-primary/20 text-primary" : "text-muted-foreground"
                  }`}
                >
                  Key Points
                </button>
              </div>
              <button
                type="button"
                disabled={busy || (!text.trim() && !url.trim())}
                onClick={() => void runReadMode()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Summarize &amp; Classify
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-background/60 p-3">
            {result ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {result.title || "Read Mode Summary"}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={voice}
                      onChange={(e) => setVoice(e.target.value)}
                      className="rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-foreground"
                      title="Neural TTS voice"
                    >
                      <option value="en-US-AvaMultilingualNeural">Ava (Natural)</option>
                      <option value="en-US-AndrewMultilingualNeural">Andrew (Warm)</option>
                      <option value="en-US-BrianMultilingualNeural">Brian (Casual)</option>
                      <option value="en-GB-SoniaNeural">Sonia (UK)</option>
                    </select>
                    <button
                      type="button"
                      disabled={speaking}
                      onClick={() => void speakText(buildYapScript(result))}
                      className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                      title="Speak summary + productivity nudge via Neural TTS"
                    >
                      <Volume2 className="h-3 w-3" /> {speaking ? "Speaking…" : "Yap (TTS)"}
                    </button>
                    {speaking && (
                      <button
                        type="button"
                        onClick={stopSpeaking}
                        className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/15 px-2.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/25"
                        title="Stop speaking"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" /> Stop
                      </button>
                    )}
                    {result.classification && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                          LABEL_BADGE[result.classification.selected_key] ??
                          "border-border bg-muted text-foreground"
                        }`}
                      >
                        {result.classification.selected_key} ·{" "}
                        {Math.round((result.classification.confidence || 0) * 100)}%
                      </span>
                    )}
                  </div>
                </div>
                {result.points.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90">
                    {result.points.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs leading-relaxed text-foreground/90">{result.summary}</p>
                )}
                <p className="text-[10px] text-muted-foreground">
                  Summarizer: {result.engine}
                  {result.classification ? ` · Classifier: ${result.classification.engine}` : ""} ·
                  Logged for analytics only (non-blocking)
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Paste text or an article URL to generate an offline distraction-free summary and
                non-blocking productivity tag.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={ragQuery}
              onChange={(e) => setRagQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runRagSearch(false);
              }}
              placeholder="Semantic search across all Markdown notes, PDFs, and math diagrams…"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-primary"
            />
            <button
              type="button"
              disabled={ragBusy || !ragQuery.trim()}
              onClick={() => void runRagSearch(false)}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-40"
            >
              {ragBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Search
            </button>
            <button
              type="button"
              disabled={ragBusy}
              onClick={() => void runRagSearch(true)}
              className="rounded-lg border border-border px-2.5 py-1.5 text-[11px] hover:bg-muted disabled:opacity-40"
            >
              Reindex Notes
            </button>
          </div>
          {ragHits.length > 0 ? (
            <ul className="max-h-56 space-y-1.5 overflow-y-auto">
              {ragHits.map((h, i) => (
                <li
                  key={`${h.path}-${i}`}
                  className="rounded-lg border border-border bg-background/70 px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-medium text-primary">{h.path}</span>
                    <span className="text-[10px] tabular-nums text-muted-foreground">
                      {h.kind} · score {h.score.toFixed(2)}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{h.snippet}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {ragEngine
                ? `No matches found (${ragEngine}).`
                : "Search your unified data/notes/ library semantically — 100% offline."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
