import "server-only";
import { FIX_REASONS, type FixReason } from "@/lib/fix-reasons";
import { createHmac } from "node:crypto";
import type Stripe from "stripe";
import { type Incr, type Step, kv } from "@/lib/kv";
import {
  ANON_ID,
  FRAMES_TEST,
  PACK_TEST,
  PRICE_GROUPS,
  type PriceGroup,
  VARIANTS,
  type Variant,
  framesTestOn,
  isPriceGroup,
  isVariant,
  priceGroupFor,
  variantFor,
} from "@/lib/experiment";
import { PACK_PRICE_TEST } from "@/lib/offers";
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
export const SPEND_KINDS = ["avatar", "portraits", "repaint", "scenes", "clip", "film", "voice", "voicecheck", "trailer", "music", "check", "sample", "production"] as const;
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
    // A funnel in the frames test (task 11) also counts its first checkout toward its group.
    const group = stage === "checkout" ? await groupOf(draftId) : null;
    const steps = reach(stage, draftId, mode, at, group ? [exp(mode, group, "checkouts", 1)] : []);
    if (steps.length) await kv().apply(steps);
  });

/**
 * Generation spend as reserved from the daily budget (negative when a reservation is given back). With the
 * preview's draft id (the browser sends it as X-Draft) it also counts toward that funnel, which reaches "preview".
 * `variant`: the preview's group in the frames test (X-Variant, task 11); the funnel's first spend puts it in that
 * group for good. A funnel in the test counts every later spend toward its group, whatever a request says.
 * `orderOf`: production spend of the order made from this draft, counted toward the test group only.
 */
export function trackSpend(
  kind: string,
  cents: number,
  opts: { draftId?: string; at?: number; mode?: Mode; pot?: "free" | "studio"; variant?: string; orderOf?: string } = {},
): Promise<void> {
  return safe(`spend ${kind}`, async () => {
    if (!cents) return;
    const { draftId = "", at = Date.now(), mode = deploymentMode(), pot } = opts;
    const linked = DRAFT_ID.test(draftId);
    await kv().apply([
      // Put the funnel in its group before its spend is counted, so the first spend counts too.
      ...(linked && cents > 0 && isVariant(opts.variant) && framesTestOn() ? [joinTest(draftId, opts.variant, mode)] : []),
      {
        incr: [
          stat(mode, dayOf(at), `cost:${kind}`, cents),
          // The free previews' own spend, for the cost of one accepted photo (task 10).
          ...(pot ? [stat(mode, dayOf(at), `cost_pot:${pot}`, cents)] : []),
          ...(linked ? [{ key: `funnel:${funnelId(draftId)}:cents`, by: cents, ttlSeconds: FUNNEL_TTL }] : []),
        ],
      },
      ...(cents > 0 ? reach("preview", draftId, mode, at) : []),
      ...(linked ? inGroup(draftId, (v) => [exp(mode, v, "preview_cents", cents)]) : []),
      ...(DRAFT_ID.test(opts.orderOf ?? "") ? inGroup(opts.orderOf!, (v) => [exp(mode, v, "production_cents", cents)]) : []),
    ]);
  });
}

// ——— The frames test (task 11) ———
// Lifetime counters per group (`exp:<mode>:frames-v1:<group>:<metric>`), never per person. A preview funnel's group
// is written once, under the funnel's keyed hash, by its first paid preview request; payments, refunds and
// production spend of the order made from it count toward that group. Visitors are anonymous browser sessions that
// opened a story's form while the test was on, each counted once (under a keyed hash of its random id).

const EXP_TTL = 400 * 24 * 3600;
const GROUP = (draftId: string) => `funnel:${funnelId(draftId)}:variant`;
const exp = (mode: Mode, v: Variant, metric: string, by: number): Incr => ({ key: `exp:${mode}:${FRAMES_TEST}:${v}:${metric}`, by, ttlSeconds: EXP_TTL });

