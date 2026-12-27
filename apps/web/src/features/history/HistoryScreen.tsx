import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { reportError } from "../../observability/reportError";
import { useScreenShown } from "../../observability/useScreenShown";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { InlineNotice } from "../../ui/InlineNotice";
import { RowList } from "../../ui/RowList";
import { Screen } from "../../ui/Screen";
import { Spinner } from "../../ui/Spinner";
import { useUnitPreference } from "../me/useUnitPreference";
import { classifyApiError } from "../../api/classifyError";
import { reportUnexpected } from "../../observability/reportUnexpected";
import { HistoryRow } from "./HistoryRow";
import { HISTORY_KEYS, flattenHistory, isStaleCursor, useHistoryList } from "./queries";
import styles from "./HistoryScreen.module.css";

/** Finished workouts, newest first, a page at a time (Spec 08.0 §5.2). "Load more", never infinite scroll (D3). */
export function HistoryScreen() {
  const query = useHistoryList();
  useScreenShown("history", query.data !== undefined); // Spec 13.2 AC24
  const queryClient = useQueryClient();
  const unitPreference = useUnitPreference();
  // One silent reset per mount: a server that keeps answering 422 cannot become a request loop (AC17).
  const resetUsed = useRef(false);
  const resetting = isStaleCursor(query.error) && !resetUsed.current;

  useEffect(() => {
    if (!query.error) return;
    if (isStaleCursor(query.error)) {
      // `validation` is an expected kind, so `reportUnexpected` would drop it: report every time (§5.4).
      reportError(query.error, { source: "history", op: "stale-cursor" });
      if (!resetUsed.current) {
        resetUsed.current = true;
        void queryClient.resetQueries({ queryKey: HISTORY_KEYS.list });
      }
      return;
    }
    reportUnexpected("history", "load-history", query.error);
  }, [query.error, queryClient]);

  // Retrying a dead cursor can only fail again: a stale-cursor error restarts from page 1 instead.
  const retryNextPage = () =>
    void (isStaleCursor(query.error) ? queryClient.resetQueries({ queryKey: HISTORY_KEYS.list }) : query.fetchNextPage());

  if (query.isPending || resetting) return <Spinner label="Loading your history…" />;

  const failure = query.error ? classifyApiError(query.error) : null;

  if (query.data === undefined) {
    return (
      <Screen title="History" hideTitle>
        <InlineNotice tone="error" requestId={failure?.requestId ?? null} actionLabel="Try again" onAction={() => void query.refetch()}>
          Couldn't load your history
        </InlineNotice>
      </Screen>
    );
  }

  const rows = flattenHistory(query.data.pages);

  return (
    <Screen title="History" hideTitle>
      {query.isRefetchError ? (
        <InlineNotice tone="error" requestId={failure?.requestId ?? null} actionLabel="Try again" onAction={() => void query.refetch()}>
          Couldn't refresh your history
        </InlineNotice>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState text="No finished workouts yet" to="/app/workouts" linkText="Go to Workouts" />
      ) : (
        <RowList label="Finished workouts">
          {rows.map((workout) => (
            <li key={workout.id}>
              <HistoryRow workout={workout} unitPreference={unitPreference} />
            </li>
          ))}
        </RowList>
      )}
      {query.isFetchNextPageError ? (
        <InlineNotice
          tone="error"
          requestId={failure?.requestId ?? null}
          actionLabel="Try again"
          onAction={retryNextPage}
        >
          Couldn't load more
        </InlineNotice>
      ) : query.hasNextPage ? (
        <div className={styles.more}>
          {/* Disabled during any fetch: `fetchNextPage` would cancel an in-flight refresh and keep stale rows. */}
          <Button variant="secondary" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </Screen>
  );
}
