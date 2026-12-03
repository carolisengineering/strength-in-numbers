import { vi } from "vitest";

/**
 * The signed-in Auth0 state every test file sees. `test/setup.ts` mocks `@auth0/auth0-react` so `useAuth0()` returns
 * `auth.state`, and puts a fresh signed-in state back after each test. A test changes it by assigning to `auth.state`'s
 * fields (`auth.state.isAuthenticated = false`). A file that needs a different `useAuth0` mocks `@auth0/auth0-react`
 * itself; its own mock wins.
 */
export function signedInState() {
  return {
    isLoading: false,
    isAuthenticated: true,
    error: undefined as Error | undefined,
    loginWithRedirect: vi.fn(),
    logout: vi.fn(),
    getAccessTokenSilently: vi.fn(),
  };
}

export type AuthState = ReturnType<typeof signedInState>;

export const auth: { state: AuthState } = { state: signedInState() };

/** Back to a fresh signed-in state, with new functions. */
export function resetAuth(): void {
  auth.state = signedInState();
}
