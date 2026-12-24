import "server-only";
import { randomBytes } from "node:crypto";
import type Stripe from "stripe";
import { forgetCreditEmail } from "@/lib/credits";
import { kv } from "@/lib/kv";
import { unindexOrderEmail } from "@/lib/lookup";
import { OFFERS, type OfferKey } from "@/lib/offers";
import { DRAFT, DRAFT_ID, type Order, getOrder, listOrderIds, markErasing, requeueErase, unmarkErasing, updateOrder } from "@/lib/orders";
import { JOB_ID, copyIntoOrder, eraseStored, isOrderRef, isRef, privateStorage } from "@/lib/storage";
import { stripe } from "@/lib/stripe";

// One policy for a family's data (audit task 06):
// - before an order: photos and previews live under photos/ and previews/ (31-day bucket lifecycle) or at fal
//   (30-day expiry); the family can delete them from the preview page at any time;
// - a paid order copies what it needs into its own folder orders/<order id>/ (kept for the movie's lifetime);
// - an erase removes every stored version of those files and scrubs the order record (the payment record stays);
// - the finished movie is only reachable through a revocable link (/watch?t=…), never through the file's address.

const TOKEN = (t: string) => `delivery:${t}`;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

/** Every file reference an order holds, including the production's results. */
export function orderRefs(o: Order): string[] {
  const p = o.production;
  const refs = [
    ...(o.previewRefs ?? []),
    ...o.photoRefs,
    o.avatarRef,
    ...o.sceneRefs,
    o.nameCheck?.recordingRef ?? "",
    ...(p ? [...p.shots.flatMap((s) => [s.still, s.paint?.ref ?? "", s.clip.ref, s.line.ref]), p.master.ref, p.approved?.ref ?? ""] : []),
  ];
  return [...new Set(refs.filter(Boolean))];
}

/**
 * Copies the paid order's photos, portrait and approved scenes into its own folder and points the order at the
 * copies, so production never depends on preview files that expire or that the family deletes from the preview
 * page. Idempotent: done once per order (`filesSecuredAt`), retried by the webhook on every paid event, the status
 * page, the daily cron and production start until it succeeds. Without B2 nothing changes.
 */
export async function secureOrderFiles(orderId: string): Promise<void> {
  if (!privateStorage()) return;
  const o = await getOrder(orderId);
  if (!o) throw new Error("no such order");
  if (o.erasedAt || o.filesSecuredAt) return;
  // Erased while we were copying (the erase may even have deleted a source under us): whatever landed in the
  // order's folder must not outlive the erase.
  const cleanUpIfErased = async () => {
    if (!(await getOrder(orderId))?.erasedAt) return false;
    try {
      await eraseStored([], `orders/${orderId}/`);
    } catch (e) {
      await requeueErase(orderId, []); // the erase's retry deletes the whole folder
      throw e;
    }
    return true;
  };
  // Every copy settles before anything else happens: when one fails (say its source was erased under it), another
  // may still be in flight, and a clean-up that ran before it lands would leave its file behind.
  const recording = o.nameCheck?.recordingRef ?? "";
  const settled = await Promise.allSettled([
    ...o.photoRefs.map((r, i) => copyIntoOrder(o.id, `photo-${i + 1}`, r)),
    o.avatarRef ? copyIntoOrder(o.id, "portrait", o.avatarRef) : "",
    ...o.sceneRefs.map((r, i) => (r ? copyIntoOrder(o.id, `scene-${i + 1}`, r) : "")),
    // Task 12: the dedication the family heard; the movie ends with this recording.
    recording ? copyIntoOrder(o.id, "dedication", recording, "mp3") : "",
  ]);
  const failed = settled.find((x) => x.status === "rejected");
  if (failed) {
    if (await cleanUpIfErased()) return;
    throw failed.reason;
  }
  const copies = settled.map((x) => (x as PromiseFulfilledResult<string>).value);
  const photos = copies.slice(0, o.photoRefs.length);
  const avatar = copies[o.photoRefs.length];
  const scenes = copies.slice(o.photoRefs.length + 1, o.photoRefs.length + 1 + o.sceneRefs.length);
  const recordingCopy = copies[copies.length - 1];
  const files = (x: Order) => JSON.stringify([x.photoRefs, x.avatarRef, x.sceneRefs, x.nameCheck?.recordingRef ?? ""]);
  const r = await updateOrder(orderId, (cur) =>
    // Only if nobody changed the files meanwhile (an unpaid order can still take new content), and never into an
    // order that was erased while we were copying.
    !cur.erasedAt && files(cur) === files(o)
      ? {
          ...cur,
          photoRefs: photos,
          avatarRef: avatar,
          sceneRefs: scenes,
          nameCheck: cur.nameCheck ? { ...cur.nameCheck, recordingRef: recordingCopy } : cur.nameCheck,
          // The preview originals stay for the family's preview page; an erase removes them too.
          previewRefs: [...new Set([...(cur.previewRefs ?? []), ...o.photoRefs, o.avatarRef, ...o.sceneRefs, recording])].filter(
            (x) => x && !isOrderRef(x),
          ),
          filesSecuredAt: new Date().toISOString(),
        }
      : null,
  );
  if (r && !r.changed) await cleanUpIfErased();
}

