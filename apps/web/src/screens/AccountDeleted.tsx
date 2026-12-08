import { useAuth0 } from "@auth0/auth0-react";
import { useEffect } from "react";

import { logoutAndClear } from "../auth/logout";
import { CONTACT_OWNER } from "../features/account/messages";
import { FrontDoor, frontDoorStyles } from "./FrontDoor";

/**
 * Terminal screen for a `403 account-deleted` from `GET /v1/me` (Spec 04.0 §5,
 * AC10). Logs the user out on mount — the account is soft-deleted (Spec 11), so
 * every call would 403. On the front door since minor 816, built like `AuthError`, with no control: it has
 * already signed out.
 */
export function AccountDeleted() {
  const { logout } = useAuth0();

  useEffect(() => {
    logoutAndClear(logout);
  }, [logout]);

  return (
    <FrontDoor testId="account-deleted" decorativeName>
      <div className={`${frontDoorStyles.line} ${frontDoorStyles.errorLine}`}>
        <h1 className={frontDoorStyles.errorHeading}>This account has been closed</h1>
        <p>If you think this is a mistake, {CONTACT_OWNER}.</p>
      </div>
    </FrontDoor>
  );
}