// The pack's price test (task 14): the same kind of counters, per price group (`exp:<mode>:pack-price-v1:p6900:…`).
// A preview funnel joins its group at its first checkout click (the price it was shown); every payment and refund
// of the orders made from it counts there, singles included: the test compares money per visitor, not the pack alone.
const PRICE_GROUP = (draftId: string) => `funnel:${funnelId(draftId)}:price`;
const pexp = (mode: Mode, g: PriceGroup, metric: string, by: number): Incr => ({ key: `exp:${mode}:${PACK_TEST}:${g}:${metric}`, by, ttlSeconds: EXP_TTL });

/** The price group a preview funnel is in, if any. */
async function priceGroupOf(draftId: string): Promise<PriceGroup | null> {
  if (!DRAFT_ID.test(draftId)) return null;
  const g = await kv().get(PRICE_GROUP(draftId));
  return isPriceGroup(g) ? g : null;
}

/** A checkout click of a funnel in the price test: joins its group once (counted as one checkout). */
export function trackPriceCheckout(draftId: string, g: PriceGroup, mode: Mode): Promise<void> {
  return safe("price checkout", async () => {
    if (!DRAFT_ID.test(draftId)) return;
    await kv().apply([{ once: { key: PRICE_GROUP(draftId), value: g, ttlSeconds: FUNNEL_TTL }, incr: [pexp(mode, g, "checkouts", 1)] }]);
  });
}

function joinTest(draftId: string, v: Variant, mode: Mode): Step {
  return { once: { key: GROUP(draftId), value: v, ttlSeconds: FUNNEL_TTL }, incr: [exp(mode, v, "previews", 1)] };
}

/** Steps that count toward the funnel's group, whichever it is (none when the funnel isn't in the test). */
function inGroup(draftId: string, incr: (v: Variant) => Incr[]): Step[] {
  return VARIANTS.map((v) => ({ when: { key: GROUP(draftId), value: v }, incr: incr(v) }));
}

/** The group a preview funnel is in, if any. */
export async function groupOf(draftId: string): Promise<Variant | null> {
  if (!DRAFT_ID.test(draftId)) return null;
  const v = await kv().get(GROUP(draftId));
  return isVariant(v) ? v : null;
}

/** A browser session opened a story's form while the test runs: counted once, in its own group. */
export function trackVisit(anonId: string, mode = deploymentMode()): Promise<void> {
  return safe("visit", async () => {
    if (!ANON_ID.test(anonId)) return;
    if (PACK_PRICE_TEST) {
      const g = priceGroupFor(anonId);
      const seenP = createHmac("sha256", process.env.ANALYTICS_SALT || "tmm-funnel").update(`${PACK_TEST}:${anonId.toLowerCase()}`).digest("base64url").slice(0, 16);
      await kv().apply([{ once: { key: `exp:seen:${mode}:${PACK_TEST}:${seenP}`, value: "1", ttlSeconds: EXP_TTL }, incr: [pexp(mode, g, "visitors", 1)] }]);
    }
    if (!framesTestOn()) return;
    const v = variantFor(anonId);
    const seen = createHmac("sha256", process.env.ANALYTICS_SALT || "tmm-funnel").update(`${FRAMES_TEST}:${anonId.toLowerCase()}`).digest("base64url").slice(0, 16);
    await kv().apply([{ once: { key: `exp:seen:${mode}:${FRAMES_TEST}:${seen}`, value: "1", ttlSeconds: EXP_TTL }, incr: [exp(mode, v, "visitors", 1)] }]);
  });
}

/**
 * Estimated card fees for the contribution: the audit's conservative 5.7% + $0.30 per payment (Stripe's published
 * 2.9% + 30¢, plus international cards and currency conversion). Replace with the payout statement's real fees.
 */
export const FEE_PERCENT = 5.7;
export const FEE_FIXED_CENTS = 30;

