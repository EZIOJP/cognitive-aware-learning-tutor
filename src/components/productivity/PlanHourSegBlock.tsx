import { useRef } from "react";
import { blockColor } from "../../api/plannerClient";
import type { PlanHourSeg } from "./planHourSegments";

type Props = {
  seg: PlanHourSeg;
  focused?: boolean;
  /** AI Generate in flight — pulse draft segments. */
  generating?: boolean;
  onClick?: (seg: PlanHourSeg, el: HTMLElement) => void;
  /** Long-press (~450ms) → move/edit (Timeline edit). */
  onLongPress?: (seg: PlanHourSeg, el: HTMLElement) => void;
};

function fmtClock(hour: number, min: number): string {
  let h24 = min >= 60 ? hour + 1 : hour;
  const m = min >= 60 ? 0 : min;
  // hour 24 (end of 11 PM row) is midnight — AM, not PM
  if (h24 >= 24) h24 = h24 % 24;
  const h12 = ((h24 + 11) % 12) + 1;
  const ap = h24 >= 12 ? "PM" : "AM";
  return `${h12}:${String(m).padStart(2, "0")} ${ap}`;
}

const LONG_PRESS_MS = 450;
const MOVE_CANCEL_PX = 10;

/** Plan block on the 2D minute axis — full-height; overlaps tracked apps / other plans. */
export function PlanHourSegBlock({ seg, focused, generating, onClick, onLongPress }: Props) {
  const start = Math.max(0, Math.min(59, seg.start_min));
  const end = Math.max(start + 1, Math.min(60, seg.end_min));
  const leftPct = (start / 60) * 100;
  const widthPct = ((end - start) / 60) * 100;
  const color = blockColor(seg.category, seg.color);
  const radiusLeft = seg.seamLeft ? 0 : 6;
  const radiusRight = seg.seamRight ? 0 : 6;
  const faded = seg.status === "done" || seg.status === "cancelled";
  const timeStart = fmtClock(seg.hour, start);
  const timeEnd = end === 60 ? fmtClock(seg.hour + 1, 0) : fmtClock(seg.hour, end);
  // Prefer full range in title for multi-hour drafts (e.g. Sleep · 23:00–06:30)
  const timeLine = seg.seamLeft || seg.seamRight ? seg.title : `${timeStart} – ${timeEnd}`;
  const showTime = widthPct >= 12;
  const draftGenerating = Boolean(seg.isDraft && generating);

  const timerRef = useRef<number | null>(null);
  const longFiredRef = useRef(false);
  const originRef = useRef<{ x: number; y: number } | null>(null);

  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  return (
    <button
      type="button"
      className={`hour-seg-block hour-seg-plan${focused ? " hour-seg-plan--focused" : ""}${
        seg.isDraft ? " hour-seg-plan--draft" : ""
      }${draftGenerating ? " hour-seg-plan--generating" : ""}${
        faded ? " hour-seg-plan--faded" : ""
      }`}
      style={{
        left: `${leftPct}%`,
        width: `${widthPct}%`,
        top: "2px",
        height: "calc(100% - 4px)",
        zIndex: 8 + Math.min(10, Math.round(60 - (end - start))),
        backgroundColor: color,
        borderColor: color,
        borderTopLeftRadius: radiusLeft,
        borderBottomLeftRadius: radiusLeft,
        borderTopRightRadius: radiusRight,
        borderBottomRightRadius: radiusRight,
        borderLeftWidth: seg.seamLeft ? 0 : 3,
        borderRightWidth: seg.seamRight ? 0 : undefined,
        touchAction: "manipulation",
      }}
      title={`${seg.title} · ${timeLine} · long-press to move & edit`}
      onPointerDown={(e) => {
        if (!onLongPress || e.button !== 0) return;
        longFiredRef.current = false;
        originRef.current = { x: e.clientX, y: e.clientY };
        clearTimer();
        const el = e.currentTarget;
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          longFiredRef.current = true;
          try {
            el.setPointerCapture?.(e.pointerId);
          } catch {
            /* ignore */
          }
          onLongPress(seg, el);
        }, LONG_PRESS_MS);
      }}
      onPointerMove={(e) => {
        const o = originRef.current;
        if (!o || timerRef.current == null) return;
        if (Math.abs(e.clientX - o.x) > MOVE_CANCEL_PX || Math.abs(e.clientY - o.y) > MOVE_CANCEL_PX) {
          clearTimer();
        }
      }}
      onPointerUp={() => {
        clearTimer();
        originRef.current = null;
      }}
      onPointerCancel={() => {
        clearTimer();
        originRef.current = null;
        longFiredRef.current = false;
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (longFiredRef.current) {
          longFiredRef.current = false;
          return;
        }
        onClick?.(seg, e.currentTarget);
      }}
      onContextMenu={(e) => {
        // Right-click / long-press context → same as long-press edit
        if (!onLongPress) return;
        e.preventDefault();
        e.stopPropagation();
        onLongPress(seg, e.currentTarget);
      }}
    >
      <span className="hour-seg-plan__inner">
        {showTime ? <span className="hour-seg-plan__time">{timeLine}</span> : null}
        <span className="hour-seg-plan__title">{seg.title}</span>
      </span>
    </button>
  );
}
