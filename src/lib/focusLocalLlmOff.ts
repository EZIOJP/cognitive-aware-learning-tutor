/**
 * Permanent hard-off for the local LLM stack (user decision, 2026-11-30):
 * Jarvis chat, OpenJarvis, Quinn, and local Qwen (Ollama :11434 / OpenJarvis :8000).
 *
 * This is deliberately not a setting: nothing in the UI or stored prefs can turn it on.
 * The native host enforces the same rule (calt_focus llm_http_proxy.cpp, kOpenJarvisHardOff),
 * so even a manually edited localStorage cannot reach the local model.
 *
 * To re-enable later, change this one line and rebuild both sides.
 */
export const FOCUS_LOCAL_LLM_HARD_OFF = true;

/** True for URLs that hit the local OpenJarvis or Ollama Qwen endpoints. */
export function isLocalQwenOrJarvisUrl(url: string): boolean {
  const u = String(url || "").trim().toLowerCase();
  return /^http:\/\/(127\.0\.0\.1|localhost):(8000|11434)(\/|\?|$)/.test(u);
}
