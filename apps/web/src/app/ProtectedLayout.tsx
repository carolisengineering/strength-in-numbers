import { useLayoutEffect } from "react";
import { ApiError } from "../api/problem";
import { isAccountDeleted } from "../features/account/accountDeleted";
import { AccountDeletedConfirmation } from "../features/account/AccountDeletedConfirmation";
import { useAccountDeletion } from "../features/account/useDeleteAccount";
import { CatalogProvider } from "../features/catalog/CatalogProvider";
import { HevyAutoPush } from "../features/hevy/send/useHevyAutoPush";
import { reportMeUnexpected } from "../features/me/reportMe";
import { useMe } from "../features/me/useMe";
import { HistoryRecordsClientProvider } from "../features/history/HistoryRecordsClientProvider";
import { ProgressClientProvider } from "../features/progress/ProgressClientProvider";
import { RoutineClientProvider } from "../features/routines/RoutineClientProvider";
import { WorkoutClientProvider } from "../features/workouts/WorkoutClientProvider";
import { AccountDeleted } from "../screens/AccountDeleted";
import { useReportedFailure } from "../observability/useReportedFailure";
import { RetryScreen } from "../screens/RetryScreen";
import { Spinner } from "../ui/Spinner";
import { clearSessionEnded } from "../storage/storage";
import { AppShell } from "./AppShell";
import { AppTelemetry } from "./AppTelemetry";
import { ScreenClock } from "../observability/ScreenClock";
import { CrossTabSignOut } from "./CrossTabSignOut";

/**
 * Protected layout route + the `me`-query half of the bootstrap gate
 * (Spec 04.0 §5 / §6.5). It only mounts under `<ProtectedRoute>` (so the user is
 * already authenticated and public routes never trigger `GET /v1/me`), and holds
 * the protected `<Outlet/>` closed until `GET /v1/me` resolves:
 *
 *   a successful DELETE /v1/account (mutation cache) -> <AccountDeletedConfirmation/> (Spec 12)
 *   pending                              -> <Spinner/>
 *   403 account-deleted (ApiError)       -> <AccountDeleted/> (logs out on mount)
 *   503 auth-unavailable / network / any -> <RetryScreen/> ("Try again" refetches)
 *   200 (incl. `isNewUser: true`)        -> <AppShell/> (which renders the <Outlet/>)
 *                                           inside <CatalogProvider> and <WorkoutClientProvider>
 *
 * Spec 04.1 §5: the gate is unchanged; only the `200` branch now renders the
 * styled shell instead of a bare `<Outlet/>`. Spec 06.1 mounts the catalog and
 * workout-client providers around it; Spec 08.0 adds the history/records read clients; Spec 08.1 adds the progress client; Spec 10.0 the routine client; Spec 20.2 mounts Hevy's auto-push beside the shell; Spec 13.2 the telemetry sender.
 */
export function ProtectedLayout() {
  const deletion = useAccountDeletion();
  const query = useMe({ enabled: !deletion });
  // Refactor 2 PR 3b §4.3: the gate is the one place the `me` read is consumed once; a 403 account-deleted is the
  // gate's own answer, and the reporter skips it.
  useReportedFailure(query, "me", "load-me", reportMeUnexpected);
  // Spec 06.6 AC25: a new session has loaded, so another tab's earlier sign-out no longer refuses this one's writes. A
  // layout effect, so it runs before any screen's own effect stores something.
  const signedIn = query.data !== undefined;
  useLayoutEffect(() => {
    if (signedIn) clearSessionEnded();
  }, [signedIn]);

  // Spec 12 D3: once the delete is accepted, render the confirmation INSTEAD of the providers below —
  // unmounting them is what actually stops catalog sync, the outbox drain and the read clients.
  if (deletion) return <AccountDeletedConfirmation deletion={deletion} />;

  // Spec 06.6 AC24: a tab still loading `me`, or offering Try again, hears a sign-out elsewhere too.
  if (query.isPending) {
    return (
      <>
        <CrossTabSignOut />
        <Spinner label="Loading your account…" />
      </>
    );
  }

  if (query.isError) {
    const { error } = query;
    if (isAccountDeleted(error)) {
      return <AccountDeleted />;
    }
    return (
      <>
        <CrossTabSignOut />
        <RetryScreen
          onRetry={() => void query.refetch()}
          busy={query.isFetching}
          requestId={error instanceof ApiError ? error.requestId : undefined}
        />
      </>
    );
  }

  // Spec 06.1: both providers mount only once `GET /v1/me` is 200 — the catalog is per user, and the
  // workout client needs an authenticated API client.
  return (
    <CatalogProvider userId={query.data.id}>
      <WorkoutClientProvider userId={query.data.id}>
        <HistoryRecordsClientProvider>
          <ProgressClientProvider>
            <RoutineClientProvider>
              {/* Spec 13.2 AC24: first, so each move's clock starts before the new screen renders. */}
              <ScreenClock />
              {/* Spec 20.2 AC25: inside the catalog and workout client, so a finish anywhere can reach Hevy. */}
              <HevyAutoPush />
              {/* Spec 13.2 AC23: usage and speed are sent only while signed in. */}
              <AppTelemetry />
              <CrossTabSignOut />
              <AppShell />
            </RoutineClientProvider>
          </ProgressClientProvider>
        </HistoryRecordsClientProvider>
      </WorkoutClientProvider>
    </CatalogProvider>
  );
}