export type EraseReport = { removedVersions: number; providerCopies: number; at: string };

const stripeCode = (e: unknown) => (e as { statusCode?: number }).statusCode ?? 0;

/**
 * Closes every checkout page an unpaid order may still have: the recorded session, and the one a checkout attempt
 * may have created without recording it (`stripe.pending`: replaying the same idempotency key returns that session,
 * or a new one that is closed at once). Throws when Stripe can't be reached, so the erase is retried as a whole.
 * Returns true when one of them was already completed and took money, or may still (a bank payment on its way):
 * its webhook just hasn't arrived yet.
 */
export async function closeCheckout(o: Order): Promise<boolean> {
  if (!process.env.STRIPE_SECRET_KEY || !["checkout", "payment_failed"].includes(o.status)) return false;
  const ids = o.stripe.sessionId ? [o.stripe.sessionId] : [];
  if (o.stripe.pending) {
    try {
      const s = await stripe().checkout.sessions.create(JSON.parse(o.stripe.pending.params), {
        idempotencyKey: `checkout:${o.id}:${o.stripe.pending.attempt}`,
      });
      ids.push(s.id);
    } catch (e) {
      const code = stripeCode(e);
      // Any 4xx but 409/429 is Stripe's final answer for this key: no session exists for it.
      if (!(code >= 400 && code < 500 && code !== 409 && code !== 429)) throw e;
    }
  }
  let paying = false;
  for (const id of ids) {
    let s = await stripe().checkout.sessions.retrieve(id);
    if (s.status === "open") {
      try {
        await stripe().checkout.sessions.expire(id);
        continue;
      } catch (e) {
        // Paid at this very moment (a desk erase goes on, and the webhook marks it "PAID AFTER ERASE: refund it").
        s = await stripe().checkout.sessions.retrieve(id);
        if (s.status === "open") throw e;
      }
    }
    if (await moneyOnItsWay(s)) paying = true;
  }
  return paying;
}

/** A completed checkout that took money, or may still: paid, or a bank payment that hasn't failed (yet). */
async function moneyOnItsWay(s: Stripe.Checkout.Session): Promise<boolean> {
  if (s.status !== "complete") return false;
  if (s.payment_status !== "unpaid") return true;
  const pi = typeof s.payment_intent === "string" ? await stripe().paymentIntents.retrieve(s.payment_intent) : s.payment_intent;
  return !pi || !["requires_payment_method", "canceled"].includes(pi.status);
}

/** Orders that took no money (and none is on its way). */
const UNPAID = new Set<Order["status"]>(["checkout", "payment_failed", "cancelled"]);

