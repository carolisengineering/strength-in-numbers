import { ResultSheet } from "./result/ResultSheet";
import type { ResultActions } from "./result/useResultActions";

/**
 * A timed section's Log result sheet, drawn from `useResultActions` alone, so both workout screens mount it the same
 * way (refactor PR 8b, Departure 3). Remounted on each opening (`openCount`), so a reopened sheet starts fresh.
 */
export function SectionResultSheet({ actions }: { actions: ResultActions }) {
  if (!actions.sheet) return null;
  return (
    <ResultSheet
      key={actions.sheet.openCount}
      open
      section={actions.sheet.section}
      busy={actions.busy}
      formError={actions.formError}
      onCancel={actions.close}
      onSave={(draft) => void actions.save(draft)}
    />
  );
}
