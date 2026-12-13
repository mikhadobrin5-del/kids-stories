import "server-only";
import { SUPPORT_EMAIL } from "@/lib/offers";

// Whether the site may take money right now. Ordering opens only when every piece a paying family
// relies on is in place; otherwise the site runs in an honest preview-only mode and says so up front.

export type ClosedReason = "paused" | "no_payments" | "no_support";

export type Sales = { open: true } | { open: false; reason: ClosedReason };

export function sales(env: NodeJS.ProcessEnv = process.env, support: string | null = SUPPORT_EMAIL): Sales {
  if (env.SALES_PAUSED === "1") return { open: false, reason: "paused" }; // kill switch, e.g. when delivery is behind
  if (!env.STRIPE_SECRET_KEY) return { open: false, reason: "no_payments" };
  if (!support) return { open: false, reason: "no_support" };
  return { open: true };
}

/** Shown wherever a price is, while ordering is closed. */
export const CLOSED_NOTE = "Ordering isn't open yet. The free preview works today, no card needed.";
