import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import {
  BookOpen,
  ClipboardCheck,
  Cpu,
  Database,
  Loader2,
  Map as MapIcon,
  PenTool,
  Play,
  PowerOff,
  RefreshCw,
  Settings,
  Sparkles,
  Square,
  Target,
} from "lucide-react";
import { learningApiUrl } from "@/api/learnHarnessClient";

const MathQuestionBankPage = lazy(() =>
  import("@/pages/math/MathQuestionBankPage").then((m) => ({ default: m.MathQuestionBankPage })),
);

interface HostStatus {
  running: boolean;
  url: string;
  port: number;
  dir: string;
  dir_exists: boolean;
  managed_pid: number | null;
}

type StudioView = "canvas" | "roadmap" | "bank";

const STUDIO_TABS: { id: StudioView; label: string; icon: typeof PenTool }[] = [
  { id: "canvas", label: "Canvas", icon: PenTool },
  { id: "bank", label: "Question Bank", icon: Database },
  { id: "roadmap", label: "Learning Map", icon: MapIcon },
];

/**
 * Melted MathCanvas Studio inside CALT Focus:
 * - Single unified top bar controlling sharp-volta (?embed=1, no duplicate sidebar)
 *   for Canvas, Practice, Quiz, Learning Map, plus Focus's unified Question Bank (57 banks + Import/Export).
 * - Notes, Settings, and Learn Harness live in their single unified Focus surfaces.
 */
