import { useState } from "react";

import { CheckboxSetting } from "../../ui/CheckboxSetting";
import { readKeepAwake, setKeepAwake, wakeLockSupported } from "../../ui/keepAwake";

/**
 * "Keep screen on during workouts" (#108). Like Theme, a per-device setting: it applies at the next workout
 * screen, is stored on this device only, and has no Save button. Where the browser cannot keep the screen on,
 * the box is disabled and says so rather than appearing to work.
 */
export function KeepAwakeSetting() {
  const supported = wakeLockSupported();
  const [on, setOn] = useState(() => readKeepAwake());

  function toggle() {
    setOn(!on);
    setKeepAwake(!on);
  }

  return (
    <CheckboxSetting
      label="Keep screen on during workouts"
      hint={supported ? "Applies on this device." : "Not available in this browser."}
      checked={supported && on}
      disabled={!supported}
      onChange={toggle}
    />
  );
}