/**
 * Erases a child's data from an order: every stored version of its files, and the name, age, email, photos and
 * texts in the record. Kept: the order id, amounts, Stripe ids, statuses and history (accounting). Production stops.
 * Files at the AI provider can't be deleted by us; they expire within 30 days (counted in `providerCopies`).
 *
 * Order of work: close any checkout page; then mark the order erased and scrub it in one atomic step (the fence:
 * from here on a worker that finishes a job deletes its own file instead of saving it, see `advance`); then delete
 * the stored files. The files still to delete are kept in `eraseQueue` until that succeeds, so a failed erase can
 * simply be run again.
 */
export async function eraseOrder(orderId: string, note: string, opts: { unpaidOnly?: boolean } = {}): Promise<EraseReport | null> {
  const o = await getOrder(orderId);
  if (!o) return null;
  // With unpaidOnly (a preview deletion, the daily check), an order that took money keeps its movie: a payment that
  // won the race against this erase, or a checkout Stripe completed whose webhook hasn't arrived yet, stops it
  // before anything is scrubbed (Codex review, stage 4). An erase that already began is always finished.
  const refused = (cur: Order) => !!opts.unpaidOnly && !cur.erasedAt && !UNPAID.has(cur.status);
  if (refused(o)) {
    await unmarkErasing(orderId);
    return null;
  }
  // Listed first, so an erase that fails half-way is finished by the daily cron (finishPendingErasures).
  await markErasing(orderId);
  // Stripe may have taken the money already, its webhook still on the way: then the order is not "unpaid".
  if ((await closeCheckout(o)) && opts.unpaidOnly && !o.erasedAt) {
    await unmarkErasing(orderId);
    return null;
  }
  const at = new Date().toISOString();
  let providerCopies = 0;
  let round = 0;
  let emailWas = "";
  const fenced = await updateOrder(orderId, (cur) => {
    if (refused(cur)) return null;
    const refs = orderRefs(cur);
    providerCopies = refs.filter((r) => !r.startsWith("b2:")).length;
    round = cur.eraseRequests ?? 0;
    emailWas = cur.email;
    return {
      ...cur,
      childName: "",
      age: null,
      relationship: "",
      email: "",
      photoRefs: [],
      avatarRef: "",
      sceneRefs: [],
      previewRefs: [],
      // The spelling of the name and the dedication are the family's words too; the recording says them.
      nameCheck: null,
      // A gift card's names and message (task 15); the code it bought stays usable, it's paid for.
      gift: cur.gift ? null : cur.gift,
      eraseQueue: [...new Set([...(cur.eraseQueue ?? []), ...refs.filter((r) => r.startsWith("b2:"))])],
      // The pending attempt holds the session's exact parameters, the parent's email among them.
      stripe: { ...cur.stripe, sessionId: "", sessionUrl: "", expiresAt: 0, pending: null },
      production: cur.production
        ? {
            ...cur.production,
            // `spoken` (the name for the ear) goes with the line; the shot keeps only its state.
            shots: cur.production.shots.map((s) => ({
              ...s,
              still: "",
              text: "",
              spoken: undefined,
              paint: s.paint ? { ...s.paint, ref: "", status: s.paint.status === "done" ? "done" : "manual" } : s.paint,
              clip: { ...s.clip, ref: "", status: s.clip.status === "done" ? "done" : "manual" },
              line: { ...s.line, ref: "", status: s.line.status === "done" ? "done" : "manual" },
            })),
            master: { ...cur.production.master, ref: "", status: cur.production.master.status === "done" ? "done" : "manual" },
            approved: null,
          }
        : null,
      outbox: cur.outbox.map((m) => ({ ...m, mail: null, status: m.status === "sent" ? "sent" : "failed", lastError: m.status === "sent" ? m.lastError : "erased" })),
      delivery: cur.delivery ? { ...cur.delivery, revokedAt: cur.delivery.revokedAt ?? at } : null,
      erasedAt: cur.erasedAt ?? at,
      erasedFilesAt: null, // set once the stored files are gone
    };
  });
  if (!fenced) return null;
  if (!fenced.changed) {
    // Paid meanwhile: nothing was scrubbed; off the erasing list (it stays listed if another erase got its fence).
    await unmarkErasing(orderId);
    return null;
  }
  await kv().del(DRAFT(o.draftId, o.offer));
  if (o.delivery?.token) await kv().del(TOKEN(o.delivery.token));
  // A pack or gift code keeps its movies, but no reminder goes to the erased address (tasks 14–15).
  for (const code of o.credit ? [o.credit.code, o.credit.next?.code ?? ""].filter(Boolean) : [])
    await forgetCreditEmail(code).catch((e) => console.error(`order ${o.id}: code email`, e));
  // "Find my order" no longer knows the address (a leftover entry is also dropped by the next lookup).
  await unindexOrderEmail(o.id, emailWas).catch((e) => console.error(`order ${o.id}: email index`, e));

  // The fence is up. Delete every stored version: the order's folder (whatever any worker wrote there before the
  // fence) and every file the order pointed to.
  const queue = fenced.order.eraseQueue ?? [];
  const removedVersions = await eraseStored(queue, `orders/${o.id}/`);
  const what = o.erasedAt ? "erase finished" : "data erased";
  const done = await updateOrder(orderId, (cur) => {
    // A late file handed over while we were deleting (requeueErase: a file, or the whole folder again) may not be
    // covered by this pass: then the erase stays pending for the desk's "Finish erasing" and the daily cron.
    const complete = (cur.eraseRequests ?? 0) === round;
    return {
      ...cur,
      eraseQueue: (cur.eraseQueue ?? []).filter((r) => !queue.includes(r)),
      erasedFilesAt: complete ? new Date().toISOString() : null,
      history: [
        ...cur.history,
        {
          at,
          status: cur.status,
          note: `${what}${note ? `: ${note}` : ""} (${removedVersions} stored versions removed, ${providerCopies} provider copies expire within 30 days${complete ? "" : "; late files arrived meanwhile, to be erased in the next pass"})`,
        },
      ],
    };
  });
  // Off the list only once finished (unmarkErasing re-lists an order that got new erase work meanwhile).
  if (done?.order.erasedFilesAt) await unmarkErasing(orderId).catch((e) => console.error(`order ${orderId}: erasing list`, e));
  return { removedVersions, providerCopies, at };
}

