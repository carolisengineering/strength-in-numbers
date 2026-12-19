import { act } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@auth0/auth0-react", () => ({
  // Passthrough provider + a still-initialising SDK: `bootstrap` only needs to
  // prove the real tree mounts (BootstrapGate -> Spinner), not run auth.
  Auth0Provider: ({ children }: { children: ReactNode }) => children,
  useAuth0: () => ({ isLoading: true, isAuthenticated: false }),
}));

import { bootstrap } from "./bootstrap";
import { observability } from "./test/observabilityStub";
import { resetConfigCache } from "./config";
import { resetThemeForTests } from "./ui/theme";

const VALID_ENV: Record<string, string> = {
  VITE_AUTH0_DOMAIN: "dev-tenant.us.auth0.com",
  VITE_AUTH0_CLIENT_ID: "spa-client-abc123",
  VITE_AUTH0_AUDIENCE: "https://api.strengthinnumbers.app",
  VITE_API_BASE_URL: "https://si-api-ft2f.onrender.com",
  VITE_APP_ENV: "local",
};

const stubEnv = (env: Record<string, string>): void => {
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
};

describe("AC2 — main.tsx misconfiguration fallback", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    resetConfigCache();
    root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetConfigCache();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    root.remove();
    window.history.replaceState({}, "", "/");
  });

  it("mounts the app shell when every VITE_* var is valid", () => {
    stubEnv(VALID_ENV);

    act(() => {
      bootstrap(root);
    });

    expect(root.querySelector('[data-testid="spinner"]')).not.toBeNull();
    expect(root.textContent).not.toMatch(/not set up right/i);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("renders the static misconfigured fallback and logs when a required var is blank", () => {
    stubEnv({ ...VALID_ENV, VITE_AUTH0_DOMAIN: "" });

    act(() => {
      bootstrap(root);
    });

    expect(root.textContent).toMatch(/not set up right|missing configuration/i);
    expect(root.querySelector('[data-testid="spinner"]')).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.error).mock.calls[0]?.[0]).toContain(
      "VITE_AUTH0_DOMAIN",
    );
  });
});

describe("17.0 AC23 — the stored theme is applied before React mounts", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    resetConfigCache();
    root = document.createElement("div");
    document.body.append(root);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    window.localStorage.removeItem("sin:pref:theme");
    delete document.documentElement.dataset.theme;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetConfigCache();
    root.remove();
  });

  it("sets data-theme from storage even when the config is broken (it runs before the config parse)", () => {
    stubEnv({ ...VALID_ENV, VITE_AUTH0_DOMAIN: "" });
    window.localStorage.setItem("sin:pref:theme", "dark");
    act(() => {
      bootstrap(root);
    });
    expect(root.textContent).toMatch(/not set up right/i); // the static fallback: no app mounted
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("is the first statement of bootstrap()", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "bootstrap.tsx"), "utf8");
    const body = source.slice(source.indexOf("export function bootstrap"));
    const firstStatement = body.split("\n").slice(1).find((line) => line.trim() && !line.trim().startsWith("//"));
    expect(firstStatement?.trim()).toBe("applyStoredTheme();");
  });
});

describe("minor 1137 — the test reset stops bootstrap's theme follower", () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    resetConfigCache();
    root = document.createElement("div");
    document.body.append(root);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    window.localStorage.removeItem("sin:pref:theme");
    delete document.documentElement.dataset.theme;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetConfigCache();
    root.remove();
  });

  it("minor 1137: after the reset, another tab's theme write no longer reaches the page", () => {
    stubEnv({ ...VALID_ENV, VITE_AUTH0_DOMAIN: "" });
    act(() => {
      bootstrap(root);
    });
    // Minor 1244: the follower is running before the reset, so the expectation after it can fail.
    window.localStorage.setItem("sin:pref:theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "sin:pref:theme", storageArea: window.localStorage }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    window.localStorage.removeItem("sin:pref:theme");
    window.dispatchEvent(new StorageEvent("storage", { key: "sin:pref:theme", storageArea: window.localStorage }));
    expect(document.documentElement.dataset.theme).toBeUndefined();

    resetThemeForTests();
    window.localStorage.setItem("sin:pref:theme", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "sin:pref:theme", storageArea: window.localStorage }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("17.14 AC4 — the text size starts right after the theme", () => {
  it("is the statement after applyStoredTheme(); in bootstrap()", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "bootstrap.tsx"), "utf8");
    const body = source.slice(source.indexOf("export function bootstrap"));
    const statements = body
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//"));
    expect(statements.slice(0, 2)).toEqual(["applyStoredTheme();", "startTextSize();"]);
  });
});

