/**
 * ZeppBridge → Focus mirrors are pull-only (no phone push).
 * Auto-pull when the desktop shell is up and last ingest looks stale.
 */
import { focusDataUrl } from "../utils/focusDataUrl";
import { isFocusDesktopShell } from "../utils/focusDesktopShell";

const SESSION_KEY = "calt.zeppbridge.auto_pull_at";
const MIN_GAP_MS = 3 * 60 * 60 * 1000; // don't spam bat more than once / 3h
const STALE_MS = 4 * 60 * 60 * 1000;

function todayLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function postPullBat(): boolean {
  const w = window as Window & {
    chrome?: { webview?: { postMessage: (m: unknown) => void } };
  };
  if (!w.chrome?.webview?.postMessage) return false;
  try {
    w.chrome.webview.postMessage({
      type: "run_repo_bat",
      name: "run\\pull_zeppbridge.bat",
      confirm: "zeppbridge_pull",
    });
    return true;
  } catch {
    return false;
  }
}

type SyncMirror = {
  last_ingest_at?: string;
  last_source?: string;
  local_date?: string;
};

/** Returns true if a pull was started. */
export async function maybeAutoPullZeppBridge(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!isFocusDesktopShell()) return false;

  const now = Date.now();
  try {
    const last = Number(sessionStorage.getItem(SESSION_KEY) || "0");
    if (last && now - last < MIN_GAP_MS) return false;
  } catch {
    /* ignore */
  }

  let ingestAt: string | undefined;
  let dayDate: string | undefined;
  let dayEmpty = false;
  try {
    const [pingRes, dayRes] = await Promise.all([
      fetch(`${focusDataUrl("wearables_last_sync.json")}?t=${now}`, { cache: "no-store" }),
      fetch(`${focusDataUrl("wearable_day.json")}?t=${now}`, { cache: "no-store" }),
    ]);
    if (pingRes.ok) {
      const j = (await pingRes.json()) as SyncMirror;
      ingestAt = j.last_ingest_at;
    }
    if (dayRes.ok) {
      const j = (await dayRes.json()) as SyncMirror & {
        sleep?: unknown;
        steps?: number | null;
      };
      dayDate = j.local_date;
      dayEmpty = j.sleep == null && (j.steps == null || j.steps === 0);
    }
  } catch {
    /* missing mirrors → try pull anyway */
  }

  const today = todayLocal();
  let stale = !ingestAt || dayDate !== today;
  if (!stale && ingestAt) {
    const t = new Date(ingestAt).getTime();
    if (!Number.isFinite(t) || now - t >= STALE_MS) stale = true;
  }
  // Morning Zepp sync often lands after an early empty pull — refresh sparse today.
  if (!stale && dayDate === today && dayEmpty && ingestAt) {
    const age = now - new Date(ingestAt).getTime();
    if (Number.isFinite(age) && age > 30 * 60 * 1000) stale = true;
  }
  if (!stale) return false;

  if (!postPullBat()) return false;
  try {
    sessionStorage.setItem(SESSION_KEY, String(now));
  } catch {
    /* ignore */
  }
  return true;
}