/**
 * Finishes every erase whose file deletion failed (daily cron). Returns how many it finished. An erase that never
 * reached its fence (it failed before it) is redone only while the order is unpaid: the daily check never erases an
 * order that took money on its own (whoever asked for that erase saw it fail, and can ask again).
 */
export async function finishPendingErasures(): Promise<number> {
  const { ids } = await listOrderIds("erasing", 0, 500);
  let done = 0;
  for (const id of ids) {
    const o = await getOrder(id);
    try {
      if (o && !o.erasedFilesAt) {
        if (await eraseOrder(id, "finished by the daily check", { unpaidOnly: true })) done++;
      } else await unmarkErasing(id);
    } catch (e) {
      console.error(`order ${id}: erase still unfinished`, e);
    }
  }
  return done;
}

const JOB_FENCE = (id: string) => `erased-job:${id}`;
const JOB_FENCE_TTL = 32 * 24 * 3600; // longer than fal keeps a result (30 days): no later poll can store it again

/** True when the family deleted the preview this job belongs to: its result must not be stored (any more). */
export async function previewJobErased(jobId: string): Promise<boolean> {
  return (await kv().get(JOB_FENCE(jobId))) !== null;
}

const DRAFT_FENCE = (draftId: string) => `erased-draft:${draftId.toLowerCase()}`;
const DRAFT_FENCE_TTL = 91 * 24 * 3600; // longer than a draft's link to its order (90 days)

