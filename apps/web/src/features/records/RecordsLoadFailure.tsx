import { InlineNotice } from "../../ui/InlineNotice";

/** The records read's failure notice, beside whatever the block already shows (08.0 AC19, 17.6 AC1). */
export function RecordsLoadFailure({ query, requestId }: { query: { isError: boolean; refetch: () => unknown }; requestId: string | null }) {
  if (!query.isError) return null;
  return (
    <InlineNotice tone="error" requestId={requestId} actionLabel="Try again" onAction={() => void query.refetch()}>
      Couldn't load records
    </InlineNotice>
  );
}
