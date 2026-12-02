import type { PersonalRecord } from "@sin/core";
import type { ApiClient } from "../../api";
import { queryString } from "../../api/queryString";
import { TolerantPersonalRecordsResponseSchema } from "./tolerantRecords";

/** `GET /v1/personal-records` (Spec 07.0 §5), React-free. `exerciseId` is for Spec 08.1. */
export interface RecordsClient {
  listRecords(filter: { workoutId?: string; exerciseId?: string }): Promise<PersonalRecord[]>;
}

export function createRecordsClient(api: Pick<ApiClient, "get">): RecordsClient {
  return {
    async listRecords({ workoutId, exerciseId }) {
      const body = await api.get(`/v1/personal-records${queryString({ workoutId, exerciseId })}`, TolerantPersonalRecordsResponseSchema);
      return body.records;
    },
  };
}
