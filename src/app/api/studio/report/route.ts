import { type Mode, dayOf, dayReport, reconcile, testReport } from "@/lib/analytics";
import { isStudioAdmin } from "@/lib/studio";

export const maxDuration = 60;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// The team's daily numbers (task 08): anonymous funnel, generation spend, payments and refunds per currency, and
// `?reconcile=1` compares that day's payments and refunds with Stripe. Studio key required.
// `experiment`: the frames test so far (task 11), per group, lifetime.
export async function GET(request: Request) {
  if (!isStudioAdmin(request)) return Response.json({ error: "Studio key required." }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const day = params.get("day") ?? dayOf(Date.now());
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return Response.json({ error: "Day as YYYY-MM-DD." }, { status: 400 });
  const mode: Mode = params.get("mode") === "live" ? "live" : "test";
  const [report, experiment] = await Promise.all([dayReport(day, mode), testReport(mode)]);
  if (params.get("reconcile") !== "1") return Response.json({ report, experiment });
  if (!process.env.STRIPE_SECRET_KEY) return Response.json({ report, experiment, error: "Stripe is not configured." }, { status: 409 });
  try {
    return Response.json({ report, experiment, reconciliation: await reconcile(day) });
  } catch (e) {
    console.error("reconcile failed", e);
    return Response.json({ report, experiment, error: "Stripe couldn't be reached. Try again." }, { status: 502 });
  }
}
