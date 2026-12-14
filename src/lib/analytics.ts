import "server-only";
import { createHmac } from "node:crypto";
import type Stripe from "stripe";
import { type Incr, type Step, kv } from "@/lib/kv";
import { DRAFT_ID, getOrder, orderIdForPayment } from "@/lib/orders";
import { stripe } from "@/lib/stripe";

// Task 08: anonymous analytics, and reconciliation of payments and refunds with Stripe.
//
// What is stored: daily counters only (`stats:<mode>:<UTC day>:<metric>`), and per preview funnel a few markers under a
// keyed hash of the draft id. Never a name, email, photo, file reference, IP or order content: nothing that could
// identify a child or a parent. Test and live data never mix: every counter carries its mode — payments by Stripe's
// own `livemode`, generation spend by the deployment (Vercel production = live, Preview and local = test).
//
// Every count is one atomic step with its "counted once" marker (kv().apply), so it is never half-written.
// Analytics must never break a flow: the funnel and spend functions catch their own errors. Payments and refunds
// are the exception: they throw, so the Stripe webhook fails and Stripe sends the event again; counting again is
// a no-op, so the money is counted exactly once even after a failure.

export type Mode = "live" | "test";
export type Stage = "preview" | "checkout" | "paid" | "delivered" | "refunded";

export const STAGES: Stage[] = ["preview", "checkout", "paid", "delivered", "refunded"];
/** Spend kinds: the guard's actions (each paid endpoint) plus the production worker. */
export const SPEND_KINDS = ["avatar", "portraits", "repaint", "scenes", "clip", "film", "voice", "music", "check", "sample", "production"] as const;
/** Currencies we sell in (orders are USD today); reconciliation also reports any other currency Stripe returns. */
export const CURRENCIES = ["usd"];

const TTL = 400 * 24 * 3600; // a year of daily counters, plus a margin
const FUNNEL_TTL = 120 * 24 * 3600;

export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const deploymentMode = (): Mode => (process.env.VERCEL_ENV === "production" ? "live" : "test");
const STAT = (mode: Mode, day: string, metric: string) => `stats:${mode}:${day}:${metric}`;

/** A keyed hash of the draft id: links a funnel's stages and spend without being the draft id itself. */
export function funnelId(draftId: string): string {
  return createHmac("sha256", process.env.ANALYTICS_SALT || "tmm-funnel").update(draftId.toLowerCase()).digest("base64url").slice(0, 16);
}

async function safe(label: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    console.error(`analytics: ${label}`, e);
  }
}

const stat = (mode: Mode, day: string, metric: string, by: number): Incr => ({ key: STAT(mode, day, metric), by, ttlSeconds: TTL });

/** A funnel reaches a stage: counted once per funnel and stage (with any extra counters of that moment). */
function reach(stage: Stage, draftId: string, mode: Mode, at: number, extra: Incr[] = []): Step[] {
  if (!DRAFT_ID.test(draftId)) return [];
  return [{ once: { key: `funnel:${funnelId(draftId)}:${stage}`, value: dayOf(at), ttlSeconds: FUNNEL_TTL }, incr: [stat(mode, dayOf(at), `funnels:${stage}`, 1), ...extra] }];
}

export const trackStage = (stage: Stage, draftId: string, mode: Mode, at = Date.now()) =>
  safe(`stage ${stage}`, async () => {
    const steps = reach(stage, draftId, mode, at);
    if (steps.length) await kv().apply(steps);
  });

/**
 * Generation spend as reserved from the daily budget (negative when a reservation is given back). With the
 * preview's draft id (the browser sends it as X-Draft) it also counts toward that funnel, which reaches "preview".
 */
export function trackSpend(kind: string, cents: number, draftId = "", at = Date.now(), mode = deploymentMode()): Promise<void> {
  return safe(`spend ${kind}`, async () => {
    if (!cents) return;
    const linked = DRAFT_ID.test(draftId);
    await kv().apply([
      { incr: [stat(mode, dayOf(at), `cost:${kind}`, cents), ...(linked ? [{ key: `funnel:${funnelId(draftId)}:cents`, by: cents, ttlSeconds: FUNNEL_TTL }] : [])] },
      ...(cents > 0 ? reach("preview", draftId, mode, at) : []),
    ]);
  });
}

