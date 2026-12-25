import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Sparkles, Volume2, VolumeX } from "lucide-react";
import { Link } from "react-router";
import { learningApiUrl } from "@/api/learnHarnessClient";
import { FigureCanvas, getNumeric, initialState, setNumeric, type FrameState } from "./FigureCanvas";
import type { FigureSpec } from "./schema";

/**
 * Static poster until Play is pressed. Then each step animates its `set`
 * numbers, swaps layers in `show`, and narrates `say` (TTS). The step
 * finishes after both the animation and the narration, then waits `hold`.
 * Supports clickable step pills and 1x / 1.25x playback speed.
 */

const TWEEN_MS = 900;
const TICK = 40;
const VOICE = "en-US-AndrewMultilingualNeural";

type Status = "idle" | "playing" | "paused" | "done";
type Speed = 1 | 1.25;

const narrationCache = new Map<string, Promise<string | null>>();

function fetchNarration(text: string, speed: Speed): Promise<string | null> {
  const rate = speed === 1.25 ? "+25%" : "+0%";
  const key = `${rate}|${text}`;
  let p = narrationCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(learningApiUrl("/api/voice/tts"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, voice: VOICE, rate }),
        });
        if (!res.ok) return null;
        return URL.createObjectURL(await res.blob());
      } catch {
        return null;
      }
    })();
    narrationCache.set(key, p);
  }
  return p;
}

const delay = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

function reduceMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Fast-forward state through steps [0 .. beforeIdx - 1] so jumping to step `beforeIdx` starts cleanly. */
function stateBeforeStep(spec: FigureSpec, beforeIdx: number): FrameState {
  let s = initialState(spec);
  for (let i = 0; i < beforeIdx && i < spec.steps.length; i++) {
    const step = spec.steps[i];
    s = { ...s, show: step.show ?? s.show, highlight: null };
    for (const [k, v] of Object.entries(step.set)) {
      s = setNumeric(s, k, v);
    }
  }
  return s;
}

