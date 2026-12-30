import { Suspense, lazy } from "react";

const LectureNotesPage = lazy(() =>
  import("@/pages/study/LectureNotesPage").then((m) => ({ default: m.LectureNotesPage })),
);

/**
 * Focus Notes Library (/notes) backed by the shared notes database (data/notes/).
 */
export function FocusUnifiedNotesPage() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <Suspense
        fallback={
          <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
            Loading Notes Library…
          </div>
        }
      >
        <LectureNotesPage />
      </Suspense>
    </div>
  );
}

export default FocusUnifiedNotesPage;
