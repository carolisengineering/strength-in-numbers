/**
 * The API's problem-type base, for test fakes that answer as the API would. Since refactor 2 PR 3a the one value lives
 * in `api/problem.ts` (`describeError` reads it); this re-export keeps the tests' import path.
 */
export { PROBLEM_BASE } from "../api/problem";
