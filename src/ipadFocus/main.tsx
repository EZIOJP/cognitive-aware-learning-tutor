import { useEffect, useRef, useState, useCallback } from "react";
import { createRoot } from "react-dom/client";
import {
  BookOpen,
  PenLine,
  CalendarDays,
  ArrowUpRight,
  ArrowLeft,
  RefreshCw,
  Play,
  Square,
  Monitor,
  Highlighter,
  Eraser,
  Undo2,
  Redo2,
  Check,
  Plus,
  Save,
} from "lucide-react";
import "./style.css";

async function api(path: string, body?: Blob | null) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), body ? 30000 : 9000);
  try {
    const response = await fetch("/api/" + path, {
      signal: controller.signal,
      method: body === undefined ? "GET" : "POST",
      body,
      headers: { "X-CALT": "ipad" },
    });
    if (!response.ok) throw new Error("Connection failed");
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}
type Block = { title: string; start_clock: string; end_clock: string };
type Snapshot = {
  timestamp: number;
  now: { effective: string; reason: string; block?: Block; next?: Block };
  goals: {
    focus_minutes: number;
    focus_goal_minutes: number;
    combined_screen_minutes: number;
    combined_distraction_minutes: number;
  };
  reading?: {
    minutes: number;
    target_minutes: number;
    met: boolean;
    timer_started_at: number;
  };
};
const clock = (s: number) =>
  [Math.floor(s / 60), s % 60].map((v) => String(v).padStart(2, "0")).join(":");
const dateLabel = (name: string) =>
  name.slice(6, 8) +
  "/" +
  name.slice(4, 6) +
  "/" +
  name.slice(0, 4) +
  " · " +
  name.slice(9, 11) +
  ":" +
  name.slice(11, 13) +
  ":" +
  name.slice(13, 15);