/**
 * A payment Stripe confirmed (webhook), counted once per paying session — a duplicate payment counts too, as it is
 * real money Stripe reports. The first payment of a funnel also records what its previews cost us. Throws on a
 * store failure, so the webhook fails and Stripe retries (Codex review, stage 4).
 */
export async function trackPayment(p: { session: string; draftId: string; amountCents: number; currency: string; at: number; mode: Mode }): Promise<void> {
  const day = dayOf(p.at);
  const spent = DRAFT_ID.test(p.draftId) ? Number(await kv().get(`funnel:${funnelId(p.draftId)}:cents`)) || 0 : 0;
  await kv().apply([
    { once: { key: `counted:paid:${p.session}`, value: "1", ttlSeconds: TTL }, incr: [stat(p.mode, day, `paid:${p.currency}:cents`, p.amountCents), stat(p.mode, day, `paid:${p.currency}:count`, 1)] },
    ...reach("paid", p.draftId, p.mode, p.at, [stat(p.mode, day, "paid_funnel_cost_cents", spent)]),
  ]);
}

/**
 * When Stripe created a payment's successful charge, in ms: a payment is counted on that day, the day reconciliation
 * lists it under (a bank payment succeeds days after its charge was created) (Codex review, stage 4). Without a
 * charge (or a PaymentIntent) it is `fallbackMs`. Throws if Stripe can't be reached, so the webhook fails and
 * Stripe retries.
 */
export async function chargedAt(paymentIntent: string, fallbackMs: number): Promise<number> {
  if (!paymentIntent) return fallbackMs;
  const pi = await stripe().paymentIntents.retrieve(paymentIntent, { expand: ["latest_charge"] });
  const charge = pi.latest_charge;
  return charge && typeof charge !== "string" && charge.created ? charge.created * 1000 : fallbackMs;
}

// A refund's marker: "1" once its success is counted, "failed" when it failed before that (then it never is).
const REFUND_MARK = (id: string) => `counted:refund:${id}`;

/**
 * A refund that reached "succeeded", counted once per refund, on the day Stripe created it — unless it has already
 * failed (its failure can be handled first when both events arrive together). Throws like trackPayment.
 */
export async function trackRefund(r: { id: string; amountCents: number; currency: string; at: number; mode: Mode; draftId?: string; full?: boolean }): Promise<void> {
  const day = dayOf(r.at);
  const counted = { key: REFUND_MARK(r.id), value: "1" };
  await kv().apply([
    { once: { ...counted, ttlSeconds: TTL }, incr: [stat(r.mode, day, `refunded:${r.currency}:cents`, r.amountCents), stat(r.mode, day, `refunded:${r.currency}:count`, 1)] },
    // The funnel reaches "refunded" only with a refund that counts.
    ...(r.full && r.draftId ? reach("refunded", r.draftId, r.mode, r.at).map((st) => ({ ...st, when: counted })) : []),
  ]);
}

/**
 * A refund that failed. If its success was counted, it is taken back out of its day's totals, once, as Stripe no
 * longer reports it as refunded. If not (yet), the failure is recorded first, in the same atomic step, so a success
 * handled after it is never counted (Codex review, stage 4). Throws like trackPayment.
 */
export async function trackRefundFailed(r: { id: string; amountCents: number; currency: string; at: number; mode: Mode }): Promise<void> {
  const day = dayOf(r.at);
  await kv().apply([
    {
      when: { key: REFUND_MARK(r.id), value: "1" },
      once: { key: `counted:refund-failed:${r.id}`, value: "1", ttlSeconds: TTL },
      incr: [stat(r.mode, day, `refunded:${r.currency}:cents`, -r.amountCents), stat(r.mode, day, `refunded:${r.currency}:count`, -1)],
    },
    { once: { key: REFUND_MARK(r.id), value: "failed", ttlSeconds: TTL }, incr: [] },
  ]);
}

export type DayReport = {
  day: string;
  mode: Mode;
  funnels: Record<Stage, number>;
  costCents: Record<string, number>;
  totalCostCents: number;
  /** What the previews of the funnels that paid this day cost (spend linked to confirmed payments). */
  paidFunnelCostCents: number;
  money: Record<string, { paidCents: number; payments: number; refundedCents: number; refunds: number }>;
};

