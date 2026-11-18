/**
 * Body-care / Focus reminders.
 * Prefer native calt_focus tray balloon (shows as CALT Focus).
 * Fall back to Web Notification when not in the desktop shell (may label as Cursor/browser).
 */

export function focusToast(title: string, body: string): void {
  if (typeof window === "undefined") return;
  const w = window as Window & {
    chrome?: { webview?: { postMessage: (m: unknown) => void } };
  };
  if (w.chrome?.webview?.postMessage) {
    try {
      w.chrome.webview.postMessage({
        type: "focus_toast",
        v: 1,
        title: String(title || "CALT Focus").slice(0, 120),
        body: String(body || "").slice(0, 240),
      });
      return;
    } catch {
      /* fall through */
    }
  }
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    new Notification(title, { body });
  } catch {
    /* ignore */
  }
}