function Dashboard() {
  const [data, setData] = useState<Snapshot>();
  const [pages, setPages] = useState<string[]>();
  const [pagesError, setPagesError] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0),
    pending = useRef(false),
    offset = useRef(0);
  const [tick, setTick] = useState(Date.now());
  const loadPages = useCallback(
    () =>
      api("pages")
        .then((list) => {
          setPages(list);
          setPagesError(false);
        })
        .catch(() => setPagesError(true)),
    [],
  );
  const refresh = useCallback(async (action?: string) => {
    if (pending.current) return;
    const id = ++seq.current;
    if (action) {
      pending.current = true;
      setBusy(true);
    }
    try {
      if (action) await api(action, null);
      const snapshot = await api("today");
      if (id !== seq.current) return;
      offset.current = snapshot.timestamp * 1000 - Date.now();
      setTick(Date.now());
      setData(snapshot);
      setError("");
    } catch {
      if (id === seq.current)
        setError(
          action
            ? "Timer change unconfirmed. Refresh before trying again."
            : "PC unavailable. Check Tailscale and refresh.",
        );
    } finally {
      if (action) {
        pending.current = false;
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    const poll = () => {
      if (!document.hidden) void refresh();
    };
    poll();
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) {
        void loadPages();
        poll();
      }
    };
    loadPages();
    window.addEventListener("pageshow", restore);
    const interval = setInterval(poll, 20000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("pageshow", restore);
    };
  }, [refresh, loadPages]);
  const r = data?.reading,
    g = data?.goals,
    n = data?.now;
  const start = r?.timer_started_at || 0;
  useEffect(() => {
    if (!start || error) return;
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start, error]);
  const elapsed = start
    ? Math.max(0, Math.floor((tick + offset.current) / 1000) - start)
    : 0;
  return (
    <main>
      <header>
        <strong>
          <span className="logo">C</span> CALT Focus
        </strong>
        <button
          onClick={() => {
            void refresh();
            void loadPages();
          }}
          disabled={busy}
        >
          <RefreshCw />
          {error || pagesError
            ? "Retry"
            : data
              ? "Synced with PC"
              : "Connecting…"}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <section className="hero">
        <div>
          <small>
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
          </small>
          <h1>{n?.effective || "Today"}</h1>
          <p>{n?.reason}</p>
        </div>
        <a className="primary" href="/pencil">
          <PenLine /> Open Pencil <ArrowUpRight />
        </a>
      </section>
      <div className="cards">
        <article className="reading">
          <h2>
            <BookOpen /> Reading goal
          </h2>
          {r ? (
            <>
              <div className="time">{clock(elapsed)}</div>
              <p>
                {r.minutes} of {r.target_minutes} min credited{" "}
                {r.met ? " · Goal met" : ""}
              </p>
              <progress
                value={r.met ? 1 : r.minutes}
                max={r.met ? 1 : Math.max(1, r.target_minutes)}
              />
              <button
                disabled={busy || !!error}
                className="primary"
                onClick={() => refresh(start ? "stop" : "start")}
              >
                {start ? <Square /> : <Play />}
                {busy
                  ? "Updating…"
                  : start
                    ? "Stop & credit time"
                    : "Start reading"}
              </button>
              <footer>Shared with the desktop timer</footer>
            </>
          ) : (
            <p>
              {data
                ? "Open CALT on the PC to use the timer."
                : "Checking timer…"}
            </p>
          )}
        </article>
        <div className="stack">
          <article>
            <h2>
              <CalendarDays /> Schedule
            </h2>
            {(["block", "next"] as const).map((key) => (
              <div className="line" key={key}>
                <small>{key === "block" ? "Now" : "Next"}</small>
                <b>{n?.[key]?.title || (n ? "Unscheduled" : "…")}</b>
                <span>
                  {n?.[key]?.start_clock} {n?.[key] ? "–" : ""}{" "}
                  {n?.[key]?.end_clock}
                </span>
              </div>
            ))}
          </article>
          <article>
            <h2>
              <Monitor /> Today in minutes
            </h2>
            <div className="metrics">
              <div>
                <b>{g?.focus_minutes ?? "–"}</b>Focus{" "}
                {g?.focus_goal_minutes === 0
                  ? "· no target"
                  : g
                    ? " / " + g.focus_goal_minutes
                    : ""}
              </div>
              <div>
                <b>{g?.combined_screen_minutes ?? "–"}</b>Screen
              </div>
              <div>
                <b>{g?.combined_distraction_minutes ?? "–"}</b>Distractions
              </div>
            </div>
          </article>
        </div>
      </div>
      <h2 className="recent">
        Pencil pages{" "}
        <a href="/pencil">
          <Plus /> New page
        </a>
      </h2>
      {pagesError && (
        <p role="alert">Could not refresh pages. Tap Retry above.</p>
      )}
      <div className="pages">
        {pages?.length ? (
          pages.map((name, i) => (
            <a key={name} href={"/pencil?page=" + name}>
              <img
                loading="lazy"
                alt={"Sketch " + (pages.length - i)}
                src={"/api/pages/" + name}
              />
              {dateLabel(name)}
            </a>
          ))
        ) : (
          <p>
            {pages
              ? "Pages you save to this PC will appear here."
              : pagesError
                ? ""
                : "Checking saved pages…"}
          </p>
        )}
      </div>
    </main>
  );
}

