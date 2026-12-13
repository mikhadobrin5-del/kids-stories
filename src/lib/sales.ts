import "server-only";
import { kvCredentials } from "@/lib/kv";
import { SUPPORT_EMAIL } from "@/lib/offers";

// Whether the site may take money right now. Ordering opens only when every piece a paying family
// relies on is in place; otherwise the site runs in an honest preview-only mode and says so up front.

export type ClosedReason = "paused" | "no_payments" | "no_webhook" | "no_store" | "no_support" | "no_private_storage";

export type Sales = { open: true } | { open: false; reason: ClosedReason };

export function sales(env: NodeJS.ProcessEnv = process.env, support: string | null = SUPPORT_EMAIL): Sales {
  if (env.SALES_PAUSED === "1") return { open: false, reason: "paused" }; // kill switch, e.g. when delivery is behind
  if (!env.STRIPE_SECRET_KEY) return { open: false, reason: "no_payments" };
  if (!env.STRIPE_WEBHOOK_SECRET) return { open: false, reason: "no_webhook" }; // payments could never be confirmed
  if (!kvCredentials(env)) return { open: false, reason: "no_store" }; // orders must outlive a server instance: URL and token
  if (!support) return { open: false, reason: "no_support" };
  // Real money only with private storage for the movies (task 06): without B2, files stay at public provider URLs
  // that can't be revoked and expire long before the 12 months we promise. Sandbox testing doesn't need it.
  if (liveMode(env) && !(env.B2_KEY_ID && env.B2_APPLICATION_KEY && env.B2_BUCKET && env.B2_ENDPOINT)) return { open: false, reason: "no_private_storage" };
  return { open: true };
}

/** Live keys take real money; anything else is Stripe's test mode / Sandbox. */
export const liveMode = (env: NodeJS.ProcessEnv = process.env) => /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY ?? "");

/** Shown wherever a price is, while ordering is closed. */
export const CLOSED_NOTE = "Ordering isn't open yet. The free preview works today, no card needed.";
