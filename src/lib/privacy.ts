import "server-only";
import { randomBytes } from "node:crypto";
import { kv } from "@/lib/kv";
import { DRAFT, type Order, getOrder, updateOrder } from "@/lib/orders";
import { copyIntoOrder, eraseStored, isOrderRef, isRef, privateStorage } from "@/lib/storage";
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
    ...(p ? [...p.shots.flatMap((s) => [s.still, s.paint?.ref ?? "", s.clip.ref, s.line.ref]), p.master.ref] : []),
  ];
  return [...new Set(refs.filter(Boolean))];
}

/**
 * Copies the paid order's photos, portrait and approved scenes into its own folder and points the order at the
 * copies, so production never depends on preview files that expire or that the family deletes from the preview
 * page. Runs right after payment (webhook) and again before production starts. Without B2 nothing changes.
 */
export async function secureOrderFiles(orderId: string): Promise<void> {
  if (!privateStorage()) return;
  const o = await getOrder(orderId);
  if (!o) throw new Error("no such order");
  const photos = await Promise.all(o.photoRefs.map((r, i) => copyIntoOrder(o.id, `photo-${i + 1}`, r)));
  const avatar = o.avatarRef ? await copyIntoOrder(o.id, "portrait", o.avatarRef) : "";
  const scenes = await Promise.all(o.sceneRefs.map((r, i) => (r ? copyIntoOrder(o.id, `scene-${i + 1}`, r) : "")));
  await updateOrder(orderId, (cur) =>
    // Only if nobody changed the files meanwhile (an unpaid order can still take new content).
    JSON.stringify([cur.photoRefs, cur.avatarRef, cur.sceneRefs]) === JSON.stringify([o.photoRefs, o.avatarRef, o.sceneRefs])
      ? {
          ...cur,
          photoRefs: photos,
          avatarRef: avatar,
          sceneRefs: scenes,
          // The preview originals stay for the family's preview page; an erase removes them too.
          previewRefs: [...new Set([...(cur.previewRefs ?? []), ...o.photoRefs, o.avatarRef, ...o.sceneRefs])].filter(
            (r) => r && !isOrderRef(r),
          ),
        }
      : null,
  );
}

export type EraseReport = { removedVersions: number; providerCopies: number; at: string };

/**
 * Erases a child's data from an order: every stored version of its files, and the name, age, email, photos and
 * texts in the record. Kept: the order id, amounts, Stripe ids, statuses and history (accounting). Production stops.
 * Files at the AI provider can't be deleted by us; they expire within 30 days (counted in `providerCopies`).
 */
export async function eraseOrder(orderId: string, note: string): Promise<EraseReport | null> {
  const o = await getOrder(orderId);
  if (!o) return null;
  // An unpaid order's open checkout page is closed first, so nobody pays for a movie whose photos are gone.
  if (o.status === "checkout" && o.stripe.sessionId && process.env.STRIPE_SECRET_KEY) {
    await stripe()
      .checkout.sessions.expire(o.stripe.sessionId)
      .catch(() => undefined); // already expired or completed: the webhook handles a completed one
  }
  const refs = orderRefs(o);
  const removedVersions = await eraseStored(refs.filter((r) => r.startsWith("b2:")), `orders/${o.id}/`);
  const providerCopies = refs.filter((r) => !r.startsWith("b2:")).length;
  const at = new Date().toISOString();
  await updateOrder(orderId, (cur) => ({
    ...cur,
    childName: "",
    age: null,
    relationship: "",
    email: "",
    photoRefs: [],
    avatarRef: "",
    sceneRefs: [],
    previewRefs: [],
    stripe: { ...cur.stripe, sessionId: "", sessionUrl: "", expiresAt: 0 },
    production: cur.production
      ? {
          ...cur.production,
          shots: cur.production.shots.map((s) => ({
            ...s,
            still: "",
            text: "",
            paint: s.paint ? { ...s.paint, ref: "", status: s.paint.status === "done" ? "done" : "manual" } : s.paint,
            clip: { ...s.clip, ref: "", status: s.clip.status === "done" ? "done" : "manual" },
            line: { ...s.line, ref: "", status: s.line.status === "done" ? "done" : "manual" },
          })),
          master: { ...cur.production.master, ref: "", status: cur.production.master.status === "done" ? "done" : "manual" },
        }
      : null,
    outbox: cur.outbox.map((m) => ({ ...m, mail: null, status: m.status === "sent" ? "sent" : "failed", lastError: m.status === "sent" ? m.lastError : "erased" })),
    delivery: cur.delivery ? { ...cur.delivery, revokedAt: cur.delivery.revokedAt ?? at } : null,
    erasedAt: at,
    history: [...cur.history, { at, status: cur.status, note: `data erased${note ? `: ${note}` : ""} (${removedVersions} stored versions removed, ${providerCopies} provider copies expire within 30 days)` }],
  }));
  await kv().del(DRAFT(o.draftId, o.offer));
  if (o.delivery?.token) await kv().del(TOKEN(o.delivery.token));
  return { removedVersions, providerCopies, at };
}

/**
 * A family deletes its preview (before or without ordering). The browser sends the references it holds; only
 * preview and photo files are accepted (their random names are the proof of ownership), never order files.
 */
export async function erasePreview(refs: unknown[]): Promise<EraseReport> {
  const ok = refs.filter((r): r is string => isRef(r) && !isOrderRef(r)).slice(0, 40);
  const removedVersions = await eraseStored(ok.filter((r) => r.startsWith("b2:")));
  return { removedVersions, providerCopies: ok.filter((r) => !r.startsWith("b2:")).length, at: new Date().toISOString() };
}

/** Creates (or returns) the family's private link to an approved movie. */
export async function deliveryLink(orderId: string): Promise<string | null> {
  const o = await getOrder(orderId);
  if (!o || o.erasedAt || !["ready", "delivered"].includes(o.status) || o.production?.master.status !== "done") return null;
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
  const ref = o.production?.master.status === "done" ? o.production.master.ref : "";
  return ref ? { order: o, ref } : null;
}