export type GroupNumbers = {
  visitors: number;
  previews: number;
  checkouts: number;
  orders: number;
  payments: number;
  paidCents: number;
  refunds: number;
  refundedCents: number;
  previewCents: number;
  productionCents: number;
  feeCents: number;
  /** Paid − refunded − fees − preview spend − production spend. */
  contributionCents: number;
  /** Contribution per 100 visitors (null without visitors). */
  per100Cents: number | null;
};

export type TestReport = { test: string; on: boolean; mode: Mode; groups: Record<Variant, GroupNumbers> };

/** The pack's price test so far (task 14): money per visitor of each price group, after refunds and card fees. */
export type PriceReport = {
  test: string;
  on: boolean;
  mode: Mode;
  groups: Record<PriceGroup, { visitors: number; checkouts: number; payments: number; paidCents: number; refunds: number; refundedCents: number; feeCents: number; netCents: number; per100Cents: number | null }>;
};

export async function priceReport(mode: Mode): Promise<PriceReport> {
  const read = async (g: PriceGroup, m: string) => Number(await kv().get(`exp:${mode}:${PACK_TEST}:${g}:${m}`)) || 0;
  const one = async (g: PriceGroup) => {
    const [visitors, checkouts, payments, paidCents, refunds, refundedCents] = await Promise.all(
      ["visitors", "checkouts", "payments", "paid_cents", "refunds", "refunded_cents"].map((m) => read(g, m)),
    );
    const feeCents = Math.round((paidCents * FEE_PERCENT) / 100) + payments * FEE_FIXED_CENTS;
    const netCents = paidCents - refundedCents - feeCents;
    return { visitors, checkouts, payments, paidCents, refunds, refundedCents, feeCents, netCents, per100Cents: visitors ? Math.round((netCents * 100) / visitors) : null };
  };
  const groups = Object.fromEntries(await Promise.all(PRICE_GROUPS.map(async (g) => [g, await one(g)] as const))) as PriceReport["groups"];
  return { test: PACK_TEST, on: PACK_PRICE_TEST, mode, groups };
}

const GROUP_METRICS = ["visitors", "previews", "checkouts", "orders", "payments", "paid_cents", "refunds", "refunded_cents", "preview_cents", "production_cents"] as const;

/** The test so far, per group (lifetime, one mode). */
export async function testReport(mode: Mode): Promise<TestReport> {
  const one = async (v: Variant): Promise<GroupNumbers> => {
    const n = Object.fromEntries(
      await Promise.all(GROUP_METRICS.map(async (m) => [m, Number(await kv().get(`exp:${mode}:${FRAMES_TEST}:${v}:${m}`)) || 0] as const)),
    ) as Record<(typeof GROUP_METRICS)[number], number>;
    const feeCents = Math.round((n.paid_cents * FEE_PERCENT) / 100) + n.payments * FEE_FIXED_CENTS;
    const contributionCents = n.paid_cents - n.refunded_cents - feeCents - n.preview_cents - n.production_cents;
    return {
      visitors: n.visitors,
      previews: n.previews,
      checkouts: n.checkouts,
      orders: n.orders,
      payments: n.payments,
      paidCents: n.paid_cents,
      refunds: n.refunds,
      refundedCents: n.refunded_cents,
      previewCents: n.preview_cents,
      productionCents: n.production_cents,
      feeCents,
      contributionCents,
      per100Cents: n.visitors ? Math.round((contributionCents * 100) / n.visitors) : null,
    };
  };
  const [f3, f7] = await Promise.all(VARIANTS.map(one));
  return { test: FRAMES_TEST, on: framesTestOn(), mode, groups: { f3, f7 } };
}

// ——— Photo uploads by device (task 10) ———
// Each event is counted once per preview funnel and device: how many families who start adding a photo get one
// accepted, on which kind of phone or computer, and why the others don't. A device is a coarse class from the
// browser's user agent (no version, no model): never anything that identifies a person.

