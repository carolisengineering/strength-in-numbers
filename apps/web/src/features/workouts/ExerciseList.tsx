import { Fragment, type ReactNode } from "react";

import cardStyles from "./ActiveSession.module.css";
import styles from "./ExerciseList.module.css";
import type { ResultActions } from "./result/useResultActions";
import type { SectionActions } from "./sections/useSectionActions";
import { SECTION_COPY } from "./sections/sectionCopy";
import type { SectionSegment } from "./sectionSegments";
import { SessionSection, segmentCapLine, type SessionSectionProps } from "./SessionSectionHeading";
import type { SupersetRow } from "./supersetRows";

/**
 * The row and list-end classes both screens draw (Departure 1): the card, bracket, joint and list-end rules stay in
 * `ActiveSession.module.css`, where a snapshot records their names (minor 828), so the edit screen reaches them here
 * and imports nothing from `ActiveSession*`.
 */
export const listClasses = {
  slot: cardStyles.slot,
  grouped: cardStyles.grouped,
  joint: cardStyles.joint,
  listEnd: cardStyles.listEnd,
  limit: styles.limit,
};

export interface ExerciseListProps {
  /** A regroup is saving: the list is `aria-busy` (Spec 10.8). */
  busy: boolean;
  /** Shown when the workout has no exercises and none is being added. */
  hint: string;
  empty: boolean;
  segments: readonly SectionSegment[];
  renderRow: (row: SupersetRow, k: number, segment: SectionSegment) => ReactNode;
  sectionActions: Pick<SectionActions, "openEdit" | "editRefFor">;
  resultActions: Pick<ResultActions, "open" | "logResultRefFor">;
  /** More props for a timed section's heading (the live screen's sync tag). */
  sectionExtras?: (segment: SectionSegment) => Partial<SessionSectionProps>;
  /** An add in flight: "Adding {name}…" after the rows. */
  pending: { name: string } | null;
  /** Everything after the placeholder: the new-exercises line and the list end. */
  children: ReactNode;
}

/** The workout's cards, by section, then the add placeholder and the list end (both workout screens; refactor PR 8b). */
export function ExerciseList({ busy, hint, empty, segments, renderRow, sectionActions, resultActions, sectionExtras, pending, children }: ExerciseListProps) {
  return (
    <div className={cardStyles.cards} aria-busy={busy || undefined}>
      {empty && pending === null ? <p className={styles.hint}>{hint}</p> : null}
      {segments.map((segment) => {
        const body = segment.rows.map((row, k) => renderRow(row, k, segment));
        return segment.heading === null ? (
          <Fragment key={segment.key}>{body}</Fragment>
        ) : (
          <SessionSection
            key={segment.key}
            heading={segment.heading}
            notes={segment.notes}
            emptyText={SECTION_COPY.empty}
            empty={segment.rows.length === 0}
            timing={segment.timing}
            capLine={segmentCapLine(segment)}
            {...(segment.editable && segment.sectionId !== null
              ? { onEdit: () => sectionActions.openEdit(segment.sectionId!), editRef: sectionActions.editRefFor(segment.sectionId) }
              : {})}
            {...(segment.timing !== null && segment.sectionId !== null
              ? {
                  onLogResult: () => resultActions.open(segment.sectionId!),
                  logResultRef: resultActions.logResultRefFor(segment.sectionId),
                  ...sectionExtras?.(segment),
                }
              : {})}
          >
            {body}
          </SessionSection>
        );
      })}
      {pending ? (
        <div className={styles.placeholder} aria-busy="true">
          <p>Adding {pending.name}…</p>
        </div>
      ) : null}
      {children}
    </div>
  );
}