// Jobs a server route started for a preview (every picture, clip and the studio narration): the browser learns
// their ids only from the answer, too late for a deletion running meanwhile. Numbered entries (a counter, then one key each), so
// each has its own time-to-live.
const SERVER_JOBS = (draftId: string) => `draft-jobs:${draftId.toLowerCase()}`;
const SERVER_JOBS_MAX = 300;

/**
 * Notes a job a server route runs for a preview, before it stores the job's result. With `previewDeleted` checked
 * after storing, a result is never left behind: either the route sees the deletion and removes its own copy, or the
 * deletion (fence first, then this list) sees the job and removes it (Codex review, stage 4).
 */
export async function noteServerJob(draftId: string, jobId: string): Promise<void> {
  if (!DRAFT_ID.test(draftId) || !JOB_ID.test(jobId)) return;
  const n = await kv().incrBy(`${SERVER_JOBS(draftId)}:n`, 1, DRAFT_FENCE_TTL);
  await kv().set(`${SERVER_JOBS(draftId)}:${n}`, jobId, { ttlSeconds: DRAFT_FENCE_TTL });
}

async function serverJobs(draftId: string): Promise<string[]> {
  const n = Math.min(Number(await kv().get(`${SERVER_JOBS(draftId)}:n`)) || 0, SERVER_JOBS_MAX);
  const ids: (string | null)[] = [];
  for (let from = 1; from <= n; from += 25) {
    const to = Math.min(n, from + 24);
    ids.push(...(await Promise.all(Array.from({ length: to - from + 1 }, (_, i) => kv().get(`${SERVER_JOBS(draftId)}:${from + i}`)))));
  }
  return ids.filter((j): j is string => !!j && JOB_ID.test(j));
}

/** The answer to a request for a preview the family has deleted. */
export const previewGone = () => Response.json({ error: "This preview was deleted.", code: "deleted" }, { status: 410 });

/**
 * A route that submitted preview jobs for a draft (X-Draft) claims them before answering: they are noted under the
 * preview, then its fence is checked. If the family deleted it meanwhile, the jobs are fenced (no poll ever stores
 * their results) and the route answers `previewGone()`. Either the route sees the deletion, or the deletion (fence
 * first, then this list) sees the jobs (Codex review, stage 4). True if the jobs may go on.
 */
export async function claimPreviewJobs(draftId: string, jobIds: string[]): Promise<boolean> {
  if (!DRAFT_ID.test(draftId)) return true;
  const ids = jobIds.filter((j) => JOB_ID.test(j));
  await Promise.all(ids.map((id) => noteServerJob(draftId, id)));
  if (!(await previewDeleted(draftId))) return true;
  await Promise.all(ids.map((id) => kv().set(JOB_FENCE(id), "1", { ttlSeconds: JOB_FENCE_TTL })));
  return false;
}

/** True when the family deleted this preview: it can't be ordered any more (checkout refuses it). */
export async function previewDeleted(draftId: string): Promise<boolean> {
  return DRAFT_ID.test(draftId) && (await kv().get(DRAFT_FENCE(draftId))) !== null;
}

/**
 * A checkout that raced a preview deletion (it created its order after the deletion looked for orders): an unpaid
 * order of a deleted preview is erased, so it can never be paid for. True if that happened.
 */
export async function dropOrderOfDeletedPreview(o: Order): Promise<boolean> {
  if (!UNPAID.has(o.status) || !(await previewDeleted(o.draftId))) return false;
  return !!(await eraseOrder(o.id, "the family deleted the preview", { unpaidOnly: true }));
}

/**
 * The orders made from a preview the family is deleting, settled before its files go (Codex review, stage 4):
 * - an unpaid one is erased like the desk does: its checkout page closes, so the deleted preview can't be paid for
 *   in another tab afterwards (a payment landing at that very moment is flagged "PAID AFTER ERASE: refund it");
 * - one that took money, or may still (a bank payment on its way), keeps its movie: its files are copied into its
 *   own folder first, and if that fails the deletion fails too, so the family can try again and nothing the movie
 *   needs is lost. So does an "unpaid" one whose checkout Stripe has completed (its webhook still on the way), or
 *   whose payment is recorded before the erase scrubs it: the erase checks both and stands down.
 * Returns how many orders keep their own copy.
 */
