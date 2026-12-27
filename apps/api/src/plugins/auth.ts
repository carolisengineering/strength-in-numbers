import fp from "fastify-plugin";
import {
  parseAuthorizationHeader,
  type AuthContext,
  type TokenVerifier,
} from "../auth/verify.js";
import { resolveUser } from "../auth/provisioning.js";
import type { UserRecord, UserRepository } from "../repositories/user.js";

/**
 * Auth boundary for `/v1/*` (Spec 01 §6.1, §6.2).
 *
 * onRequest: parse bearer → verify token → attach `request.auth`. Unless the
 * route opts out (`config.skipProvisioning`, used only by `/v1/_authcheck`),
 * also resolve/provision the `user` row and attach `request.user`. Any failure
 * is thrown to the `/v1` scope's error handler, which logs it and renders the
 * problem+json before the route handler runs (refactor 2 PR 1 §3.1).
 */

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
    user?: UserRecord;
    isNewUser?: boolean;
  }
  interface FastifyContextConfig {
    skipProvisioning?: boolean;
  }
}

export interface AuthPluginDeps {
  tokenVerifier: TokenVerifier;
  userRepository: UserRepository;
}

export const authPlugin = fp<AuthPluginDeps>(
  async (app, opts) => {
    const { tokenVerifier, userRepository } = opts;

    app.addHook("onRequest", async (request) => {
      const token = parseAuthorizationHeader(request.headers.authorization);
      request.auth = await tokenVerifier.verify(token);

      if (request.routeOptions.config?.skipProvisioning === true) {
        return;
      }

      const { user, isNewUser } = await resolveUser(
        userRepository,
        request.auth,
      );
      request.user = user;
      request.isNewUser = isNewUser;
      (
        request.log as {
          setBindings?: (b: Record<string, unknown>) => void;
        }
      ).setBindings?.({ user_id: user.id });
      // Refactor 2 PR 1 §3.6: the bound `user_id` is the line's only field; never the email.
      // Logged at the app's level, not the route's: a quiet route (`POST /v1/telemetry`, `logLevel: "warn"`) must not
      // hide an account's creation. The child keeps the request logger's bindings (`reqId`, `user_id`).
      if (isNewUser) request.log.child({}, { level: request.server.log.level }).info("user_provisioned");
    });
  },
  { name: "auth" },
);
