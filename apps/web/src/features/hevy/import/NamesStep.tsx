import type { Ref } from "react";

import { Button } from "../../../ui/Button";
import { useCatalog } from "../../catalog/useCatalog";
import { PairingCards } from "../pairing";
import type { ImportState } from "./importSession";
import { customExerciseRoom } from "./importNeeds";
import { BACK, CONTINUE, createsLine, creatingLine, NAMES_TITLE } from "./messages";
import { ImportStep } from "./ImportStep";
import styles from "./ImportScreen.module.css";

/**
 * Spec 20.1 AC9, AC10, §5.4: 20.0's pairing cards for the templates the mapping lacks. The header says how many
 * exercises the choices would create against the 500 cap; **Continue** saves (creates first, then the pairs) and is
 * off while a card is invalid or the creates don't fit. The cards stay as chosen if the save fails.
 */
export function NamesStep({
  state,
  onCards,
  onValidity,
  onSave,
  onBack,
  headingRef,
}: {
  state: ImportState;
  /** Stable: PairingCards reports validity from an effect that depends on it. */
  onCards: (cards: ImportState["cards"]) => void;
  onValidity: (v: { valid: boolean; decisions: NonNullable<ImportState["decisions"]> }) => void;
  onSave: () => void;
  onBack: (() => void) | null;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const { visible } = useCatalog();
  const saving = state.step === "saving_names";
  const creates = state.decisions !== null ? state.decisions.filter((d) => d.action === "create").length : state.cards.filter((c) => c.selected === "new").length;
  const roomLeft = customExerciseRoom(visible);
  const blocked = state.decisions === null || creates > roomLeft;

  return (
    <ImportStep title={NAMES_TITLE} headingRef={headingRef}>
      <p className={styles.text}>{createsLine(creates, roomLeft)}</p>
      {state.namesError !== null ? (
        <p className={styles.failure} role="alert">
          {state.namesError}
        </p>
      ) : null}
      {saving ? null : (
        <PairingCards
          needs={state.needs}
          cards={state.cards}
          onCardsChange={onCards}
          onValidityChange={onValidity}
        />
      )}
      <p className={styles.status} role="status">
        {saving ? creatingLine(state.namesProgress?.created ?? 0, state.namesProgress?.total ?? creates) : ""}
      </p>
      <div className={styles.actions}>
        {onBack && !saving ? (
          <Button variant="secondary" onClick={onBack}>
            {BACK}
          </Button>
        ) : null}
        <Button onClick={onSave} disabled={blocked && !saving} busy={saving}>
          {CONTINUE}
        </Button>
      </div>
    </ImportStep>
  );
}
