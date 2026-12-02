import { ProgressSeriesSchema, type ProgressSeries } from "@sin/core";
import type { ApiClient } from "../../api";
import { queryString } from "../../api/queryString";

/** `GET /v1/progress/exercises/{id}` (Spec 07.2), React-free. Knows nothing about ranges or clocks (AC5). */
export interface ProgressClient {
  getSeries(exerciseId: string, params: { from?: string }): Promise<ProgressSeries>;
}

export function createProgressClient(api: Pick<ApiClient, "get">): ProgressClient {
  return {
    getSeries: (exerciseId, { from }) =>
      api.get(`/v1/progress/exercises/${encodeURIComponent(exerciseId)}${queryString({ from })}`, ProgressSeriesSchema),
  };
}
