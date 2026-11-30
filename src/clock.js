// The one place that decides what time it is. Sessions, lockouts, rate-limit windows
// and "today" all read the value produced here, so the test clock reaches everything.

import { badRequest } from './http.js';

const TEST_CLOCK_HEADER = 'X-Test-Now';

/**
 * "Now" for this request, in epoch milliseconds. In test mode (local development and
 * automated tests only) the X-Test-Now header can set it; otherwise the header is ignored.
 */
export function requestNow(request, env) {
  if (env.TEST_MODE !== '1') return Date.now();
  const override = request.headers.get(TEST_CLOCK_HEADER);
  if (override === null) return Date.now();
  const instant = Date.parse(override);
  if (Number.isNaN(instant)) {
    throw badRequest(`${TEST_CLOCK_HEADER} must be an ISO 8601 instant such as 2026-12-10T18:00:00Z.`);
  }
  return instant;
}
