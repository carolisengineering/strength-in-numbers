/**
 * The API's problem-type base (`apps/api/src/errors/problem.ts`'s `PROBLEM_BASE_URL`), for test fakes that answer as
 * the API would. A leaf module, so a unit test can import it without a fake's msw handlers.
 */
export const PROBLEM_BASE = "https://strengthinnumbers.app/problems/";
