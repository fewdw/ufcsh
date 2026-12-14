import type { TestContext } from "node:test";
import { httpTiming } from "./http.ts";

// Pair the two mocks so a real request never inherits a fixture's timing.
// The queue, retries, cooldowns and the application's clock still run normally.
export function mockFetch<T extends (...args: never[]) => Promise<Response>>(t: TestContext, respond: T) {
  const request = t.mock.method(globalThis, "fetch", respond);
  t.mock.method(httpTiming, "sleep", async () => {});
  return request;
}
