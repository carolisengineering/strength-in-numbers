import type { Api, ApiResponse } from "../src/node/api.ts";

/** An in-memory stand-in for one account's API: workouts (one may be live), routines, the catalog, and a call log. */
export class FakeApi implements Api {
  calls: string[] = [];
  workouts: { id: string; live: boolean }[] = [];
  routines: { id: string; name: string }[] = [];
  catalog = [
    "barbell-back-squat",
    "barbell-bench-press",
    "conventional-deadlift",
    "overhead-press",
    "barbell-row",
    "pull-up",
  ].map((catalogKey, i) => ({ id: `0190f6c2-0000-7000-8000-${String(i).padStart(12, "0")}`, catalogKey }));
  /** Ids whose next DELETE answers 404 (someone else removed it first). */
  goneOnDelete = new Set<string>();
  /** Ids whose every DELETE answers 404 and leaves the workout listed (minor 364). */
  stuckOnDelete = new Set<string>();
  pageSize = 2;
  /** A status to answer instead, keyed by method and path template (`GET /v1/routines`, `DELETE /v1/workouts/{id}`). */
  forced = new Map<string, number>();
  private nextId = 1;
  private nextRequest = 1;

  /** Every response carries a request id, as `apiFor`'s do (refactor 2 PR 4a). */
  private answer(status: number, body: unknown = {}): ApiResponse {
    return { status, body, requestId: `fake-${this.nextRequest++}` };
  }

  async get(path: string): Promise<ApiResponse> {
    this.calls.push(`GET ${path}`);
    const forced = this.forced.get(`GET ${path.split("?")[0]}`);
    if (forced !== undefined) return this.answer(forced);
    if (path === "/v1/workouts/active") {
      const live = this.workouts.find((w) => w.live);
      return live ? this.answer(200, { id: live.id }) : this.answer(404, {});
    }
    if (path.startsWith("/v1/workouts?")) {
      const url = new URL(path, "http://x");
      const start = Number(url.searchParams.get("cursor") ?? "0");
      const finished = this.workouts.filter((w) => !w.live);
      const items = finished.slice(start, start + this.pageSize).map((w) => ({ id: w.id }));
      const next = start + this.pageSize < finished.length ? String(start + this.pageSize) : null;
      return this.answer(200, { items, next });
    }
    if (path === "/v1/routines") return this.answer(200, { routines: this.routines });
    if (path === "/v1/exercises") return this.answer(200, { exercises: this.catalog, syncToken: "1.1" });
    return this.answer(404, {});
  }

  async post(path: string, body: unknown): Promise<ApiResponse> {
    this.calls.push(`POST ${path}`);
    const forced = this.forced.get(`POST ${path}`);
    if (forced !== undefined) return this.answer(forced);
    if (path === "/v1/routines") {
      const id = `0190f6c2-2222-7000-8000-${String(this.nextId++).padStart(12, "0")}`;
      this.routines.push({ id, name: (body as { name: string }).name });
      return this.answer(201, { id, name: (body as { name: string }).name });
    }
    return this.answer(404, {});
  }

  async patch(path: string): Promise<ApiResponse> {
    this.calls.push(`PATCH ${path}`);
    return this.answer(404, {});
  }

  async del(path: string): Promise<ApiResponse> {
    this.calls.push(`DELETE ${path}`);
    const forced = this.forced.get("DELETE /v1/workouts/{id}");
    if (forced !== undefined) return this.answer(forced);
    const id = path.split("/").pop()!;
    if (this.stuckOnDelete.has(id)) return this.answer(404);
    if (this.goneOnDelete.delete(id)) {
      this.workouts = this.workouts.filter((w) => w.id !== id);
      return this.answer(404);
    }
    const before = this.workouts.length;
    this.workouts = this.workouts.filter((w) => w.id !== id);
    return this.answer(this.workouts.length < before ? 204 : 404);
  }
}
