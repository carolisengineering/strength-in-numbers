// Types for firebase-parity.mjs (imported by the API's unit tests).
export const HEVY_ORIGIN: string;
export const SENTRY_ORIGIN: RegExp;
export function sentryOriginProblems(connectTokens: readonly string[], dsn: string | undefined): string[];
export function stagingWebEnv(renderYaml: string, key: string): string | undefined;
export function checkFirebaseParity(input: {
  renderYaml: string;
  firebaseJson: string;
  prodApiOrigin: string;
  stagingApiOrigin: string;
  siteId: string;
}): string[];