export function MathCanvasHostPage() {
  const [view, setView] = useState<StudioView>("canvas");
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [ocrLoaded, setOcrLoaded] = useState<string | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const checkStatus = useCallback(async (): Promise<HostStatus | null> => {
    try {
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/full-status"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as HostStatus & {
        ocr_status?: { loaded_engine?: string | null } | null;
      };
      setStatus(data);
      setOcrLoaded(data.ocr_status?.loaded_engine || null);
      return data;
    } catch (e) {
      setError(
        e instanceof Error
          ? `Learning Service (:8000) unreachable: ${e.message}`
          : "Learning Service (:8000) unreachable",
      );
      return null;
    }
  }, []);

  const toggleXiaomiOcr = useCallback(async () => {
    setOcrBusy(true);
    setError(null);
    try {
      if (ocrLoaded) {
        const res = await fetch(learningApiUrl("/api/learn/math-canvas/ocr/unload"), {
          method: "POST",
        });
        if (!res.ok) throw new Error(await res.text());
        setOcrLoaded(null);
      } else {
        const res = await fetch(learningApiUrl("/api/learn/math-canvas/ocr/load"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ engine: "xiaomi" }),
        });
        if (!res.ok) throw new Error(await res.text());
        await checkStatus();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to toggle Xiaomi Math OCR");
    } finally {
      setOcrBusy(false);
    }
  }, [ocrLoaded, checkStatus]);

  const startHost = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch(learningApiUrl("/api/learn/math-canvas/start"), { method: "POST" });
      if (!res.ok) throw new Error(await res.text());
      await checkStatus();
      setIframeKey((k) => k + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start sharp-volta MathCanvas");
    } finally {
      setStarting(false);
    }
  }, [checkStatus]);

  const stopHost = useCallback(async () => {
    setStopping(true);
    setError(null);
    try {
      await fetch(learningApiUrl("/api/learn/math-canvas/stop"), { method: "POST" });
      await checkStatus();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to stop MathCanvas");
    } finally {
      setStopping(false);
    }
  }, [checkStatus]);

  useEffect(() => {
    void (async () => {
      const st = await checkStatus();
      if (st && !st.running && st.dir_exists) {
        void startHost();
      }
    })();
  }, [checkStatus, startHost]);

  const switchView = (next: StudioView) => {
    setView(next);
    if (next !== "bank") {
      iframeRef.current?.contentWindow?.postMessage({ type: "calt:switch-tab", tab: next }, "*");
    }
  };

  const embedUrl = `${status?.url || "http://127.0.0.1:8080"}/?embed=1`;

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden">
      {/* Single melted top bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card/90 px-3 py-1.5 text-xs backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
            {STUDIO_TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => switchView(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                  view === id
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              status?.running
                ? "bg-emerald-500/15 text-emerald-400"
                : starting
                  ? "bg-amber-500/15 text-amber-300"
                  : "bg-muted text-muted-foreground"
            }`}
          >
            {status?.running ? "Live :8080" : starting ? "Starting…" : "Stopped"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            to="/cards?kind=math_problem"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
            title="Review due Math Problems in the single unified FSRS Cards & Quiz queue"
          >
            <ClipboardCheck className="h-3 w-3" /> Math FSRS Queue →
          </Link>
          {!status?.running ? (
            <button
              type="button"
              onClick={() => void startHost()}
              disabled={starting}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground disabled:opacity-50"
            >
              {starting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
              Start
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void toggleXiaomiOcr()}
                disabled={ocrBusy}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition disabled:opacity-50 ${
                  ocrLoaded
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300"
                    : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                }`}
                title={
                  ocrLoaded
                    ? `Xiaomi OCR (${ocrLoaded}) is loaded in GPU VRAM — click to turn OFF and free process/VRAM`
                    : "Xiaomi Math OCR is OFF (0 VRAM) — click to load on demand"
                }
              >
                {ocrBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : ocrLoaded ? (
                  <PowerOff className="h-3 w-3" />
                ) : (
                  <Cpu className="h-3 w-3" />
                )}
                {ocrBusy
                  ? ocrLoaded
                    ? "Unloading…"
                    : "Loading…"
                  : ocrLoaded
                    ? "Xiaomi OCR: ON (Off)"
                    : "Xiaomi OCR: OFF"}
              </button>
              <button
                type="button"
                onClick={() => setIframeKey((k) => k + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
                title="Reload MathCanvas"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => void stopHost()}
                disabled={stopping}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-rose-400"
                title="Stop entire :8080 Python sidecar process"
              >
                <Square className="h-3 w-3" /> Stop :8080
              </button>
            </>
          )}

          <Link
            to="/notes"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
            title="Unified Shared Notes Library"
          >
            <BookOpen className="h-3 w-3" /> Notes
          </Link>
          <Link
            to="/productivity?tab=settings&section=learning"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] hover:bg-muted"
            title="Unified Learning Settings (OCR, AI Tutor, Note Rules, Import/Export)"
          >
            <Settings className="h-3 w-3" /> Settings
          </Link>
          <Link
            to="/learn"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
          >
            <Sparkles className="h-3 w-3" /> Learn
          </Link>
        </div>
      </div>

      {error && (
        <div className="border-b border-rose-500/35 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Keep iframe mounted so switching to Question Bank & back preserves canvas ink */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {status?.running ? (
          <iframe
            ref={iframeRef}
            key={iframeKey}
            src={embedUrl}
            title="MathCanvas Tutor"
            onLoad={() => {
              if (view !== "bank") {
                iframeRef.current?.contentWindow?.postMessage(
                  { type: "calt:switch-tab", tab: view },
                  "*",
                );
              }
            }}
            className={`h-full min-h-[calc(100dvh-3rem)] w-full flex-1 border-0 bg-background ${
              view === "bank" ? "hidden" : "block"
            }`}
            allow="clipboard-read; clipboard-write; microphone"
          />
        ) : (
          view !== "bank" && (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              {starting ? (
                <>
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <div className="text-sm font-medium">Starting MathCanvas Studio…</div>
                </>
              ) : (
                <>
                  <PenTool className="h-9 w-9 text-primary/70" />
                  <div className="text-sm font-semibold">MathCanvas Studio</div>
                  <button
                    type="button"
                    onClick={() => void startHost()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
                  >
                    <Play className="h-3.5 w-3.5" /> Launch MathCanvas
                  </button>
                </>
              )}
            </div>
          )
        )}

        {view === "bank" && (
          <div className="h-full flex-1 overflow-y-auto bg-background">
            <Suspense
              fallback={
                <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
                  Loading Question Bank…
                </div>
              }
            >
              <MathQuestionBankPage
                onSentToCanvas={() => {
                  setIframeKey((k) => k + 1);
                  setView("canvas");
                }}
              />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}

export default MathCanvasHostPage;
