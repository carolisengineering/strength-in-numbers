import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { installSender } from "./observability/reportError";
import { createSentrySender } from "./observability/sentryClient";
import { installWindowNets } from "./observability/windowNets";
import { startTextSize } from "./ui/textSize";
import { applyStoredTheme, followThemeAcrossTabs } from "./ui/theme";

// Global stylesheets (Spec 04.1 §6.2): tokens first so `reset.css` can read
// them. Imported here rather than in `AppRoot` so the config-error fallback
// page below is styled too. Vite emits them as one hashed external `.css`
// (CSP `style-src 'self'`, Spec 04.0 §6.6).
import "./ui/tokens.css";
import "./ui/fonts.css";
import "./ui/reset.css";

import { AppRoot } from "./app/AppRoot";
import { getConfig, type Config } from "./config";
import { Misconfigured } from "./screens/Misconfigured";

/**
 * The single boot seam (Spec 04.0 §6, AC2). `main.tsx` only locates `#root` and
 * calls this.
 *
 * Config is parsed before React mounts. On any config error we log the actionable
 * message and render a static, network-free "misconfigured" page; `#root` is
 * never left blank. The parsed config is consumed by the Auth0 provider in a
 * later step.
 */
export function bootstrap(rootElement: HTMLElement): void {
  // First, before the config parse and React: the stored Light / Dark choice, so nothing paints in the
  // wrong theme (Spec 17.0 §6.1, AC23). The CSP forbids the usual inline <head> script.
  applyStoredTheme();
  // Then the iPhone's Text Size (Spec 17.14 AC4), still before the config parse and React, so the first paint has it.
  startTextSize();
  // Then follow another tab's theme for the page's life (minor 1088).
  followThemeAcrossTabs();
  // Then the nets for errors React can't catch (refactor 2 PR 3b §4.1), before the config parse, so a boot failure is
  // reported too. The three steps above are first because nothing may paint before the theme (Spec 17.0 AC23).
  installWindowNets(window);
  let config: Config;
  try {
    config = getConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `strength-in-numbers web app is misconfigured; not starting.\n${message}`,
    );
    createRoot(rootElement).render(<Misconfigured />);
    return;
  }

  // Spec 13.1 Phase B: reports reach Sentry once a DSN is set. Outside the `try`, so nothing about Sentry can lead to
  // the Misconfigured screen; the sender is `null` (and nothing is installed) when tracking is off.
  const sender = createSentrySender(config);
  if (sender !== null) installSender(sender);

  createRoot(rootElement).render(
    <StrictMode>
      <AppRoot />
    </StrictMode>,
  );
}
