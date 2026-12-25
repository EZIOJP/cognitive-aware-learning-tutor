/** Debug-mode NDJSON: ingest server + Focus native file append. */

type AgentDebugPayload = {
  sessionId?: string;
  runId?: string;
  hypothesisId?: string;
  location: string;
  message: string;
  data?: Record<string, unknown>;
  timestamp?: number;
};

export function agentDebugLog(payload: AgentDebugPayload): void {
  const body = {
    sessionId: "56e50d",
    runId: "post-fix",
    ...payload,
    timestamp: payload.timestamp ?? Date.now(),
  };
  // #region agent log
  fetch("http://127.0.0.1:7870/ingest/457d253f-14dd-42d1-bd06-84449c19282a", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Debug-Session-Id": "56e50d",
    },
    body: JSON.stringify(body),
  }).catch(() => {});
  try {
    const w = window as Window & {
      chrome?: { webview?: { postMessage: (m: unknown) => void } };
    };
    w.chrome?.webview?.postMessage({
      type: "agent_debug_log",
      line: JSON.stringify(body),
    });
  } catch {
    /* ignore */
  }
  // #endregion
}
