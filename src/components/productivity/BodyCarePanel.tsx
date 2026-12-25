/**
 * Focus Body care — sit/stand + eye rest + optional attention reader.
 * Client-only timers/notifications; SoftLand/Arm untouched.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Armchair, Eye, Loader2, ScanFace, PersonStanding, Crosshair } from "lucide-react";
import {
  requestBodyCareCalibrate,
  setBodyCareCamera,
  fetchBodyCareMirror,
  bodyCareMirrorIsLive,
  type BodyCareCalibrateMode,
} from "../../api/bodyCareClient";
import {
  DEFAULT_BODY_CARE,
  loadBodyCarePrefs,
  saveBodyCarePrefs,
  type BodyCarePrefs,
} from "../../lib/bodyCarePrefs";
import { PhoneLegCamera } from "./PhoneLegCamera";
import { BodyCarePreview } from "./BodyCarePreview";
import { HydrationCard } from "./HydrationCard";
import { focusDataUrl } from "../../utils/focusDataUrl";
import { isFocusDesktopShell } from "../../utils/focusDesktopShell";

function notificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        on ? "bg-emerald-500/80" : "bg-white/15"
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white transition-transform ${
          on ? "translate-x-5" : ""
        }`}
      />
    </button>
  );
}

function Num({
  value,
  onChange,
  min,
  max,
  suffix,
}: {
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  suffix: string;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value) || min)}
        className="w-14 rounded border border-border/50 bg-background/50 px-1.5 py-1 text-xs text-foreground"
      />
      {suffix}
    </label>
  );
}

/** Renders panel with shell context if present; otherwise owns a provider. */
function AttentionPanelMount({
  Provider,
  Panel,
  useOptional,
}: {
  Provider: (p: { children: ReactNode; autoStart?: boolean }) => ReactNode;
  Panel: () => ReactNode;
  useOptional: () => unknown;
}) {
  const shell = useOptional();
  if (shell) return <Panel />;
  return (
    <Provider autoStart>
      <Panel />
    </Provider>
  );
}

