import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ blobs: [] as { blob: Blob; filename: string }[], blocked: false }));
vi.mock("../../account/saveBlob", () => ({
  saveBlob: (blob: Blob, filename: string) => {
    if (saved.blocked) throw new Error("blocked");
    saved.blobs.push({ blob, filename });
  },
}));

import { API_BASE_URL, stubAccountEnv, unstubAccountEnv } from "../../../test/accountHarness";
import { USER_ID, VALID_KEY, clearHevyKey, renderHevyScreen, setInstantPacing, templatesHandler, userInfoOk } from "../../../test/hevyHarness";
import { server } from "../../../test/msw/server";
import { hevyKeyStore } from "../keyStore";
import { CHANGE_MARKERS, CHOOSE_MARKERS, DOWNLOAD_FAILED, MAPPING_OFFLINE, NO_MARKERS, markersLine, pairedCount } from "../messages";
import { PAIRINGS_PATH } from "../paths";
import { auth } from "../../../test/authStub";
import { observability } from "../../../test/observabilityStub";
import { cssRuleBody, readSource } from "../../../test/sourceScan";

const MAPPING_URL = `${API_BASE_URL}/v1/hevy/mapping`;
const pair = (id: string, role: string, exerciseId: string | null = null) => ({
  hevyTemplateId: id,
  hevyTitle: `Title ${id}`,
  hevyType: "weight_reps",
  role,
  exerciseId,
  exerciseActive: exerciseId === null ? null : true,
  measureRule: null,
  exportAs: role === "exercise",
});

beforeEach(() => {
  stubAccountEnv();
  auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");
  setInstantPacing();
  clearHevyKey();
  server.use(userInfoOk());
});
afterEach(() => {
  clearHevyKey();
  unstubAccountEnv();
});

describe("20.0 AC17 — the card", () => {
  it("counts exercise pairs only, names the markers, and links to Pairings", async () => {
    server.use(
      http.get(MAPPING_URL, () =>
        HttpResponse.json({
          pairs: [
            pair("A", "exercise", "0192a1b2-0000-7000-8000-000000000001"),
            pair("B", "exercise", "0192a1b2-0000-7000-8000-000000000002"),
            pair("S", "skip"),
            pair("W", "warmup_placeholder"),
            pair("X", "workout_placeholder"),
          ],
          sectionRules: [],
        }),
      ),
    );
    renderHevyScreen();
    expect(await screen.findByText(pairedCount(2))).toBeInTheDocument();
    expect(screen.getByText(markersLine(["Title W", "Title X"]))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Review pairings/ })).toHaveAttribute("href", PAIRINGS_PATH);
  });

  it("with no markers it says so and offers to choose them", async () => {
    renderHevyScreen();
    expect(await screen.findByText(NO_MARKERS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: CHOOSE_MARKERS })).toBeInTheDocument();
  });

  it("without a key, Load a file is disabled; with one it is enabled", async () => {
    renderHevyScreen();
    expect(await screen.findByRole("button", { name: "Load a file" })).toBeDisabled();
    clearHevyKey();
    hevyKeyStore.set(USER_ID, VALID_KEY, { remember: false });
    expect(await screen.findByRole("button", { name: "Load a file" })).toBeEnabled();
  });
});

describe("20.0 AC23 — a download whose re-read fails saves nothing (final review)", () => {
  // Refactor 2 PR 3a final review: reported only by the Hevy screens' one rule (`hevyReportable`): the network and a
  // 4xx or 5xx from this app's API are expected; a reply the app can't read is not.
  it.each([
    ["offline", () => HttpResponse.error(), MAPPING_OFFLINE, false],
    ["a 500", () => HttpResponse.json({ type: "x/internal", title: "t", status: 500, detail: "d", instance: "i" }, { status: 500, headers: { "content-type": "application/problem+json" } }), DOWNLOAD_FAILED, false],
    ["a 404", () => HttpResponse.json({ type: "x/not-found", title: "t", status: 404, detail: "d", instance: "i" }, { status: 404, headers: { "content-type": "application/problem+json" } }), DOWNLOAD_FAILED, false],
    ["a reply the app can't read", () => HttpResponse.json({ unexpected: true }), DOWNLOAD_FAILED, true],
  ])("%s: no file, and the status line says why", async (_label, reply, sentence, reported) => {
    saved.blobs = [];
    server.use(http.get(MAPPING_URL, () => HttpResponse.json({ pairs: [pair("A", "exercise", "0192a1b2-0000-7000-8000-000000000001")], sectionRules: [] }), { once: true }));
    renderHevyScreen();
    await screen.findByText(pairedCount(1));
    server.use(http.get(MAPPING_URL, reply));
    await userEvent.click(screen.getByRole("button", { name: "Download file" }));
    await waitFor(() => expect(screen.getByTestId("hevy-mapping-status")).toHaveTextContent(sentence));
    expect(saved.blobs).toEqual([]);
    expect(observability.reportError.mock.calls).toEqual(reported ? [[expect.any(Error), { source: "hevy", op: "file" }]] : []);
  });
});

describe("refactor 2 F §2.4 — a download the browser blocks", () => {
  afterEach(() => {
    saved.blocked = false;
  });

  it("a blocked download says so and is reported (refactor 2 F §2.4)", async () => {
    saved.blobs = [];
    saved.blocked = true;
    server.use(http.get(MAPPING_URL, () => HttpResponse.json({ pairs: [pair("A", "exercise", "0192a1b2-0000-7000-8000-000000000001")], sectionRules: [] })));
    renderHevyScreen();
    await screen.findByText(pairedCount(1));
    await userEvent.click(screen.getByRole("button", { name: "Download file" }));
    await waitFor(() => expect(screen.getByTestId("hevy-mapping-status")).toHaveTextContent(DOWNLOAD_FAILED));
    // Refactor 2 PR 3a §3.4: the browser's refusal goes out as itself under the screen's source.
    expect(observability.reportError.mock.calls).toEqual([[expect.any(Error), { source: "hevy", op: "file" }]]);
    expect(screen.getByRole("button", { name: "Download file" })).toBeEnabled();
    expect(saved.blobs).toEqual([]);
  });
});

describe("Minor 183 — with markers set, they can still be changed", () => {
  it("one marker set: the markers line and a Change markers button that opens the sheet", async () => {
    hevyKeyStore.set(USER_ID, VALID_KEY, { remember: false });
    server.use(http.get(MAPPING_URL, () => HttpResponse.json({ pairs: [pair("W", "warmup_placeholder")], sectionRules: [] })), templatesHandler([]));
    renderHevyScreen();
    expect(await screen.findByText(markersLine(["Title W"]))).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: CHANGE_MARKERS }));
    expect(await screen.findByRole("dialog", { name: "Section markers" })).toBeInTheDocument();
  });
});

describe("minor 819 — the mapping card's status line draws the same focus ring as the key card and the pairings screen", () => {
  it("minor 819: one .status:focus-visible rule on all three", () => {
    const [mapping, key, pairings] = ["./MappingCard.module.css", "../HevyKeyCard.module.css", "../pairings/PairingsScreen.module.css"].map((path) =>
      cssRuleBody(readSource(import.meta.url, path), ".status:focus-visible"),
    );
    expect(mapping).toContain("outline: var(--focus-ring-width) solid var(--color-focus)");
    expect(mapping).toBe(key);
    expect(mapping).toBe(pairings);
  });
});