declare const MathCanvas: any;
async function script(src: string) {
  return new Promise<void>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.onload = () => resolve();
    tag.onerror = reject;
    tag.src = src;
    document.head.append(tag);
  });
}
function Pencil() {
  const canvas = useRef<HTMLCanvasElement>(null),
    engine = useRef<any>(null);
  const [tool, setTool] = useState("pen"),
    [pen, setPen] = useState(false),
    [color, setColor] = useState("#172c42");
  const [status, setStatus] = useState("Opening…"),
    [ready, setReady] = useState(false),
    [saving, setSaving] = useState(false);
  const revision = useRef(0),
    saved = useRef(0);
  const changed = () => {
    revision.current++;
    setStatus("Unsaved changes");
  };
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (revision.current !== saved.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    async function init() {
      await script("/freehand.js");
      await script("/canvas.js");
      const surface = canvas.current!;
      // Lock the logical width for this page. Rotating a device must not crop existing ink.
      const panel = surface.parentElement!;
      panel.style.width = panel.clientWidth + "px";
      const c = (engine.current = new MathCanvas(surface, {
        color,
        gridType: "lined",
        onToolChange: setTool,
        onPenModeChange: ({ penMode }: any) => setPen(penMode),
      }));
      c.maxHistory = 6;
      const page = new URLSearchParams(location.search).get("page");
      if (page) {
        if (!/^[0-9]{8}-[0-9]{6}-[a-f0-9]{12}\.png$/.test(page))
          throw new Error();
        const img = new Image();
        img.src = "/api/pages/" + page;
        await img.decode();
        const width = Math.min(c._cssW, img.width / c._dpr);
        const height = (img.height * width) / img.width;
        if (height > c._cssH) {
          c.pageHeightCss = Math.ceil(height);
          c.resize();
        }
        c.inkCtx.drawImage(img, 0, 0, width, height);
        c.history = [];
        c.historyStep = -1;
        c.saveState();
        c.paint();
      }
      surface.addEventListener("pointerup", (e) => {
        if (e.pointerType !== "touch" || !c.penMode) changed();
      });
      setReady(true);
      setStatus(page ? "Saved copy · " + dateLabel(page) : "New page");
    }
    init().catch(() =>
      setStatus("Could not open page. Check the PC connection and reload."),
    );
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    const id = revision.current;
    try {
      const blob = await new Promise<Blob>((resolve, reject) =>
        engine.current.inkCanvas.toBlob(
          (b: Blob | null) => (b ? resolve(b) : reject()),
          "image/png",
        ),
      );
      const { name } = await api("pages", blob);
      saved.current = id;
      history.replaceState(null, "", "/pencil?page=" + name);
      setStatus(
        id === revision.current
          ? "Saved to PC · " + dateLabel(name)
          : "New changes to save",
      );
    } catch {
      setStatus("Save failed. Keep this page open and retry.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="studio">
      <header>
        <a
          href="/"
          onClick={(e) => {
            if (
              revision.current !== saved.current &&
              !confirm("Leave without saving your changes?")
            )
              e.preventDefault();
          }}
        >
          <ArrowLeft /> Today
        </a>
        <span role="status">{status}</span>
        <button className="primary" disabled={!ready || saving} onClick={save}>
          {saving ? <RefreshCw /> : <Save />}
          {saving ? "Saving…" : "Save copy"}
        </button>
      </header>
      <fieldset disabled={!ready}>
        {[
          [PenLine, "pen"],
          [Highlighter, "highlighter"],
          [Eraser, "eraser"],
        ].map(([Icon, id]: any) => (
          <button
            key={id}
            aria-label={id}
            title={id}
            aria-pressed={tool === id}
            onClick={() => engine.current.setTool(id)}
          >
            <Icon />
          </button>
        ))}
        {["#172c42", "#1962c3", "#008574", "#d44453", "#efaf22"].map((v, i) => (
          <button
            key={v}
            className="swatch"
            aria-label={["Ink", "Blue", "Teal", "Red", "Gold"][i]}
            onClick={() => {
              setColor(v);
              engine.current.setColor(v);
              setTool(engine.current.tool);
            }}
          >
            <i style={{ backgroundColor: v }}>{color === v && <Check />}</i>
          </button>
        ))}
        <button
          aria-label="Undo"
          onClick={() => {
            engine.current.undo();
            changed();
          }}
        >
          <Undo2 />
        </button>
        <button
          aria-label="Redo"
          onClick={() => {
            engine.current.redo();
            changed();
          }}
        >
          <Redo2 />
        </button>
        <select
          aria-label="Paper"
          defaultValue="lined"
          onChange={(e) => engine.current.setGridType(e.target.value)}
        >
          <option value="lined">Lines</option>
          <option value="grid">Grid</option>
          <option value="blank">Plain</option>
        </select>
        <button
          aria-pressed={pen}
          onClick={() => engine.current.togglePenMode()}
        >
          Pencil only
        </button>
      </fieldset>
      <div className="sheet" style={{ pointerEvents: ready ? "auto" : "none" }}>
        <div id="canvas-scroll">
          <canvas ref={canvas} aria-label="Writing surface" />
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  location.pathname === "/pencil" ? <Pencil /> : <Dashboard />,
);