export const DEVICES = ["ios", "android", "mac-safari", "mac-other", "windows", "other"] as const;
export type Device = (typeof DEVICES)[number];

export function deviceOf(userAgent: string | null): Device {
  const ua = userAgent ?? "";
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Macintosh|Mac OS X/.test(ua)) return /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR/.test(ua) ? "mac-safari" : "mac-other";
  if (/Windows/.test(ua)) return "windows";
  return "other";
}

/**
 * started: the family chose their first photo. rejected: a photo couldn't be used on the device (its reason: heic,
 * unreadable). heic: an HEIC photo was converted on the device. ok: our server stored a photo. failed: it refused or
 * couldn't store one (its reason: type, size, store).
 */
export const UPLOAD_EVENTS = ["started", "rejected", "heic", "ok", "failed"] as const;
export type UploadEvent = (typeof UPLOAD_EVENTS)[number];
export const UPLOAD_REASONS = { rejected: ["heic", "unreadable"], failed: ["type", "size", "store"] } as const;

export function trackUpload(event: UploadEvent, draftId: string, device: Device, opts: { reason?: string; photos?: number; at?: number; mode?: Mode } = {}): Promise<void> {
  return safe(`upload ${event}`, async () => {
    if (!DRAFT_ID.test(draftId)) return;
    const at = opts.at ?? Date.now();
    const mode = opts.mode ?? deploymentMode();
    const day = dayOf(at);
    const reasons: readonly string[] = event === "rejected" || event === "failed" ? UPLOAD_REASONS[event] : [];
    const reason = opts.reason && reasons.includes(opts.reason) ? opts.reason : "";
    const once = (suffix: string) => ({ key: `funnel:${funnelId(draftId)}:upload:${suffix}`, value: day, ttlSeconds: FUNNEL_TTL });
    await kv().apply([
      { once: once(`${event}:${device}`), incr: [stat(mode, day, `uploads:${event}:${device}`, 1)] },
      ...(reason ? [{ once: once(`${event}:${reason}`), incr: [stat(mode, day, `uploads:${event}:${reason}`, 1)] }] : []),
      // Every stored photo counts here (a family may send up to four): the denominator of "cost per accepted photo".
      ...(event === "ok" && opts.photos ? [{ incr: [stat(mode, day, "uploads:photos_ok", opts.photos)] }] : []),
    ]);
  });
}

// ——— The name and the dedication before payment, and fixes after delivery (task 12) ———
// heard: the family listened to the dedication with the name (once per funnel). changed: they changed the spelling or
// the dedication and listened again (once per funnel; `name:changes` counts every time). confirmed: they confirmed
// what they heard (once per funnel), with the time from the first listen (`name:confirm_ms` ÷ `name:confirmed`).

export const NAME_EVENTS = ["heard", "changed", "confirmed"] as const;
export type NameEvent = (typeof NAME_EVENTS)[number];
const WEEK_MS = 7 * 24 * 3600 * 1000;

export function trackNameCheck(event: NameEvent, draftId: string, opts: { ms?: number; at?: number; mode?: Mode } = {}): Promise<void> {
  return safe(`name ${event}`, async () => {
    if (!DRAFT_ID.test(draftId)) return;
    const at = opts.at ?? Date.now();
    const mode = opts.mode ?? deploymentMode();
    const day = dayOf(at);
    const ms = event === "confirmed" && Number.isFinite(opts.ms) ? Math.min(WEEK_MS, Math.max(0, Math.round(opts.ms!))) : null;
    await kv().apply([
      {
        once: { key: `funnel:${funnelId(draftId)}:name:${event}`, value: day, ttlSeconds: FUNNEL_TTL },
        incr: [stat(mode, day, `name:${event}`, 1), ...(ms !== null ? [stat(mode, day, "name:confirm_ms", ms), stat(mode, day, "name:confirm_timed", 1)] : [])],
      },
      ...(event === "changed" ? [{ incr: [stat(mode, day, "name:changes", 1)] }] : []),
    ]);
  });
}

