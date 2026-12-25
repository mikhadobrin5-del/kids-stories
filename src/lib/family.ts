import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { creditFor, isExpired, remaining } from "@/lib/credits";
import { kv } from "@/lib/kv";
import { emailHash, familyOrders } from "@/lib/lookup";
import { type Order, orderNumber } from "@/lib/orders";
import { toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { cookie } from "@/lib/studio";

// "My movies": everything one family bought, in one place. A family is an email address with a paid order. There are
// no passwords: the address gets a private link by email (never the page), and opening it signs this browser in.
// - The link works once and for a day. It opens a page with a button, so a mail scanner that follows it uses up nothing.
// - Only hashes are stored: of the link, of the session and of the address. The email itself stays in the orders.
// - What the page shows is read from the orders each time, so an erased or refunded order is gone from it at once.

export const FAMILY_COOKIE = "tmm_family";
const LINK_TTL = 24 * 3600;
export const SESSION_TTL = 30 * 24 * 3600;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const LINK = (token: string) => `family-link:${sha(token)}`;
const SESSION = (token: string) => `family-session:${sha(token)}`;
const newToken = () => randomBytes(24).toString("base64url");

/** A one-time sign-in token for this address. It goes only into an email to that same address. */
export async function familyLink(email: string): Promise<string> {
  const token = newToken();
  await kv().set(LINK(token), emailHash(email), { ttlSeconds: LINK_TTL });
  return token;
}

/** Trades a link for a session (the cookie's value), or null when the link is unknown, used or expired. */
export async function openFamily(link: string): Promise<string | null> {
  if (!TOKEN.test(link)) return null;
  const family = await kv().get(LINK(link));
  // Taken by whoever deletes it: of two openings at the same moment, one gets the session.
  if (!family || !(await kv().cas(LINK(link), family, null))) return null;
  const session = newToken();
  await kv().set(SESSION(session), family, { ttlSeconds: SESSION_TTL });
  return session;
}

/** The family signed in on this browser (its address's hash), or null. */
export async function familyOf(request: Request): Promise<string | null> {
  const session = cookie(request, FAMILY_COOKIE);
  return TOKEN.test(session) ? kv().get(SESSION(session)) : null;
}

export async function leaveFamily(request: Request): Promise<void> {
  const session = cookie(request, FAMILY_COOKIE);
  if (TOKEN.test(session)) await kv().del(SESSION(session));
}

export const familyCookie = (value: string, maxAge: number) =>
  `${FAMILY_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;

export type FamilyItem = {
  number: string;
  kind: "movie" | "gift";
  title: string;
  child: string;
  at: string;
  /** Where a movie is on its way to the family. */
  stage: "making" | "ready";
  watch: string;
  status: string;
  /** The movie's pictures: to look at, and to save. Signed for a short time. */
  pictures: { url: string; save: string }[];
  /** A pack's code with movies left, or a gift's card. */
  code: { value: string; left: number } | null;
  card: string;
};

const PICTURE_SECONDS = 3600;

async function item(o: Order): Promise<FamilyItem> {
  const gift = o.offer === "gift";
  const live = o.status === "delivered" && o.delivery && !o.delivery.revokedAt ? o.delivery.token : "";
  // The movie's own frames once it is delivered (scenes may have been repainted for it), the preview's until then.
  const frames = live ? (o.production?.shots ?? []).map((s) => s.still) : o.sceneRefs;
  const pictures = await Promise.all(
    [...new Set(frames.filter(Boolean))].map(async (ref, i) => ({
      url: await toUrl(ref, PICTURE_SECONDS),
      save: await toUrl(ref, PICTURE_SECONDS, `movie-picture-${i + 1}.jpg`),
    })),
  );
  const credit = !gift && o.credit?.code ? await creditFor(o.credit.code) : null;
  const left = credit && !credit.revokedAt && !isExpired(credit) ? remaining(credit) : 0;
  return {
    number: orderNumber(o.id),
    kind: gift ? "gift" : "movie",
    title: gift ? "Movie gift" : (getStory(o.story)?.title ?? "Your movie"),
    child: gift ? (o.gift?.to ?? "") : o.childName,
    at: o.paidAt ?? o.createdAt,
    stage: live ? "ready" : "making",
    watch: live ? `/watch?t=${live}` : "",
    status: `/success?order=${o.id}`,
    pictures,
    code: left ? { value: o.credit!.code, left } : null,
    card: gift && o.credit?.manage ? `/gift/card?k=${o.credit.manage}` : "",
  };
}

/** Everything this family bought, newest first. */
export async function familyItems(family: string): Promise<FamilyItem[]> {
  return Promise.all((await familyOrders(family)).map(item));
}
