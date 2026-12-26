import { useAuth0 } from "@auth0/auth0-react";
import { useEffect } from "react";
import { useNavigate } from "react-router";
import { z } from "zod";

import { receiveSignOut, SESSION_CHANNEL } from "../auth/logout";
import { useTabs } from "../storage/TabsContext";

const SignedOutSchema = z.object({ type: z.literal("signed-out") }).strict();

/**
 * Spec 06.6 AC24: a sign-out in another tab signs this one out. Mounted in `ProtectedLayout`; leaving the protected
 * routes unmounts the providers, which stops this tab's outbox and lets go of both locks.
 */
export function CrossTabSignOut(): null {
  const tabs = useTabs();
  const { logout } = useAuth0();
  const navigate = useNavigate();
  useEffect(() => {
    const channel = tabs?.channel(SESSION_CHANNEL);
    if (!channel) return;
    return channel.subscribe((message) => {
      if (!SignedOutSchema.safeParse(message).success) return;
      receiveSignOut(logout);
      void navigate("/", { replace: true });
    });
  }, [tabs, logout, navigate]);
  return null;
}
