import { sinEquipmentToHevy, sinMuscleToHevy, type HevyTemplate, type HevyType, type UnmappedExercise } from "@sin/core";
import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";

import { Button } from "../../../ui/Button";
import { SearchInput } from "../../../ui/SearchInput";
import { Select } from "../../../ui/Select";
import { Sheet } from "../../../ui/Sheet";
import { SheetActions, sheetError, type SheetError } from "../../../ui/SheetActions";
import { MODALITY_LABELS } from "../../catalog/labels";
import { useCatalog } from "../../catalog/useCatalog";
import { HevyError, hevyKindOf, reportHevyFailure } from "../client/hevyErrors";
import { HEVY_TYPE_LABELS } from "../labels";
import { SEARCH_HEVY_EXERCISES } from "../messages";
import { useHevyMapping } from "../mapping/useHevyMapping";
import { reportMappingFailure, useMappingMutations } from "../mapping/useMappingMutations";
import { hevyTemplatesQuery, useHevyTemplates } from "../mapping/useHevyTemplates";
import { useHevyClient } from "../useHevyClient";
import {
  acceptableTemplates,
  allowedHevyTypes,
  canContinue,
  cardOf,
  createDraftFor,
  initialExportCards,
  leftOut,
  matchReducer,
  upsertsFor,
  type CreateDraft,
  type ExportCard,
  type MatchMode,
} from "./exportPairing";
import { hevyExerciseCreateBody } from "./hevyExerciseCreateBody";
import { HEVY_SEND_COPY as C, hevyFailureSentence } from "./messages";
import { rootOfRows } from "./rootOf";
import styles from "./MatchForHevySheet.module.css";

// Plan copy.
const LOADING = "Loading Hevy exercises…";
const CREATED = "Created in Hevy.";
const pairedWith = (title: string) => `Paired with ${title}`;
const LEFT_OUT = "Left out of this workout.";
const CHANGE = "Change";
// Owner call 2026-12-06 (minor 500, #453): the card's own way out of pick and create, so the sheet's Cancel is the only Cancel.
const BACK = "Back";

// Plan copy.
const ALREADY_IN_HEVY = "Hevy already has an exercise with this title. Pick it instead.";
const AT_LEAST_ONE = "At least one exercise has to go to Hevy.";
// Plan copy (minor 259).
const NOT_SURE_CREATED = "Not sure whether Hevy created it. Check Hevy before creating it again.";
const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Hevy's custom exercise with this title, if it holds one (code review 1/2). */
const customTitled = (templates: readonly HevyTemplate[] | undefined, title: string) => (templates ?? []).find((t) => t.is_custom && sameTitle(t.title, title));
const hasCustomTitled = (templates: readonly HevyTemplate[] | undefined, title: string) => customTitled(templates, title) !== undefined;
/** A failed create that may still have reached Hevy: the network, a `5xx`, an unreadable reply (as AC9 for a send). */
const mayHaveCreated = (err: unknown) => !(err instanceof HevyError) || err.kind === "network" || err.kind === "server" || err.kind === "unexpected_reply";

/**
 * Spec 20.2 AC13 / AC14, §5.2: "Match exercises for Hevy" — one card per unmapped exercise: pick a Hevy exercise,
 * create one in Hevy (after a confirmation, once, never retried), or leave it out of this send. Continue saves the
 * picks and creates as pairs (one `PATCH`), then hands back the exercises left out. Mounted only while open, because
 * it reads Hevy's template list.
 */
