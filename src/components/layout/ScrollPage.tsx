import type { ReactNode } from "react";
import { cn } from "../../app/components/ui/utils";
import { isFocusDesktopShell } from "../../utils/focusDesktopShell";

/** Standard scrollable page shell — matches Productivity / Life Tracker. */
export function ScrollPage({ children }: { children: ReactNode }) {
  const focusShell = isFocusDesktopShell();
  return (
    <div
      className={cn(
        "h-full min-h-0 bg-background text-foreground",
        focusShell ? "focus-shell-page-root overflow-visible" : "overflow-y-auto",
      )}
    >
      <div className="w-full max-w-none px-4 sm:px-6 py-4 sm:py-6 pb-24">{children}</div>
    </div>
  );
}
