import {
  EquipmentResponse,
  MuscleGroupsResponse,
  type Equipment,
  type MuscleGroup,
} from "@sin/core";
import { useQuery } from "@tanstack/react-query";

import type { ApiClient } from "../../api";
import { useApi } from "../../auth/useApi";

const byDisplayOrder = <T extends { displayOrder: number }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.displayOrder - b.displayOrder);

/**
 * A reference table read (Spec 06.0 §6.8). A plain query, not the catalog
 * store: the table is tiny, changes only on a deploy, and has no local merge
 * state. `staleTime: Infinity` → one request per page load.
 */
function useReferenceList<T extends { displayOrder: number }>(key: string, read: (api: ApiClient) => Promise<readonly T[]>) {
  const api = useApi();
  return useQuery<T[]>({
    queryKey: [key],
    queryFn: async () => byDisplayOrder(await read(api)),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** `GET /v1/muscle-groups`. */
export function useMuscleGroups() {
  return useReferenceList<MuscleGroup>("muscle-groups", async (api) => (await api.get("/v1/muscle-groups", MuscleGroupsResponse)).muscleGroups);
}

/** `GET /v1/equipment` — same shape and caching as `useMuscleGroups`. */
export function useEquipment() {
  return useReferenceList<Equipment>("equipment", async (api) => (await api.get("/v1/equipment", EquipmentResponse)).equipment);
}