describe("minor 1088 — bootstrap follows the theme across tabs", () => {
  it("is the statement after startTextSize(); in bootstrap()", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "bootstrap.tsx"), "utf8");
    const body = source.slice(source.indexOf("export function bootstrap"));
    const statements = body
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//"));
    expect(statements.slice(0, 3)).toEqual(["applyStoredTheme();", "startTextSize();", "followThemeAcrossTabs();"]);
  });
});

describe("refactor 2 PR 3b §4.1 — bootstrap installs the window nets before anything can fail", () => {
  it("is the statement after followThemeAcrossTabs(); in bootstrap(), before the config is read and React mounts", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "bootstrap.tsx"), "utf8");
    const body = source.slice(source.indexOf("export function bootstrap"));
    const statements = body
      .split("\n")
      .slice(1)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//"));
    expect(statements[3]).toBe("installWindowNets(window);");
    expect(body.indexOf("installWindowNets(window);")).toBeLessThan(body.indexOf("getConfig()"));
    expect(body.indexOf("installWindowNets(window);")).toBeLessThan(body.indexOf("createRoot("));
  });
});

describe("Spec 13.1 AC2 — bootstrap installs the Sentry sender only when it is configured", () => {
  const DSN = "https://abc123def456@o4512625145413632.ingest.us.sentry.io/4512625760665600";
  let root: HTMLDivElement;

  beforeEach(() => {
    resetConfigCache();
    root = document.createElement("div");
    document.body.append(root);
  });

  afterEach(() => {
    resetConfigCache();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    root.remove();
    window.history.replaceState({}, "", "/");
  });

  it("no DSN: nothing is installed", () => {
    stubEnv({ ...VALID_ENV, VITE_APP_ENV: "staging" });
    act(() => bootstrap(root));
    expect(observability.installSender).not.toHaveBeenCalled();
    expect(root.querySelector('[data-testid="spinner"]')).not.toBeNull();
  });

  it("a malformed DSN: the app still mounts, with no Misconfigured screen and nothing installed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubEnv({ ...VALID_ENV, VITE_APP_ENV: "staging", VITE_SENTRY_DSN: "http://k:secret@example.com/1" });
    act(() => bootstrap(root));
    expect(root.querySelector('[data-testid="spinner"]')).not.toBeNull();
    expect(root.textContent).not.toMatch(/not set up right/i);
    expect(observability.installSender).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("a good DSN on staging: one sender is installed, after the config parse and before React mounts", () => {
    let rootWhenInstalled: string | undefined;
    observability.installSender.mockImplementation(() => {
      rootWhenInstalled = root.innerHTML;
    });
    stubEnv({ ...VALID_ENV, VITE_APP_ENV: "staging", VITE_SENTRY_DSN: DSN });
    act(() => bootstrap(root));
    expect(observability.installSender).toHaveBeenCalledTimes(1);
    expect(observability.installSender.mock.calls[0]?.[0]).toBeTypeOf("function");
    expect(rootWhenInstalled).toBe("");
    expect(root.querySelector('[data-testid="spinner"]')).not.toBeNull();
  });

  it("an invalid config: nothing is installed, even with a good DSN", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubEnv({ ...VALID_ENV, VITE_APP_ENV: "staging", VITE_SENTRY_DSN: DSN, VITE_AUTH0_DOMAIN: "" });
    act(() => bootstrap(root));
    expect(root.textContent).toMatch(/not set up right|missing configuration/i);
    expect(observability.installSender).not.toHaveBeenCalled();
  });
});