// Why the team redoes part of a movie: counted per reason, on the day it was asked (reasons in fix-reasons.ts).
export { FIX_REASONS, type FixReason };

/** A fix the team started (desk "Redo"), once per fix id. */
export function trackFix(fixId: string, reason: FixReason, at = Date.now(), mode = deploymentMode()): Promise<void> {
  return safe("fix", async () => {
    await kv().apply([{ once: { key: `counted:fix:${fixId}`, value: "1", ttlSeconds: TTL }, incr: [stat(mode, dayOf(at), `fixes:${reason}`, 1)] }]);
  });
}

/** A fixed movie went back to the family: the time the fix took, counted once per fix, on the day it was delivered. */
export function trackFixDelivered(fixId: string, ms: number, at = Date.now(), mode = deploymentMode()): Promise<void> {
  return safe("fix delivered", async () => {
    const took = Math.max(0, Math.round(ms));
    await kv().apply([{ once: { key: `counted:fix-done:${fixId}`, value: "1", ttlSeconds: TTL }, incr: [stat(mode, dayOf(at), "fixes_done", 1), stat(mode, dayOf(at), "fix_ms", took)] }]);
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
  // The frames test (task 11): every payment of a funnel in the test counts toward its group (the money, and the
  // card fee estimate), its first payment as one order. USD only: the contribution is in dollars.
  const group = p.currency === "usd" ? await groupOf(p.draftId) : null;
  const pg = p.currency === "usd" ? await priceGroupOf(p.draftId) : null;
  await kv().apply([
    {
      once: { key: `counted:paid:${p.session}`, value: "1", ttlSeconds: TTL },
      incr: [
        stat(p.mode, day, `paid:${p.currency}:cents`, p.amountCents),
        stat(p.mode, day, `paid:${p.currency}:count`, 1),
        ...(group ? [exp(p.mode, group, "paid_cents", p.amountCents), exp(p.mode, group, "payments", 1)] : []),
        ...(pg ? [pexp(p.mode, pg, "paid_cents", p.amountCents), pexp(p.mode, pg, "payments", 1)] : []),
      ],
    },
    ...reach("paid", p.draftId, p.mode, p.at, [stat(p.mode, day, "paid_funnel_cost_cents", spent), ...(group ? [exp(p.mode, group, "orders", 1)] : [])]),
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
  const group = r.currency === "usd" ? await groupOf(r.draftId ?? "") : null; // the frames test (task 11)
  const pg = r.currency === "usd" ? await priceGroupOf(r.draftId ?? "") : null; // the price test (task 14)
  await kv().apply([
    {
      once: { ...counted, ttlSeconds: TTL },
      incr: [
        stat(r.mode, day, `refunded:${r.currency}:cents`, r.amountCents),
        stat(r.mode, day, `refunded:${r.currency}:count`, 1),
        ...(group ? [exp(r.mode, group, "refunded_cents", r.amountCents), exp(r.mode, group, "refunds", 1)] : []),
        ...(pg ? [pexp(r.mode, pg, "refunded_cents", r.amountCents), pexp(r.mode, pg, "refunds", 1)] : []),
      ],
    },
    // The funnel reaches "refunded" only with a refund that counts.
    ...(r.full && r.draftId ? reach("refunded", r.draftId, r.mode, r.at).map((st) => ({ ...st, when: counted })) : []),
  ]);
}

/**
 * A refund that failed. If its success was counted, it is taken back out of its day's totals, once, as Stripe no
 * longer reports it as refunded. If not (yet), the failure is recorded first, in the same atomic step, so a success
 * handled after it is never counted (Codex review, stage 4). Throws like trackPayment.
 */
export async function trackRefundFailed(r: { id: string; amountCents: number; currency: string; at: number; mode: Mode; draftId?: string }): Promise<void> {
  const day = dayOf(r.at);
  const group = r.currency === "usd" ? await groupOf(r.draftId ?? "") : null; // the frames test (task 11)
  const pg = r.currency === "usd" ? await priceGroupOf(r.draftId ?? "") : null; // the price test (task 14)
  await kv().apply([
    {
      when: { key: REFUND_MARK(r.id), value: "1" },
      once: { key: `counted:refund-failed:${r.id}`, value: "1", ttlSeconds: TTL },
      incr: [
        stat(r.mode, day, `refunded:${r.currency}:cents`, -r.amountCents),
        stat(r.mode, day, `refunded:${r.currency}:count`, -1),
        ...(group ? [exp(r.mode, group, "refunded_cents", -r.amountCents), exp(r.mode, group, "refunds", -1)] : []),
        ...(pg ? [pexp(r.mode, pg, "refunded_cents", -r.amountCents), pexp(r.mode, pg, "refunds", -1)] : []),
      ],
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
  /** Task 12: the name check before payment, and fixes after delivery by reason with the time they took. */
  names: { heard: number; changed: number; changes: number; confirmed: number; avgConfirmSeconds: number | null };
  fixes: { byReason: Record<FixReason, number>; total: number; delivered: number; avgHours: number | null };
  /** Task 10: photo uploads per device, why photos were turned away, and what one accepted photo cost in previews. */
  uploads: {
    devices: Record<Device, Record<UploadEvent, number>>;
    reasons: Record<string, number>;
    photosOk: number;
    freeCostCents: number;
    /** Free-preview spend ÷ photos stored that day (null without any). */
    centsPerAcceptedPhoto: number | null;
  };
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
  const devices = Object.fromEntries(
    await Promise.all(
      DEVICES.map(async (d) => [d, Object.fromEntries(await Promise.all(UPLOAD_EVENTS.map(async (e) => [e, await read(`uploads:${e}:${d}`)] as const)))] as const),
    ),
  ) as Record<Device, Record<UploadEvent, number>>;
  const reasons = Object.fromEntries(
    await Promise.all(
      (Object.entries(UPLOAD_REASONS) as [string, readonly string[]][]).flatMap(([e, rs]) => rs.map(async (r) => [`${e}:${r}`, await read(`uploads:${e}:${r}`)] as const)),
    ),
  );
  const photosOk = await read("uploads:photos_ok");
  const freeCostCents = await read("cost_pot:free");
  const [heard, changed, changes, confirmed, confirmMs, timed] = await Promise.all(
    ["name:heard", "name:changed", "name:changes", "name:confirmed", "name:confirm_ms", "name:confirm_timed"].map(read),
  );
  const byReason = Object.fromEntries(await Promise.all(FIX_REASONS.map(async (r) => [r, await read(`fixes:${r}`)] as const))) as Record<FixReason, number>;
  const [fixesDone, fixMs] = await Promise.all(["fixes_done", "fix_ms"].map(read));
  return {
    day,
    mode,
    funnels,
    costCents,
    totalCostCents: Object.values(costCents).reduce((a, b) => a + b, 0),
    paidFunnelCostCents: await read("paid_funnel_cost_cents"),
    money,
    names: { heard, changed, changes, confirmed, avgConfirmSeconds: timed ? Math.round(confirmMs / timed / 100) / 10 : null },
    fixes: {
      byReason,
      total: Object.values(byReason).reduce((a, b) => a + b, 0),
      delivered: fixesDone,
      avgHours: fixesDone ? Math.round((fixMs / fixesDone / 3_600_000) * 10) / 10 : null,
    },
    uploads: { devices, reasons, photosOk, freeCostCents, centsPerAcceptedPhoto: photosOk ? Math.round((freeCostCents / photosOk) * 10) / 10 : null },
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