async function settleDraftOrders(draftId: string): Promise<number> {
  let kept = 0;
  for (const offer of Object.keys(OFFERS) as OfferKey[]) {
    const id = await kv().get(DRAFT(draftId, offer));
    const o = id ? await getOrder(id) : null;
    if (!o || o.erasedAt) continue;
    if (UNPAID.has(o.status) && (await eraseOrder(o.id, "the family deleted the preview", { unpaidOnly: true }))) continue;
    await secureOrderFiles(o.id);
    kept++;
  }
  return kept;
}

/**
 * A family deletes its preview (before or without ordering). The browser sends the references it holds; only
 * preview and photo files are accepted (their random names are the proof of ownership), never order files.
 * It also sends the ids of the preview's jobs: a job whose result is still being collected may store it after the
 * deletion, so each job is fenced first (the job poll checks the fence after storing and deletes its own copy),
 * then its stored result, named by the job id, is deleted whether or not the browser has its reference yet.
 * With the draft id, the preview is fenced too (checkout refuses it from now on) and its orders are settled first.
 */
export async function erasePreview(refs: unknown[], jobs: unknown[] = [], draftId = ""): Promise<EraseReport & { queued: number; ordersKept: number }> {
  let ordersKept = 0;
  let fromServer: string[] = [];
  if (DRAFT_ID.test(draftId)) {
    // Fence first, then look for orders and server jobs: a checkout or a narration either sees the fence, or got
    // its order or job noted before we look.
    await kv().set(DRAFT_FENCE(draftId), "1", { ttlSeconds: DRAFT_FENCE_TTL });
    ordersKept = await settleDraftOrders(draftId);
    fromServer = await serverJobs(draftId);
  }
  const ok = refs.filter((r): r is string => isRef(r) && !isOrderRef(r)).slice(0, 40);
  const fromBrowser = jobs.filter((j): j is string => typeof j === "string" && JOB_ID.test(j)).slice(0, 100);
  const ids = [...new Set([...fromBrowser, ...fromServer])];
  await Promise.all(ids.map((id) => kv().set(JOB_FENCE(id), "1", { ttlSeconds: JOB_FENCE_TTL })));
  const stored = ok.filter((r) => r.startsWith("b2:"));
  let removedVersions = 0;
  let queued = 0;
  try {
    removedVersions = await eraseStored(stored, undefined, ids);
  } catch (e) {
    // Storage refused half-way: the daily cron finishes it (throws only if even the queue can't be written).
    console.error("erase preview: storage failed, queued for the daily cron", e);
    queued = await queuePreviewErase([...stored, ...ids]);
  }
  return { removedVersions, queued, ordersKept, providerCopies: ok.filter((r) => !r.startsWith("b2:")).length + ids.length, at: new Date().toISOString() };
}

// Preview files whose deletion storage refused: preview references ("b2:…") and job ids (their stored results).
// Each entry counts the requests to delete it (`n`): a request that arrives while the cron is deleting it (a late
// copy landed after the cron listed the files, and its own delete failed) bumps the count, so the cron's pass
// doesn't remove it and the next pass deletes the late copy too (Codex review, task 11 round 2).
const PREVIEW_ERASING = "previews:erasing";
const PREVIEW_ERASING_MAX = 5000;
type Pending = { item: string; n: number };

function readPreviewQueue(raw: string | null): Pending[] {
  const list = raw ? (JSON.parse(raw) as (string | Pending)[]) : [];
  return list.map((x) => (typeof x === "string" ? { item: x, n: 1 } : x)); // older entries were bare strings
}

