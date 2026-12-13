import "server-only";
import { createHmac } from "node:crypto";
import { kv } from "@/lib/kv";
import { DRAFT_ID, orderIdForPayment } from "@/lib/orders";
import { stripe } from "@/lib/stripe";

// Task 08: anonymous analytics, and reconciliation of payments and refunds with Stripe.
//
// What is stored: daily counters only (`stats:<mode>:<UTC day>:<metric>`), and per preview funnel a few markers under a
// keyed hash of the draft id. Never a name, email, photo, file reference, IP or order content: nothing that could
// identify a child or a parent. Test and live data never mix: every counter carries its mode — payments by Stripe's
// own `livemode`, generation spend by the deployment (Vercel production = live, Preview and local = test).
//
// Analytics must never break a flow: every function here catches its own errors.

export type Mode = "live" | "test";
export type Stage = "preview" | "checkout" | "paid" | "delivered" | "refunded";

export const STAGES: Stage[] = ["preview", "checkout", "paid", "delivered", "refunded"];
/** Spend kinds: the guard's actions (each paid endpoint) plus the production worker. */
export const SPEND_KINDS = ["avatar", "portraits", "repaint", "scenes", "clip", "film", "voice", "music", "check", "production"] as const;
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

const add = (mode: Mode, day: string, metric: string, by: number) => kv().incrBy(STAT(mode, day, metric), by, TTL);

/** A funnel reaches a stage: counted once per funnel and stage. */
async function reach(stage: Stage, draftId: string, mode: Mode, at: number): Promise<void> {
  if (!DRAFT_ID.test(draftId)) return;
  const first = await kv().set(`funnel:${funnelId(draftId)}:${stage}`, dayOf(at), { onlyIfAbsent: true, ttlSeconds: FUNNEL_TTL });
  if (first) await add(mode, dayOf(at), `funnels:${stage}`, 1);
}

export const trackStage = (stage: Stage, draftId: string, mode: Mode, at = Date.now()) => safe(`stage ${stage}`, () => reach(stage, draftId, mode, at));

/**
 * Generation spend as reserved from the daily budget (negative when a reservation is given back). With the
 * preview's draft id (the browser sends it as X-Draft) it also counts toward that funnel, which reaches "preview".
 */
export function trackSpend(kind: string, cents: number, draftId = "", at = Date.now(), mode = deploymentMode()): Promise<void> {
  return safe(`spend ${kind}`, async () => {
    if (!cents) return;
    await add(mode, dayOf(at), `cost:${kind}`, cents);
    if (!DRAFT_ID.test(draftId)) return;
    await kv().incrBy(`funnel:${funnelId(draftId)}:cents`, cents, FUNNEL_TTL);
    if (cents > 0) await reach("preview", draftId, mode, at);
  });
}

/**
 * A payment Stripe confirmed (webhook), counted once per paying session — a duplicate payment counts too, as it is
 * real money Stripe reports. The first payment of a funnel also records what its previews cost us.
 */
export function trackPayment(p: { session: string; draftId: string; amountCents: number; currency: string; at: number; mode: Mode }): Promise<void> {
  return safe("payment", async () => {
    if (!(await kv().set(`counted:paid:${p.session}`, "1", { onlyIfAbsent: true, ttlSeconds: TTL }))) return;
    const day = dayOf(p.at);
    await add(p.mode, day, `paid:${p.currency}:cents`, p.amountCents);
    await add(p.mode, day, `paid:${p.currency}:count`, 1);
    if (!DRAFT_ID.test(p.draftId)) return;
    const first = await kv().set(`funnel:${funnelId(p.draftId)}:paid`, day, { onlyIfAbsent: true, ttlSeconds: FUNNEL_TTL });
    if (!first) return;
    await add(p.mode, day, "funnels:paid", 1);
    const spent = Number(await kv().get(`funnel:${funnelId(p.draftId)}:cents`)) || 0;
    await add(p.mode, day, "paid_funnel_cost_cents", spent);
  });
}

/** A refund that reached "succeeded", counted once per refund, on the day Stripe created it. */
export function trackRefund(r: { id: string; amountCents: number; currency: string; at: number; mode: Mode; draftId?: string; full?: boolean }): Promise<void> {
  return safe("refund", async () => {
    if (!(await kv().set(`counted:refund:${r.id}`, "1", { onlyIfAbsent: true, ttlSeconds: TTL }))) return;
    const day = dayOf(r.at);
    await add(r.mode, day, `refunded:${r.currency}:cents`, r.amountCents);
    await add(r.mode, day, `refunded:${r.currency}:count`, 1);
    if (r.full && r.draftId) await reach("refunded", r.draftId, r.mode, r.at);
  });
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
  const ours = async (pi: string) => !!pi && !!(await orderIdForPayment(pi));
  for await (const c of stripe().charges.list({ created, limit: 100 })) {
    if (c.paid && c.status === "succeeded" && (await ours(idOf(c.payment_intent)))) bump(c.currency).paidCents += c.amount;
  }
  for await (const r of stripe().refunds.list({ created, limit: 100 })) {
    if (r.status === "succeeded" && (await ours(idOf(r.payment_intent)))) bump(r.currency).refundedCents += r.amount;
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