export function MatchForHevySheet({
  unmapped,
  exerciseCount,
  onCancel,
  onDone,
}: {
  unmapped: readonly UnmappedExercise[];
  /** The workout's distinct exercises: leaving every one out would send an empty workout (code review 8). */
  exerciseCount: number;
  onCancel: () => void;
  onDone: (leaveOut: Set<string>) => void;
}) {
  const templates = useHevyTemplates();
  const mapping = useHevyMapping();
  const { patch } = useMappingMutations();
  const catalog = useCatalog();
  const client = useHevyClient();
  const queryClient = useQueryClient();
  const ids = useId();
  const rows = catalog.state.rows;
  // Minor 265: the send's own lookup, so the sheet and the send agree on which pair an exercise has.
  const rootOf = useMemo(() => rootOfRows(rows), [rows]);
  const [cards, setCards] = useState<ExportCard[]>(() => initialExportCards(unmapped, mapping.data ?? { pairs: [], sectionRules: [] }, rootOf));
  /** Each card's mode, search, draft, error and unsure create (refactor PR 14b). */
  const [match, dispatchMatch] = useReducer(matchReducer, {});
  const [saveError, setSaveError] = useState<SheetError | null>(null);
  const [saving, setSaving] = useState(false);
  /**
   * AC14: one create per card, never twice (a ref, so two clicks in one tick make one request). `locked` is its render
   * twin (#445): while a card's create or check runs, its button is busy and its Back, title and type are disabled,
   * so Hevy's reply never lands on a choice made after the tap.
   */
  const creating = useRef(new Set<string>());
  const [locked, setLocked] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Final review I4: what Hevy already created for each exercise on this sheet. Hevy can't delete a custom exercise, so
   * Change then Create in Hevy reuses it instead of making a second one.
   */
  const created = useRef(new Map<string, { draft: CreateDraft; id: string }>());

  // AC21: focus moves to the sheet's heading on open.
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const heading = marker.current?.closest("dialog")?.querySelector("h2");
    if (heading instanceof HTMLElement) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }, []);

  const setChoice = (id: string, choice: ExportCard["choice"]) => setCards((cs) => cs.map((c) => (c.exercise.exerciseId === id ? { ...c, choice } : c)));
  const setMode = (id: string, mode: MatchMode) => dispatchMatch({ type: "setMode", id, mode });

  const startCreate = (exercise: UnmappedExercise) => {
    const made = created.current.get(exercise.exerciseId);
    if (made) {
      setChoice(exercise.exerciseId, { kind: "create", draft: made.draft, created: { id: made.id } });
      return;
    }
    const row = rows.find((r) => r.id === exercise.exerciseId);
    dispatchMatch({ type: "startCreate", id: exercise.exerciseId, draft: createDraftFor(exercise, row) });
  };

  /**
   * What Create and Check Hevy share: one at a time per card (AC14, checked first, minor 1128) and Hevy's list read fresh
   * for `fn`. Each caller clears what it shows at the start of its `fn`, so a read canceled elsewhere leaves the card's
   * sentence up (minor 1229), and catches its own failures (minor 1106: a check keeps the unsure reason).
   */
  const withCardCreate = async (id: string, fn: (templates: HevyTemplate[]) => Promise<void>) => {
    if (client === null || creating.current.has(id)) return;
    creating.current.add(id);
    setLocked((ids) => new Set(ids).add(id));
    try {
      const fresh = await queryClient.fetchQuery({ ...hevyTemplatesQuery(client), staleTime: 0 });
      await fn(fresh);
    } finally {
      creating.current.delete(id);
      setLocked((ids) => {
        const next = new Set(ids);
        next.delete(id);
        return next;
      });
    }
  };

  const confirmCreate = async (exercise: UnmappedExercise) => {
    const id = exercise.exerciseId;
    const draft = cardOf(match, id).draft;
    if (!draft || client === null) return;
    // Minor 1004: only a failure after the create was sent may have made one; a failed fresh read made nothing.
    let sent = false;
    try {
      // Hevy can't delete a custom exercise: read its list fresh, and never make a second one with this title (a lost
      // reply may have made the first; code review 1/2).
      await withCardCreate(id, async (fresh) => {
        dispatchMatch({ type: "setError", id, error: "" });
        if (hasCustomTitled(fresh, draft.title)) return;
        sent = true;
        const reply = await client.createTemplate(hevyExerciseCreateBody(draft));
        took(exercise, draft, reply.id);
      });
    } catch (err) {
      // A key saved or removed here (useHevyKey removes the templates query), or a cleared cache, cancels the fresh read; nothing was sent, so the card keeps its step (minor 1148).
      if (isCancelledError(err)) return;
      if (err instanceof HevyError && err.kind === "limit") {
        dispatchMatch({ type: "createLimited", id, error: C.templateLimit });
        setChoice(id, null);
      } else {
        const kind = hevyKindOf(err);
        reportHevyFailure(err, "create-template", "hevy-send");
        // Minor 259: Hevy may have made it; a second tap could make a second, so the card asks Hevy instead.
        if (sent && mayHaveCreated(err)) dispatchMatch({ type: "createUnsure", id, sent: draft, error: NOT_SURE_CREATED });
        else dispatchMatch({ type: "setError", id, error: hevyFailureSentence(kind) });
      }
    }
  };

  /** The create landed (or a check found it): the card pairs with it, saved at once. */
  const took = (exercise: UnmappedExercise, draft: CreateDraft, hevyId: string) => {
    created.current.set(exercise.exerciseId, { draft, id: hevyId });
    const choice = { kind: "create" as const, draft, created: { id: hevyId } };
    setChoice(exercise.exerciseId, choice);
    dispatchMatch({ type: "setUnsure", id: exercise.exerciseId, unsure: undefined });
    dispatchMatch({ type: "setError", id: exercise.exerciseId, error: "" });
    // Saved at once, so a Cancel can't leave Hevy holding an exercise nothing pairs. A failed save is reported and shows
    // nothing: Continue saves it again (minor 1149).
    patch.mutateAsync({ upsert: upsertsFor([{ exercise, choice }]) }).catch((err: unknown) => void reportMappingFailure(err, "mapping-patch", { source: "hevy-send" }));
  };

  /**
   * Minor 259: after an unclear create, read Hevy's list fresh: found, the card takes it; not there, Create is back.
   * Minor 1106: a failed check keeps the unsure reason and says its own sentence on a line of its own.
   */
  const checkCreate = async (exercise: UnmappedExercise) => {
    const id = exercise.exerciseId;
    const draft = cardOf(match, id).unsure;
    if (!draft || client === null) return;
    try {
      await withCardCreate(id, async (fresh) => {
        dispatchMatch({ type: "setCheckFailure", id, failure: undefined });
        const found = customTitled(fresh, draft.title);
        if (found) took(exercise, draft, found.id);
        else {
          dispatchMatch({ type: "setUnsure", id, unsure: undefined });
          dispatchMatch({ type: "setError", id, error: "" });
        }
      });
    } catch (err) {
      // A key saved or removed here (useHevyKey removes the templates query), or a cleared cache, cancels the fresh read; nothing was sent, so the card keeps its step (minor 1148).
      if (isCancelledError(err)) return;
      reportHevyFailure(err, "check-template", "hevy-send");
      dispatchMatch({ type: "setCheckFailure", id, failure: hevyFailureSentence(hevyKindOf(err)) });
    }
  };

  const allLeftOut = leftOut(cards).size >= exerciseCount;

  const proceed = async () => {
    if (!canContinue(cards) || allLeftOut || saving) return;
    setSaving(true);
    setSaveError(null);
    const upsert = upsertsFor(cards);
    try {
      if (upsert.length > 0) await patch.mutateAsync({ upsert });
    } catch (err) {
      setSaveError(sheetError(reportMappingFailure(err, "mapping-patch", { source: "hevy-send" })));
      setSaving(false);
      return;
    }
    onDone(leftOut(cards));
  };

  return (
    <Sheet open title={C.matchTitle} onClose={onCancel} dismissible={!saving} dismissLabel={C.cancel}>
      <div ref={marker} className={styles.body}>
        {cards.map(({ exercise, choice }) => {
          const id = exercise.exerciseId;
          const card = cardOf(match, id);
          const mode = choice !== null ? null : card.mode;
          const draft = card.draft;
          const busy = locked.has(id);
          const query = card.search.trim().toLowerCase();
          const options = acceptableTemplates(templates.data ?? [], exercise.modality).filter((t) => t.title.toLowerCase().includes(query));
          // Minor 1126: Create says why it is off, and Check Hevy why it is there.
          const errorId = `${ids}-${id}-error`;
          const alreadyId = `${ids}-${id}-already`;
          const already = draft !== undefined && card.unsure === undefined && hasCustomTitled(templates.data, draft.title);
          return (
            <fieldset key={id} className={styles.card}>
              <legend className={styles.name}>{exercise.name}</legend>
              <p className={styles.meta}>{`${MODALITY_LABELS[exercise.modality]} · ${C.usedHere}`}</p>
              {/* #446: drawn only while the card has no choice; the error stays in the card's state, so Change shows it again.
                  Minor 1230: Pick hides the unsure reason (it is about Create); Back shows it again. */}
              {card.error && choice === null && !(mode === "pick" && card.unsure !== undefined) ? (
                <p id={errorId} className={styles.error} role="alert">
                  {card.error}
                </p>
              ) : null}
              {choice !== null ? (
                <div className={styles.row}>
                  <p className={styles.text}>
                    {choice.kind === "pick" ? pairedWith(choice.template.title) : choice.kind === "create" ? CREATED : LEFT_OUT}
                  </p>
                  <Button variant="secondary" onClick={() => (setChoice(id, null), setMode(id, "choose"))}>
                    {CHANGE}
                  </Button>
                </div>
              ) : null}
              {mode === "choose" ? (
                <div className={styles.actions}>
                  <Button variant="secondary" onClick={() => setMode(id, "pick")}>
                    {C.pick}
                  </Button>
                  <Button variant="secondary" onClick={() => startCreate(exercise)}>
                    {C.create}
                  </Button>
                  <Button variant="secondary" onClick={() => setChoice(id, { kind: "leave" })}>
                    {C.leaveOut}
                  </Button>
                </div>
              ) : null}
              {mode === "pick" ? (
                <div className={styles.pick}>
                  <SearchInput label={SEARCH_HEVY_EXERCISES} value={card.search} onChange={(search) => dispatchMatch({ type: "setSearch", id, search })} />
                  {templates.isPending ? <p className={styles.text}>{LOADING}</p> : null}
                  {templates.isError && templates.data === undefined ? (
                    <div className={styles.row}>
                      <p className={styles.error} role="alert">
                        {hevyFailureSentence(hevyKindOf(templates.error))}
                      </p>
                      <Button variant="secondary" onClick={() => void templates.refetch()}>
                        {C.tryAgain}
                      </Button>
                    </div>
                  ) : null}
                  <ul className={styles.options}>
                    {options.map((t) => (
                      <li key={t.id}>
                        <Button variant="secondary" onClick={() => setChoice(id, { kind: "pick", template: t })}>
                          {`${t.title} · ${HEVY_TYPE_LABELS[t.type!]}`}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button variant="secondary" onClick={() => setMode(id, "choose")}>
                    {BACK}
                  </Button>
                </div>
              ) : null}
              {mode === "create" && draft ? (
                <div className={styles.create}>
                  <label className={styles.field}>
                    <span>Title</span>
                    <input type="text" value={draft.title} disabled={busy} onChange={(e) => dispatchMatch({ type: "editDraft", id, draft: { ...draft, title: e.target.value } })} />
                  </label>
                  <label className={styles.field}>
                    <span>Hevy type</span>
                    <Select value={draft.hevyType} disabled={busy} onChange={(e) => dispatchMatch({ type: "editDraft", id, draft: { ...draft, hevyType: e.target.value as HevyType } })}>
                      {allowedHevyTypes(exercise.modality).map((t) => (
                        <option key={t} value={t}>
                          {HEVY_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <p className={styles.meta}>{`Primary muscle: ${sinMuscleToHevy(draft.primaryMuscle)}`}</p>
                  <p className={styles.meta}>{`Other muscles: ${[...new Set(draft.otherMuscles.map(sinMuscleToHevy))].join(", ") || "none"}`}</p>
                  <p className={styles.meta}>{`Equipment: ${sinEquipmentToHevy(draft.equipment)}`}</p>
                  {/* Minor 1101: a polite region mounted with the create step, so "already has" is heard when it appears. */}
                  <div className={styles.createNotes} role="status" aria-atomic="false">
                    <p className={styles.text}>{C.createWarning}</p>
                    {already ? (
                      <p id={alreadyId} className={styles.error}>
                        {ALREADY_IN_HEVY}
                      </p>
                    ) : null}
                  </div>
                  <div className={styles.actions}>
                    <Button variant="secondary" disabled={busy} onClick={() => setMode(id, "choose")}>
                      {BACK}
                    </Button>
                    {card.unsure !== undefined ? (
                      <Button variant="secondary" busy={busy} aria-describedby={card.error ? errorId : undefined} onClick={() => void checkCreate(exercise)}>
                        {C.checkHevy}
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        disabled={draft.title.trim() === "" || already}
                        aria-describedby={already ? alreadyId : undefined}
                        busy={busy}
                        onClick={() => void confirmCreate(exercise)}
                      >
                        {C.create}
                      </Button>
                    )}
                  </div>
                  {card.checkFailure ? (
                    <p className={styles.error} role="alert">
                      {card.checkFailure}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </fieldset>
          );
        })}
        {/* Spec 17.10: Continue keeps its secondary look (20.2's), in the primary slot; the reason it is off is the
            row's status line. */}
        <SheetActions
          error={saveError}
          status={allLeftOut ? AT_LEAST_ONE : undefined}
          primary={
            <Button variant="secondary" disabled={!canContinue(cards) || allLeftOut || saving} busy={saving} onClick={() => void proceed()}>
              {C.continue}
            </Button>
          }
        />
      </div>
    </Sheet>
  );
}