/** One day's counters. */
export async function dayReport(day: string, mode: Mode): Promise<DayReport> {
  const read = async (metric: string) => Number(await kv().get(STAT(mode, day, metric))) || 0;
  const funnels = Object.fromEntries(await Promise.all(STAGES.map(async (s) => [s, await read(`funnels:${s}`)] as const))) as Record<Stage, number>;
  const costCents = Object.fromEntries(await Promise.all(SPEND_KINDS.map(async (k) => [k, await read(`cost:${k}`)] as const)));
  const money = Object.fromEntries(
    await Promise.all(
      CURRENCIES.map(async (c) => [
        c,
        { paidCents: await read(`paid:${c}:cents`), payments: await read(`paid:${c}:count`), refundedCents: await read(`refunded:${c}:cents`), refunds: await read(`refunded:${c}:count`) },
      ] as const),
    ),
  );
  return {
    day,
    mode,
    funnels,
    costCents,
    totalCostCents: Object.values(costCents).reduce((a, b) => a + b, 0),
    paidFunnelCostCents: await read("paid_funnel_cost_cents"),
    money,
  };
}

export type Reconciliation = {
  day: string;
  mode: Mode;
  rows: { currency: string; ours: { paidCents: number; refundedCents: number }; stripe: { paidCents: number; refundedCents: number }; match: boolean }[];
  match: boolean;
};

const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : (x?.id ?? ""));

/**
 * Is this payment one of our orders'? Our index knows every payment whose checkout event we handled. One whose
 * event never reached us isn't in it, but its PaymentIntent still carries our order id (set at checkout): it counts
 * on Stripe's side, so the missing event shows up as a mismatch (Codex review, stage 4).
 */
async function ours(pi: string | Stripe.PaymentIntent | null | undefined): Promise<boolean> {
  const id = idOf(pi);
  if (!id) return false;
  if (await orderIdForPayment(id)) return true;
  const meta = typeof pi === "object" && pi ? pi.metadata : (await stripe().paymentIntents.retrieve(id)).metadata;
  return !!meta?.order_id && !!(await getOrder(meta.order_id));
}

/**
 * Compares one UTC day of our payment and refund counters with Stripe's own records, per currency: succeeded
 * charges and succeeded refunds created that day, limited to payments of our orders (another product on the same
 * Stripe account doesn't count). Runs against the mode of the configured key (Sandbox key → test data).
 */
export async function reconcile(day: string): Promise<Reconciliation> {
  const mode: Mode = /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? "") ? "live" : "test";
  const gte = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
  const created = { gte, lt: gte + 24 * 3600 };
  const theirs = new Map<string, { paidCents: number; refundedCents: number }>();
  const bump = (c: string) => theirs.get(c) ?? (theirs.set(c, { paidCents: 0, refundedCents: 0 }), theirs.get(c)!);
  const expand = ["data.payment_intent"]; // its metadata, without a call per payment
  for await (const c of stripe().charges.list({ created, limit: 100, expand })) {
    if (c.paid && c.status === "succeeded" && (await ours(c.payment_intent))) bump(c.currency).paidCents += c.amount;
  }
  for await (const r of stripe().refunds.list({ created, limit: 100, expand })) {
    if (r.status === "succeeded" && (await ours(r.payment_intent))) bump(r.currency).refundedCents += r.amount;
  }
  const report = await dayReport(day, mode);
  const currencies = [...new Set([...CURRENCIES, ...theirs.keys()])];
  const rows = await Promise.all(
    currencies.map(async (currency) => {
      const o = report.money[currency] ?? {
        paidCents: Number(await kv().get(STAT(mode, day, `paid:${currency}:cents`))) || 0,
        refundedCents: Number(await kv().get(STAT(mode, day, `refunded:${currency}:cents`))) || 0,
      };
      const s = theirs.get(currency) ?? { paidCents: 0, refundedCents: 0 };
      const mine = { paidCents: o.paidCents, refundedCents: o.refundedCents };
      return { currency, ours: mine, stripe: s, match: mine.paidCents === s.paidCents && mine.refundedCents === s.refundedCents };
    }),
  );
  return { day, mode, rows, match: rows.every((r) => r.match) };
}