export function FigurePlayer({ spec }: { spec: FigureSpec }) {
  const initial = useMemo(() => initialState(spec), [spec]);
  const [frame, setFrame] = useState<FrameState>(initial);
  const frameRef = useRef<FrameState>(initial);
  const [status, setStatus] = useState<Status>("idle");
  const [stepIdx, setStepIdx] = useState(-1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);

  const runId = useRef(0);
  const pausedRef = useRef(false);
  const mutedRef = useRef(false);
  const speedRef = useRef<Speed>(1);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const commit = useCallback((next: FrameState) => {
    frameRef.current = next;
    setFrame(next);
  }, []);

  const alive = (id: number) => id === runId.current;

  const stopAudio = () => {
    audioRef.current?.pause();
    audioRef.current = null;
  };

  // New spec -> back to the poster. Unmount -> stop everything.
  useEffect(() => {
    runId.current++;
    stopAudio();
    pausedRef.current = false;
    commit(initial);
    setStatus("idle");
    setStepIdx(-1);
  }, [initial, commit]);

  useEffect(() => {
    return () => {
      runId.current++;
      stopAudio();
    };
  }, []);

  /** Wait `ms` of unpaused time. Returns false if the run was cancelled. */
  async function wait(ms: number, id: number): Promise<boolean> {
    let elapsed = 0;
    while (elapsed < ms) {
      if (!alive(id)) return false;
      await delay(TICK);
      if (!pausedRef.current) elapsed += TICK;
    }
    return alive(id);
  }

  /** Ease the listed numeric fields from their current value to the targets. */
  async function tween(targets: Record<string, number>, ms: number, id: number): Promise<boolean> {
    const keys = Object.keys(targets);
    const from = Object.fromEntries(keys.map((k) => [k, getNumeric(frameRef.current, k)]));
    if (ms <= 0 || keys.length === 0) {
      let n = frameRef.current;
      for (const k of keys) n = setNumeric(n, k, targets[k]);
      commit(n);
      return alive(id);
    }
    let elapsed = 0;
    for (;;) {
      if (!alive(id)) return false;
      const t = Math.min(1, elapsed / ms);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      let n = frameRef.current;
      for (const k of keys) n = setNumeric(n, k, from[k] + (targets[k] - from[k]) * e);
      commit(n);
      if (t >= 1) return true;
      await delay(TICK);
      if (!pausedRef.current) elapsed += TICK;
    }
  }

  /** Narrate one line. Falls back to a reading-time estimate if TTS is unavailable. */
  function speak(text: string, id: number): Promise<boolean> {
    const spd = speedRef.current;
    const estimate = Math.max(1200, ((text.split(/\s+/).length / 2.6) * 1000) / spd);
    if (mutedRef.current) return wait(estimate, id);
    return fetchNarration(text, spd).then((url) => {
      if (!alive(id)) return false;
      if (!url) return wait(estimate, id);
      return new Promise<boolean>((resolve) => {
        const audio = new Audio(url);
        audioRef.current = audio;
        let done = false;
        let timer = 0;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          window.clearInterval(timer);
          resolve(ok);
        };
        audio.onended = () => finish(alive(id));
        audio.onerror = () => finish(false);
        timer = window.setInterval(() => {
          if (!alive(id)) {
            audio.pause();
            finish(false);
            return;
          }
          if (mutedRef.current) {
            audio.pause();
            finish(true);
            return;
          }
          if (pausedRef.current) {
            if (!audio.paused) audio.pause();
          } else if (audio.paused && !audio.ended) {
            audio.play().catch(() => finish(false));
          }
        }, 60);
        audio.play().catch(() => finish(false));
      });
    });
  }

  async function runFrom(startIndex: number, id: number) {
    setStatus("playing");
    for (let k = startIndex; k < spec.steps.length; k++) {
      if (!alive(id)) return;
      const step = spec.steps[k];
      setStepIdx(k);
      const base = frameRef.current;
      commit({
        ...base,
        show: step.show ?? base.show,
        highlight: step.highlight ?? null,
      });
      const spd = speedRef.current;
      const ms = reduceMotion() ? 0 : Math.round(TWEEN_MS / spd);
      await Promise.all([tween(step.set, ms, id), speak(step.say, id)]);
      if (!(await wait((step.hold * 1000) / spd, id))) return;
    }
    if (!alive(id)) return;
    commit({ ...frameRef.current, highlight: null });
    setStatus("done");
  }

  function startAt(index: number) {
    runId.current++;
    const id = runId.current;
    pausedRef.current = false;
    stopAudio();
    commit(stateBeforeStep(spec, index));
    setStepIdx(index - 1);
    const spd = speedRef.current;
    spec.steps.slice(index).forEach((s) => void fetchNarration(s.say, spd));
    void runFrom(index, id);
  }

  function play() {
    if (status === "playing") return;
    if (status === "paused") {
      pausedRef.current = false;
      setStatus("playing");
      return;
    }
    startAt(0);
  }

  function pause() {
    pausedRef.current = true;
    setStatus("paused");
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
  }

  function toggleSpeed() {
    const next: Speed = speedRef.current === 1 ? 1.25 : 1;
    speedRef.current = next;
    setSpeed(next);
  }

  const hasSteps = spec.steps.length > 0;
  const currentSay = stepIdx >= 0 && status !== "idle" ? spec.steps[stepIdx]?.say ?? "" : "";
  const primaryLabel =
    status === "playing" ? "Pause" : status === "paused" ? "Resume" : status === "done" ? "Replay" : "Play";
  const onPrimary = status === "playing" ? pause : play;

  // Interactive camera / viewport controls (drag to orbit 3D or pan 2D, wheel to zoom, double-click to reset)
  const is3d = spec.type === "vectors3d" || spec.type === "scene3d";
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0, yawOffset: 0, pitchOffset: 0 });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const isTransformed =
    view.zoom !== 1 || view.panX !== 0 || view.panY !== 0 || view.yawOffset !== 0 || view.pitchOffset !== 0;

  function resetView() {
    setInspectedId(null);
    setView({ zoom: 1, panX: 0, panY: 0, yawOffset: 0, pitchOffset: 0 });
  }

  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const effectiveHighlight = inspectedId ?? frame.highlight;
  const displayFrame: FrameState = is3d
    ? {
        ...frame,
        highlight: effectiveHighlight,
        camYaw: frame.camYaw + view.yawOffset,
        camPitch: Math.max(-80, Math.min(80, frame.camPitch + view.pitchOffset)),
      }
    : { ...frame, highlight: effectiveHighlight };

  // Live numeric readout driven by the same model state that animates the geometry
  const liveReadout = (() => {
    switch (spec.type) {
      case "plane2d":
        return `w0 = ${displayFrame.w0.toFixed(2)}`;
      case "plot1d":
        return `x = ${displayFrame.tangentX.toFixed(2)}`;
      case "transform2d":
        return `morph = ${Math.round(displayFrame.morph * 100)}%`;
      case "contour2d":
        return `step ${Math.floor(displayFrame.pathUpto)}`;
      case "scene3d":
        return displayFrame.explode > 0.02
          ? `explode ${Math.round(displayFrame.explode * 100)}% · yaw ${Math.round(displayFrame.camYaw)}°`
          : `yaw ${Math.round(displayFrame.camYaw)}° · pitch ${Math.round(displayFrame.camPitch)}°`;
      case "vectors3d":
        return `yaw ${Math.round(displayFrame.camYaw)}° · pitch ${Math.round(displayFrame.camPitch)}°`;
      default:
        return "";
    }
  })();

  return (
    <div className="space-y-2">
      <div
        className={`relative overflow-hidden rounded-xl select-none touch-none ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          dragRef.current = { x: e.clientX, y: e.clientY };
          setDragging(true);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          const dx = e.clientX - dragRef.current.x;
          const dy = e.clientY - dragRef.current.y;
          dragRef.current = { x: e.clientX, y: e.clientY };
          setView((v) =>
            is3d
              ? {
                  ...v,
                  yawOffset: v.yawOffset + dx * 0.55,
                  pitchOffset: Math.max(-80, Math.min(80, v.pitchOffset + dy * 0.45)),
                }
              : {
                  ...v,
                  panX: Math.max(-320 * v.zoom, Math.min(320 * v.zoom, v.panX + dx)),
                  panY: Math.max(-220 * v.zoom, Math.min(220 * v.zoom, v.panY + dy)),
                },
          );
        }}
        onPointerUp={(e) => {
          if (!dragRef.current) return;
          dragRef.current = null;
          setDragging(false);
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.1 : 0.91;
          setView((v) => ({ ...v, zoom: Math.max(0.6, Math.min(4, Number((v.zoom * factor).toFixed(3)))) }));
        }}
        onDoubleClick={resetView}
      >
        <div
          style={{
            transform: is3d ? `scale(${view.zoom})` : `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`,
            transformOrigin: "center center",
          }}
        >
          <FigureCanvas
            spec={spec}
            state={displayFrame}
            onSelectPart={(id) => setInspectedId((cur) => (cur === id ? null : id))}
          />
        </div>
        <div className="absolute right-2 top-2 flex items-center gap-1.5">
          {liveReadout && (
            <span className="pointer-events-none rounded-md bg-black/55 px-2 py-0.5 font-mono text-[10px] tabular-nums text-white/85">
              {liveReadout}
            </span>
          )}
          {isTransformed && (
            <button
              type="button"
              onClick={resetView}
              className="rounded-md border border-border/70 bg-background/80 px-2 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-sm hover:bg-muted"
            >
              Reset
            </button>
          )}
        </div>
        {status === "idle" && (
          <span className="pointer-events-none absolute bottom-1.5 left-2 text-[10px] text-muted-foreground/70">
            {is3d ? "Drag to orbit · Scroll to zoom" : "Drag to pan · Scroll to zoom"}
          </span>
        )}
        {hasSteps && stepIdx >= 0 && status !== "idle" && (
          <span className="pointer-events-none absolute left-2 top-2 rounded-md bg-black/55 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white/90">
            Step {stepIdx + 1}/{spec.steps.length}
          </span>
        )}
        {hasSteps && status !== "idle" && (
          <>
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/10">
              <div
                className="h-full bg-primary transition-[width] duration-500"
                style={{ width: `${((stepIdx + 1) / Math.max(1, spec.steps.length)) * 100}%` }}
              />
            </div>
          </>
        )}
        {hasSteps && status === "idle" && (
          <button
            type="button"
            onClick={play}
            aria-label="Play figure"
            className="absolute inset-0 m-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition hover:scale-105"
          >
            <Play className="h-5 w-5 translate-x-px" />
          </button>
        )}
      </div>

      {hasSteps && status !== "idle" && (
        <p aria-live="polite" className="min-h-[2.5rem] text-center text-sm leading-relaxed text-foreground/90">
          {currentSay}
        </p>
      )}

      {hasSteps && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPrimary}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
          >
            {status === "playing" ? (
              <Pause className="h-3.5 w-3.5" />
            ) : status === "done" ? (
              <RotateCcw className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {primaryLabel}
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? "Unmute narration" : "Mute narration"}
            className="inline-flex items-center rounded-lg border border-border bg-background p-1.5 hover:bg-muted"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={toggleSpeed}
            aria-label="Toggle playback speed"
            title="Playback speed"
            className="inline-flex items-center rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-medium tabular-nums hover:bg-muted"
          >
            {speed}x
          </button>
          <Link
            to={`/learn?topic=${encodeURIComponent((currentSay || spec.caption).slice(0, 120))}`}
            title="Ask Learn Harness tutor to explain this figure"
            className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
          >
            <Sparkles className="h-3 w-3" /> Ask Tutor
          </Link>
          <div className="ml-auto flex items-center gap-1" role="group" aria-label="Steps">
            {spec.steps.map((s, i) => (
              <button
                key={i}
                type="button"
                onClick={() => startAt(i)}
                aria-label={`Jump to step ${i + 1}`}
                title={`Step ${i + 1}: ${s.say}`}
                className={`h-2 w-6 rounded-full transition-colors hover:opacity-80 ${
                  i === stepIdx ? "bg-primary ring-2 ring-primary/30" : i < stepIdx ? "bg-primary/70" : "bg-muted"
                }`}
              />
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