/** Lazy attention reader — reuses shell FaceTracker when present; else mounts one. */
function AttentionReaderBlock({ enabled }: { enabled: boolean }) {
  const [mod, setMod] = useState<{
    Provider: (p: { children: ReactNode; autoStart?: boolean }) => ReactNode;
    Panel: () => ReactNode;
    useOptional: () => unknown;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setMod(null);
      setErr(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const [ctx, panel] = await Promise.all([
          import("../../face-tracker/FaceTrackerContext"),
          import("./FocusAttentionPanel"),
        ]);
        if (cancelled) return;
        setMod({
          Provider: ctx.FaceTrackerProvider as (p: {
            children: ReactNode;
            autoStart?: boolean;
          }) => ReactNode,
          Panel: panel.FocusAttentionPanel as () => ReactNode,
          useOptional: ctx.useFaceTrackerOptional,
        });
        setErr(null);
      } catch (e: unknown) {
        if (!cancelled) {
          setErr(e instanceof Error ? e.message : "Could not load attention models");
          setMod(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (!enabled) {
    return (
      <p className="text-[11px] text-muted-foreground">
        Off — turn on to load the webcam attention reader (models download once). Enables posture
        coach + sit-clock pause when you step away.
      </p>
    );
  }
  if (loading) {
    return (
      <p className="text-xs text-muted-foreground flex items-center gap-1.5">
        <Loader2 size={13} className="animate-spin" /> Loading attention models…
      </p>
    );
  }
  if (err || !mod) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-rose-300">{err || "Attention reader unavailable"}</p>
        <p className="text-[11px] text-muted-foreground">
          Usually a stale UI build after an update. Reload Focus UI, then turn attention back on.
        </p>
        <button
          type="button"
          className="rounded-md border border-border/50 bg-background/40 px-2.5 py-1 text-[11px] hover:bg-accent/40"
          onClick={() => {
            try {
              const w = window as Window & {
                chrome?: { webview?: { postMessage: (m: unknown) => void } };
              };
              if (w.chrome?.webview?.postMessage) {
                w.chrome.webview.postMessage({ type: "focus_shell", v: 1, action: "reload_ui" });
                return;
              }
            } catch {
              /* fall through */
            }
            window.location.reload();
          }}
        >
          Reload Focus UI
        </button>
      </div>
    );
  }
  return <AttentionPanelMount {...mod} />;
}

export function BodyCarePanel() {
  const [prefs, setPrefs] = useState<BodyCarePrefs>(() => loadBodyCarePrefs());
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">(
    notificationSupported() ? Notification.permission : "unsupported",
  );
  const [standHint, setStandHint] = useState<string | null>(null);
  const [sidecarLive, setSidecarLive] = useState<{
    attention_pct?: number;
    posture_score?: number;
    distance_proxy?: number | null;
    present?: boolean;
    sit_stand_hint?: string;
    yaw?: number;
    pitch?: number;
    gaze_strength?: number;
    sit_stand_ready?: boolean;
    sit_samples?: number;
    stand_samples?: number;
    blink_rate?: number;
    blink_just_now?: boolean;
    calibrating?: string | null;
    remain_sec?: number;
    totals?: string;
    layout?: number[][];
    profiles?: string[];
    gaze_status?: string;
    screen?: string;
    control_port?: number;
    gaze_ready?: boolean;
    gaze_samples?: number;
  } | null>(null);
  const [calBusy, setCalBusy] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraMsg, setCameraMsg] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [calMsg, setCalMsg] = useState<string | null>(null);

  const patch = useCallback((partial: Partial<BodyCarePrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...partial };
      saveBodyCarePrefs(next);
      return next;
    });
  }, []);

  const stoppedAt = useRef(0);
  const controlCamera = async (action: "start" | "stop") => {
    setCameraBusy(true);
    setCalMsg(null);
    setCameraMsg(action === "start" ? "Starting the camera…" : null);
    if (action === "start") patch({ attentionEnabled: false });
    const result = await setBodyCareCamera(action);
    setCameraBusy(false);
    if (!result.ok) setCameraMsg(result.error ?? "Camera control failed.");
    else if (action === "stop") {
      stoppedAt.current = Date.now();
      setSidecarLive(null);
      setCameraError(null);
    }
  };

  const runCalibrate = useCallback(
    async (mode: BodyCareCalibrateMode) => {
      setCalBusy(true);
      setCalMsg(
        mode.startsWith("screen") ? "Look at the centre of the selected display for 6 seconds." : mode === "neutral"
          ? "Hold a neutral gaze ~12s…"
          : mode === "sit"
            ? "Sit still ~4s…"
            : "Stand at desk ~4s…",
      );
      const r = await requestBodyCareCalibrate(mode, sidecarLive?.control_port);
      if (!r.ok) {
        setCalMsg(r.detail || "Calibrate failed");
        setCalBusy(false);
        return;
      }
      setCalMsg(`Running ${mode}…`);
      window.setTimeout(() => setCalBusy(false), mode === "neutral" ? 13_000 : mode.startsWith("screen") ? 7_000 : 5_000);
    },
    [sidecarLive?.control_port],
  );

  const requestPerm = async () => {
    if (!notificationSupported()) return;
    const p = await Notification.requestPermission();
    setPerm(p);
  };

  // Wearable stand hint (optional).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${focusDataUrl("wearable_day.json")}?t=${Date.now()}`, {
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const j = (await res.json()) as { stand_hours?: number; steps?: number };
        if (cancelled) return;
        if (typeof j.stand_hours === "number" && j.stand_hours > 0) {
          setStandHint(`Watch stand hours today: ${j.stand_hours}`);
        } else if (typeof j.steps === "number") {
          setStandHint(`Watch steps today: ${j.steps}`);
        }
      } catch {
        /* optional */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // BodyCareRuntime uses the same mirror for reminders.
  useEffect(() => {
    let cancelled = false;
    const pull = async () => {
      const mirror = await fetchBodyCareMirror();
      if (cancelled) return;
      const control = mirror?.control;
      const sample = mirror?.sample;
      const live = bodyCareMirrorIsLive(mirror) && Date.parse(mirror?.updated_at ?? "") > stoppedAt.current && sample;
      setCameraError(control?.camera_state === "unavailable" ? control.last_error ?? "Camera unavailable." : null);
      if (!live) {
        setSidecarLive(null);
        return;
      }
      setCameraMsg(null);
      const duration = (seconds = 0) => {
        const n = Math.floor(seconds);
        return Math.floor(n/3600) + "h " + Math.floor(n%3600/60) + "m " + n%60 + "s";
      };
      setSidecarLive({
        layout: mirror?.calibration?.layout,
        profiles: mirror?.calibration?.profiles,
        totals: mirror?.day ? "Today · Sitting " + duration(mirror.day.sit_hint_sec) +
          " · Standing " + duration(mirror.day.stand_hint_sec) : undefined,
        ...sample,
        sit_stand_ready: control?.sit_stand_ready ?? sample.sit_stand_ready,
        sit_samples: control?.sit_samples,
        stand_samples: control?.stand_samples,
        calibrating: control?.calibrating ?? sample.calibrating,
        remain_sec: control?.remain_sec,
        control_port: control?.port,
        gaze_ready: control?.gaze_ready,
        gaze_samples: control?.gaze_samples,
      });
      if (control?.last_ok || control?.last_error) {
        setCalBusy(false);
        setCalMsg(control.last_error || `Calibration saved (${control.last_ok}).`);
      }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 2_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const focusShell = isFocusDesktopShell();
  const summary = useMemo(() => {
    const bits: string[] = [];
    if (prefs.sitStandEnabled) bits.push(`Sit ${prefs.sitMinutes}m`);
    if (prefs.eyeRestEnabled) bits.push(`Eyes ${prefs.eyeRestMinutes}m`);
    if (prefs.attentionEnabled) {
      bits.push("Cam on");
      if (prefs.presencePauseSit) bits.push("pause away");
      if (prefs.postureCoachEnabled) bits.push(`posture ${prefs.postureWarnMinutes}m`);
    }
    return bits.length ? bits.join(" · ") : "All body care off";
  }, [prefs]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
            <PersonStanding size={14} /> Body care
          </h3>
          <p className="mt-1 text-[11px] text-muted-foreground leading-relaxed max-w-lg">
            Sit/stand and eye-rest reminders run while CALT is open. Turn on the laptop camera to add posture and gaze estimates.
          </p>
          <p className="mt-1 text-[11px] text-sky-300/90">{summary}</p>
          {sidecarLive ? (
            <p className="mt-1 text-[11px] tabular-nums text-emerald-200/90">
              Sidecar
              {sidecarLive.present === false ? " · away" : " · present"}
              {typeof sidecarLive.attention_pct === "number"
                ? ` · attn ${Math.round(sidecarLive.attention_pct)}%`
                : ""}
              {typeof sidecarLive.posture_score === "number"
                ? ` · posture ${Math.round(sidecarLive.posture_score)}`
                : ""}
              {typeof sidecarLive.distance_proxy === "number"
                ? ` · dist ~${sidecarLive.distance_proxy.toFixed(2)}`
                : ""}
              {sidecarLive.present && typeof sidecarLive.yaw === "number" && typeof sidecarLive.pitch === "number"
                ? " · head yaw " + Math.round(sidecarLive.yaw) + "° / pitch " + Math.round(sidecarLive.pitch) + "°"
                : ""}
              {sidecarLive.present && typeof sidecarLive.gaze_strength === "number"
                ? " · gaze " + Math.round(sidecarLive.gaze_strength * 100) + "%"
                : ""}
              {typeof sidecarLive.blink_rate === "number"
                ? ` · blink ${Math.round(sidecarLive.blink_rate)}/m${
                    sidecarLive.blink_just_now ? " *" : ""
                  }`
                : ""}
              {sidecarLive.sit_stand_hint === "sit" ? " · sitting" :
                sidecarLive.sit_stand_hint === "stand" ? " · standing" : " · sit/stand unknown"}
              {sidecarLive.calibrating
                ? ` · cal ${sidecarLive.calibrating}${
                    typeof sidecarLive.remain_sec === "number"
                      ? ` ${sidecarLive.remain_sec.toFixed(0)}s`
                      : ""
                  }`
                : ""}
            </p>
          ) : (
            <p className="mt-1 text-[10px] text-muted-foreground/80">
              Camera off. Use Start camera to check the laptop webcam.
            </p>
          )}
        </div>
        {perm !== "granted" && perm !== "unsupported" ? (
          <button
            type="button"
            onClick={() => void requestPerm()}
            className="rounded-lg border border-border/50 bg-background/35 px-3 py-1.5 text-xs hover:bg-accent/50"
          >
            Allow notifications
          </button>
        ) : null}
      </div>

      <div className="rounded-xl border border-border/50 bg-background/30 p-3 space-y-3">
        <div className="flex items-center gap-2 text-sm">
          <Crosshair size={15} className="text-emerald-300/90" />
          Laptop camera and calibration
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <button type="button" disabled={cameraBusy || Boolean(sidecarLive)}
            onClick={() => void controlCamera("start")}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-40">Start camera</button>
          <button type="button" disabled={cameraBusy || (!sidecarLive && !cameraMsg && !cameraError)}
            onClick={() => void controlCamera("stop")}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-40">Stop camera</button>
          {(cameraError || cameraMsg) && <span className="text-xs text-muted-foreground" role="status">{cameraError || cameraMsg}</span>}
        </div>
        {sidecarLive?.totals && <div className="text-xs tabular-nums text-center">{sidecarLive.totals}</div>}
        {sidecarLive && (sidecarLive.layout?.length ?? 0) > 1 && <div className="space-y-2 rounded-lg border border-border/50 p-3 text-xs">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>Screen gaze</strong>
            <span className="text-teal-300">{sidecarLive.calibrating || (sidecarLive.screen ? "Likely " + (["left","centre","right"][Number(sidecarLive.screen.slice(6))-1]) : sidecarLive.gaze_status || "Waiting")}</span>
          </div>
          <p className="text-muted-foreground">Choose a screen, then look at its centre for 6 seconds. Repeat for each display. Keep your normal seated position.</p>
          <div className="flex flex-wrap gap-2">{sidecarLive.layout?.slice(0,3).map(([w,h],i) =>
            <button key={i} type="button" disabled={calBusy || !!sidecarLive.calibrating}
              onClick={() => void runCalibrate(`screen${i+1}`)}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 disabled:opacity-50">
              <span className="rounded-sm border border-sky-300" style={{width:h>w?11:22,height:h>w?20:13}}/>
              {sidecarLive.layout?.length === 3 ? ["Left","Centre","Right"][i] : "Display "+(i+1)}
              {sidecarLive.profiles?.includes("screen"+(i+1)) ? " ✓" : ""}
            </button>)}</div>
        </div>}
        {sidecarLive && <PhoneLegCamera port={sidecarLive.control_port || 8766} />}
        <BodyCarePreview layout={sidecarLive?.layout} screen={sidecarLive?.screen} port={sidecarLive ? sidecarLive.control_port || 8766 : undefined} />
        <p className="text-[10px] text-muted-foreground leading-relaxed pl-6">
          Keep the laptop lid fixed. Sit normally for Sit pose, then stand for Stand pose (4s each). Single-screen gaze takes 12s.{" "}
          {sidecarLive && <span className="text-sky-300">
            {(sidecarLive.sit_samples ?? 0) >= 6 ? "Sit saved" : "Sit needed"} ·{" "}
            {(sidecarLive.stand_samples ?? 0) >= 6 ? "Stand saved" : "Stand needed"} ·{" "}
            {sidecarLive.gaze_ready ? "Gaze ready" : "Gaze optional"}
          </span>}
        </p>
        <div className="flex flex-wrap gap-2 pl-6">
          <button
            type="button"
            disabled={calBusy || !sidecarLive || Boolean(sidecarLive?.calibrating)}
            onClick={() => void runCalibrate("neutral")}
            className="rounded-lg border border-border/50 bg-background/40 px-3 py-1.5 text-xs hover:bg-accent/40 disabled:opacity-40"
          >
            Single-screen gaze
          </button>
          <button
            type="button"
            disabled={calBusy || !sidecarLive || Boolean(sidecarLive?.calibrating)}
            onClick={() => void runCalibrate("sit")}
            className="rounded-lg border border-border/50 bg-background/40 px-3 py-1.5 text-xs hover:bg-accent/40 disabled:opacity-40"
          >
            Sit pose
          </button>
          <button
            type="button"
            disabled={calBusy || !sidecarLive || Boolean(sidecarLive?.calibrating)}
            onClick={() => void runCalibrate("stand")}
            className="rounded-lg border border-border/50 bg-background/40 px-3 py-1.5 text-xs hover:bg-accent/40 disabled:opacity-40"
          >
            Stand pose
          </button>
          {calMsg ? (
            <span className="self-center text-[11px] text-sky-300/90" role="status">
              {calMsg}
            </span>
          ) : null}
        </div>
      </div>

      <HydrationCard />

      <div className="rounded-xl border border-border/50 bg-background/30 p-3 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Armchair size={15} className="text-amber-200/90" />
            Sit / stand
          </div>
          <Toggle
            label="Sit stand reminders"
            on={prefs.sitStandEnabled}
            onChange={(v) => patch({ sitStandEnabled: v })}
          />
        </div>
        {prefs.sitStandEnabled ? (
          <div className="flex flex-wrap items-center gap-3 pl-6">
            <Num
              value={prefs.sitMinutes}
              onChange={(n) => patch({ sitMinutes: n })}
              min={10}
              max={120}
              suffix="min sit → stand"
            />
            <Num
              value={prefs.standMinutes}
              onChange={(n) => patch({ standMinutes: n })}
              min={1}
              max={15}
              suffix="min stand"
            />
            <span className="text-[11px] text-muted-foreground">Nudges via runtime</span>
          </div>
        ) : null}
        {standHint ? <p className="pl-6 text-[11px] text-muted-foreground">{standHint}</p> : null}
        <p className="pl-6 text-[10px] text-muted-foreground leading-relaxed">
          Webcam sit/stand uses upper-body Y-shift + face scale. Use the Recalibrate buttons above
          (or bats). Frames stay in RAM only.
        </p>
        {prefs.sitStandEnabled && prefs.attentionEnabled ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/30 pt-3 pl-6">
            <div>
              <p className="text-xs text-foreground/90">Pause sit clock when away / standing</p>
              <p className="text-[10px] text-muted-foreground">
                No face for {prefs.presenceAwaySec}s, or sidecar hint = stand, freezes the timer.
              </p>
            </div>
            <Toggle
              label="Presence pause sit"
              on={prefs.presencePauseSit}
              onChange={(v) => patch({ presencePauseSit: v })}
            />
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-border/50 bg-background/30 p-3 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Eye size={15} className="text-sky-300" />
            Eye rest (20–20–20)
          </div>
          <Toggle
            label="Eye rest reminders"
            on={prefs.eyeRestEnabled}
            onChange={(v) => patch({ eyeRestEnabled: v })}
          />
        </div>
        {prefs.eyeRestEnabled ? (
          <div className="flex flex-wrap items-center gap-3 pl-6">
            <Num
              value={prefs.eyeRestMinutes}
              onChange={(n) => patch({ eyeRestMinutes: n })}
              min={10}
              max={60}
              suffix="min between"
            />
            <Num
              value={prefs.eyeRestSeconds}
              onChange={(n) => patch({ eyeRestSeconds: n })}
              min={10}
              max={60}
              suffix="sec look away"
            />
            <span className="text-[11px] text-muted-foreground">Nudges via runtime</span>
          </div>
        ) : null}
      </div>

      <div className="rounded-xl border border-border/50 bg-background/30 p-3 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm">
            <ScanFace size={15} className="text-primary" />
            Eye focus — attention reader
          </div>
          <Toggle
            label="Attention reader"
            on={prefs.attentionEnabled}
            onChange={(v) => patch({ attentionEnabled: v })}
          />
        </div>
        <AttentionReaderBlock enabled={prefs.attentionEnabled} />
        {prefs.attentionEnabled ? (
          <div className="space-y-2 border-t border-border/30 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-foreground/90">Posture coach</p>
                <p className="text-[10px] text-muted-foreground">
                  Uses the same webcam: scores neck/lean. If you stay slumped past the minutes
                  below, Focus nudges you to sit tall. SoftLand/Arm untouched.
                </p>
              </div>
              <Toggle
                label="Posture coach"
                on={prefs.postureCoachEnabled}
                onChange={(v) => patch({ postureCoachEnabled: v })}
              />
            </div>
            {prefs.postureCoachEnabled ? (
              <div className="flex flex-wrap items-center gap-3">
                <Num
                  value={prefs.postureWarnMinutes}
                  onChange={(n) => patch({ postureWarnMinutes: n })}
                  min={1}
                  max={15}
                  suffix="min poor posture"
                />
                <Num
                  value={prefs.postureScoreThreshold}
                  onChange={(n) => patch({ postureScoreThreshold: n })}
                  min={25}
                  max={80}
                  suffix="score floor"
                />
              </div>
            ) : null}
          </div>
        ) : null}
        {!focusShell ? (
          <p className="text-[10px] text-muted-foreground">
            Works in design host and Focus desktop. Grant camera when prompted.
          </p>
        ) : null}
      </div>

      <button
        type="button"
        className="text-[11px] text-muted-foreground underline-offset-2 hover:underline"
        onClick={() => {
          saveBodyCarePrefs(DEFAULT_BODY_CARE);
          setPrefs({ ...DEFAULT_BODY_CARE });
        }}
      >
        Reset body care defaults
      </button>
    </div>
  );
}

export default BodyCarePanel;
