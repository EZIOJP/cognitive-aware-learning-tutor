import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

type Props = {
  day: Date;
  /** Total body height in px for the full rail (24 + leadHours rows). */
  height: number;
  bodyRef: RefObject<HTMLDivElement | null>;
  children?: ReactNode;
  /** Shown centered in the body when the day has no blocks. */
  emptyHint?: string | null;
  onHourLabelClick?: (hourStart: Date, el: HTMLElement) => void;
  /**
   * Prefer this minute-of-rail for initial scroll.
   * Negative minutes = overnight lead rows (e.g. -60 = previous 11 PM).
   */
  scrollToMinute?: number | null;
  /** Extra rows before midnight for overnight sleep (1 ⇒ show 11 PM). */
  leadHours?: number;
};

function hourParts(hour: number): { time: string; meridiem: string } {
  const h12 = ((hour + 11) % 12) + 1;
  return {
    time: `${h12}:00`,
    meridiem: hour >= 12 ? "PM" : "AM",
  };
}

/**
 * Unified day track: one CSS grid owns hour column + minute axis + body.
 * Shared column tracks keep 0/15/30/45/60 lines and create math aligned.
 */
export function PlannerDayTrack({
  day,
  height,
  bodyRef,
  children,
  emptyHint,
  onHourLabelClick,
  scrollToMinute = null,
  leadHours = 0,
}: Props) {
  const [nowTop, setNowTop] = useState<number | null>(null);
  const lead = Math.max(0, Math.min(6, Math.floor(leadHours)));
  const railHours = 24 + lead;

  const dayKey = useMemo(() => {
    const y = day.getFullYear();
    const m = String(day.getMonth() + 1).padStart(2, "0");
    const d = String(day.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, [day]);

  const rail = useMemo(() => {
    const rows: Array<{ railHour: number; clockHour: number; prev: boolean }> = [];
    for (let i = 0; i < lead; i++) {
      const clockHour = 24 - lead + i;
      rows.push({ railHour: clockHour - 24, clockHour, prev: true });
    }
    for (let hour = 0; hour < 24; hour++) {
      rows.push({ railHour: hour, clockHour: hour, prev: false });
    }
    return rows;
  }, [lead]);

  useEffect(() => {
    const tick = () => {
      const n = new Date();
      const key = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
      if (key !== dayKey) {
        setNowTop(null);
        return;
      }
      const mins = n.getHours() * 60 + n.getMinutes() + n.getSeconds() / 60;
      setNowTop(((mins + lead * 60) / (railHours * 60)) * height);
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [dayKey, height, lead, railHours]);

  // Initial scroll: anchored minute (wake / sleep) pinned near the top of the viewport.
  // Otherwise jump to "now" so today isn't stuck on empty midnight.
  useEffect(() => {
    const n = new Date();
    const key = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
    const isToday = key === dayKey;
    let mins: number | null = null;
    const pinned = scrollToMinute != null && Number.isFinite(scrollToMinute);
    if (pinned) {
      // scrollToMinute is minutes on the extended rail (can be negative → lead).
      mins = Math.max(0, Math.min(railHours * 60 - 1, (scrollToMinute as number) + lead * 60));
    } else if (isToday) {
      mins = n.getHours() * 60 + n.getMinutes() + lead * 60;
    } else {
      return;
    }
    const top = (mins / (railHours * 60)) * height;

    const scrollOnce = () => {
      const track = bodyRef.current?.closest(".planner-day-track") as HTMLElement | null;
      if (!track) return false;
      let node: HTMLElement | null = track.parentElement;
      while (node && node !== document.body) {
        const style = window.getComputedStyle(node);
        const scrollable =
          /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 8;
        if (scrollable) {
          const trackTop =
            track.getBoundingClientRect().top -
            node.getBoundingClientRect().top +
            node.scrollTop;
          // Wake/sleep anchors sit at the top; "now" keeps a little headroom.
          const pad = pinned ? 10 : Math.min(120, node.clientHeight * 0.25);
          const target = Math.max(0, trackTop + top - pad);
          node.scrollTo({ top: target, behavior: "auto" });
          return true;
        }
        node = node.parentElement;
      }
      return false;
    };

    let cancelled = false;
    const id = window.requestAnimationFrame(() => {
      if (cancelled) return;
      if (scrollOnce()) return;
      // Layout may still be settling in the Plan split pane.
      window.setTimeout(() => {
        if (!cancelled) scrollOnce();
      }, 80);
    });
    const retry = window.setTimeout(() => {
      if (!cancelled) scrollOnce();
    }, 220);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(id);
      window.clearTimeout(retry);
    };
  }, [dayKey, height, bodyRef, scrollToMinute, lead, railHours]);

  return (
    <div
      className="planner-day-track"
      style={
        {
          ["--planner-day-body-h" as string]: `${height}px`,
          ["--planner-day-rail-rows" as string]: String(railHours),
        } as CSSProperties
      }
      data-day={dayKey}
      data-lead-hours={lead}
    >
      <div className="planner-day-track__corner" aria-hidden>
        <span className="planner-day-track__min-zero" title="Start of hour">
          0
        </span>
      </div>
      <div className="planner-day-track__minutes" aria-hidden>
        {/* Idle: 15 / 30 / 45 */}
        {[15, 30, 45].map((m) => (
          <span
            key={m}
            className="planner-day-track__min-mark planner-day-track__min-mark--major"
            style={{ left: `${(m / 60) * 100}%` }}
          >
            <span className="planner-day-track__min-label">{m}</span>
            <span className="planner-day-track__min-tick" />
          </span>
        ))}
        {/* Create-only: 5-minute labels + 1-minute tick stubs (shown via data-creating) */}
        <div className="planner-day-track__min-fine">
          {Array.from({ length: 59 }, (_, i) => i + 1).map((m) => {
            const isFive = m % 5 === 0;
            return (
              <span
                key={m}
                className={
                  isFive
                    ? "planner-day-track__min-fine-mark planner-day-track__min-fine-mark--label"
                    : "planner-day-track__min-fine-mark"
                }
                style={{ left: `${(m / 60) * 100}%` }}
              >
                {isFive ? (
                  <span className="planner-day-track__min-label">{m}</span>
                ) : null}
                <span
                  className={
                    isFive
                      ? "planner-day-track__min-tick planner-day-track__min-tick--five"
                      : "planner-day-track__min-tick planner-day-track__min-tick--one"
                  }
                />
              </span>
            );
          })}
        </div>
        <span className="planner-day-track__min-end" title="End of hour">
          <span className="planner-day-track__min-label">60</span>
          <span className="planner-day-track__min-tick planner-day-track__min-tick--end" />
        </span>
      </div>

      <div className="planner-day-track__hours" aria-hidden={false}>
        {rail.map(({ railHour, clockHour, prev }) => {
          const { time, meridiem } = hourParts(clockHour);
          return (
            <button
              key={`h-${railHour}`}
              type="button"
              className={`planner-day-track__hour${prev ? " planner-day-track__hour--prev" : ""}`}
              data-hour={railHour}
              onClick={(e) => {
                const hourStart = new Date(day);
                if (prev) hourStart.setDate(hourStart.getDate() - 1);
                hourStart.setHours(clockHour, 0, 0, 0);
                onHourLabelClick?.(hourStart, e.currentTarget);
              }}
            >
              <span className="planner-day-track__hour-time">{time}</span>
              <span className="planner-day-track__hour-meridiem">{meridiem}</span>
            </button>
          );
        })}
      </div>

      <div
        ref={bodyRef}
        className="planner-day-track__body"
        data-day-track-body="1"
      >
        {rail.map(({ railHour }) => (
          <div
            key={`r-${railHour}`}
            className="planner-day-track__row"
            data-hour={railHour}
            data-day-track-row="1"
          />
        ))}
        {nowTop != null ? (
          <div
            className="planner-day-track__now"
            style={{ top: nowTop }}
            aria-hidden
          />
        ) : null}
        {emptyHint ? (
          <p className="planner-day-track__empty" aria-live="polite">
            {emptyHint}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
