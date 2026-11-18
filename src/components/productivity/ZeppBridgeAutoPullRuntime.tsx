/**
 * Once per Focus session (throttled): pull ZeppBridge DB → wearable mirrors when stale.
 */
import { useEffect } from "react";
import { maybeAutoPullZeppBridge } from "../../lib/zeppBridgeAutoPull";

export function ZeppBridgeAutoPullRuntime() {
  useEffect(() => {
    let cancelled = false;
    const t = window.setTimeout(() => {
      void (async () => {
        if (cancelled) return;
        await maybeAutoPullZeppBridge();
      })();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, []);
  return null;
}
