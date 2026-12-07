import { useId, useSyncExternalStore } from "react";

import { Segmented } from "../../ui/Segmented";
import { readThemePreference, setThemePreference, subscribeThemePreference, type ThemePreference } from "../../ui/theme";

const OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/** The device's theme, held choice included; a fresh read on every write, this tab's or another's (minor 1088). */
const readDeviceTheme = (): ThemePreference => readThemePreference();

/**
 * Light / Dark / System (Spec 17.0 §5.4, AC21–AC22). A per-device display setting: it applies instantly and
 * is stored on this device only, so it has no Save button and never touches `/v1/me`. Drawn by the shared
 * `Segmented` (Spec 17.7 AC8), which this strip was the model for. It follows another tab's choice while open, as the
 * page does (minor 1088).
 */
export function ThemeSetting() {
  const value = useSyncExternalStore(subscribeThemePreference, readDeviceTheme);
  const name = useId();

  return <Segmented name={name} legend="Theme" options={OPTIONS} value={value} onChange={(next) => setThemePreference(next)} hint="Applies on this device." />;
}
