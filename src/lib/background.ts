import { after } from "next/server";

/** Runs work after the response is sent (Next's after()); outside a request (tests, scripts) it runs in the background. */
export function runAfterResponse(task: () => Promise<unknown>, label = "background task") {
  const safe = () => task().catch((e) => console.error(`${label} failed`, e));
  try {
    after(safe);
  } catch {
    void safe();
  }
}