async function editPreviewQueue(change: (items: Pending[]) => Pending[]): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const raw = await kv().get(PREVIEW_ERASING);
    const items = readPreviewQueue(raw);
    const next = change(items);
    if (JSON.stringify(next) === JSON.stringify(items)) return;
    if (await kv().cas(PREVIEW_ERASING, raw, JSON.stringify(next))) return;
  }
  throw new Error("preview erase queue: too many concurrent updates");
}

async function queuePreviewErase(items: string[]): Promise<number> {
  const wanted = [...new Set(items)];
  await editPreviewQueue((cur) => {
    const held = new Map(cur.map((x) => [x.item, x.n]));
    const fresh = wanted.map((item) => ({ item, n: (held.get(item) ?? 0) + 1 }));
    return [...fresh, ...cur.filter((x) => !wanted.includes(x.item))].slice(0, PREVIEW_ERASING_MAX);
  });
  return items.length;
}

const erasePreviewItem = (item: string) => (item.startsWith("b2:") ? eraseStored([item]) : eraseStored([], undefined, [item]));

/**
 * Deletes what a fenced preview job stored (every version, by its job id). When storage refuses, the job goes to
 * the queue the daily cron works through, so the file never depends on the browser polling again.
 */
export async function dropPreviewJob(jobId: string): Promise<void> {
  const id = jobId.toLowerCase();
  try {
    await erasePreviewItem(id);
  } catch (e) {
    console.error(`preview job ${id}: delete failed, queued for the daily cron`, e);
    await queuePreviewErase([id]);
  }
}

/**
 * Retries queued preview deletions (daily cron). Returns how many it finished. An entry leaves the queue only if
 * no new request to delete it arrived during the pass.
 */
export async function finishPreviewErasures(): Promise<number> {
  const items = readPreviewQueue(await kv().get(PREVIEW_ERASING));
  let done = 0;
  for (const { item, n } of items.slice(0, 500)) {
    try {
      await erasePreviewItem(item);
      await editPreviewQueue((cur) => cur.filter((x) => !(x.item === item && x.n === n)));
      done++;
    } catch (e) {
      console.error(`preview erase ${item}: still failing`, e);
    }
  }
  return done;
}

/** Creates (or returns) the family's private link to an approved movie. */
export async function deliveryLink(orderId: string): Promise<string | null> {
  const o = await getOrder(orderId);
  if (!o || o.erasedAt || !o.production?.approved?.ref) return null;
  const token = randomBytes(24).toString("base64url");
  const r = await updateOrder(orderId, (cur) =>
    cur.delivery && !cur.delivery.revokedAt ? null : { ...cur, delivery: { token, createdAt: new Date().toISOString(), revokedAt: null } },
  );
  const live = r?.order.delivery;
  if (!live || live.revokedAt) return null;
  // Written every time, so a link whose first write failed still works when the team asks for it again.
  await kv().set(TOKEN(live.token), orderId);
  return live.token;
}

/** Revokes the link: the next view needs a new link from the team. */
export async function revokeDeliveryLink(orderId: string): Promise<boolean> {
  const at = new Date().toISOString();
  const r = await updateOrder(orderId, (cur) => (cur.delivery && !cur.delivery.revokedAt ? { ...cur, delivery: { ...cur.delivery, revokedAt: at } } : null));
  // movieForToken also checks revokedAt on the order, so the link is dead even if this delete fails.
  if (r?.order.delivery?.token) await kv().del(TOKEN(r.order.delivery.token));
  return r?.changed ?? false;
}

/** The movie behind a delivery link, or null when the link is unknown, revoked or the data was erased. */
export async function movieForToken(token: string): Promise<{ order: Order; ref: string } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const id = await kv().get(TOKEN(token));
  const o = id ? await getOrder(id) : null;
  if (!o || o.erasedAt || !o.delivery || o.delivery.token !== token || o.delivery.revokedAt) return null;
  if (o.status === "refunded" || o.status === "cancelled") return null; // a refunded order's link is dead too
  // Only the master the team approved: a redo's new master stays private until it is approved in its turn.
  const ref = o.production?.approved?.ref ?? "";
  return ref ? { order: o, ref } : null;
}
