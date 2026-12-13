import "server-only";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { falClient, isFalUrl } from "@/lib/ai";

// Asset references passed between browser and server:
//   "b2:<key>"  — a private object in our Backblaze B2 bucket (preferred)
//   https://…fal.media/… — fal storage, used only when B2 is not configured
// The browser never gets B2 credentials; it gets short-lived signed URLs for display.

const KEY = /^(photos|previews)\/[0-9a-f-]{16,64}\.(jpg|png|webp|mp4|mp3)$/;
// A paid order's files. Never accepted from a browser (isRef rejects them): only the server makes and reads them.
const ORDER_KEY = /^orders\/ord_[0-9a-f]{20}\/[a-z0-9-]{1,60}\.(jpg|png|webp|mp4|mp3)$/;
export const isOrderRef = (ref: unknown): ref is string => typeof ref === "string" && ref.startsWith("b2:") && ORDER_KEY.test(ref.slice(3));

let s3: S3Client | null = null;
function b2(): { client: S3Client; bucket: string } | null {
  const { B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT } = process.env;
  if (!B2_KEY_ID || !B2_APPLICATION_KEY || !B2_BUCKET || !B2_ENDPOINT) return null;
  const host = B2_ENDPOINT.replace(/^https?:\/\//, "");
  s3 ??= new S3Client({
    endpoint: `https://${host}`,
    region: host.split(".")[1] ?? "us-east-005", // s3.<region>.backblazeb2.com
    credentials: { accessKeyId: B2_KEY_ID, secretAccessKey: B2_APPLICATION_KEY },
    forcePathStyle: true,
  });
  return { client: s3, bucket: B2_BUCKET };
}

export function isRef(ref: unknown): ref is string {
  if (typeof ref !== "string" || ref.length > 450) return false;
  if (ref.startsWith("b2:")) return KEY.test(ref.slice(3));
  return isFalUrl(ref);
}

export const MAX_PHOTOS = 4;

/** Reads { photoRefs: [...] } (1–4 photos of the same child) or the older { photoRef }. */
export function readPhotoRefs(body: { photoRefs?: unknown; photoRef?: unknown } | null): string[] | null {
  const refs: unknown[] = Array.isArray(body?.photoRefs) ? body.photoRefs : body?.photoRef ? [body.photoRef] : [];
  if (refs.length < 1 || refs.length > MAX_PHOTOS || !refs.every(isRef)) return null;
  return refs as string[];
}

const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mp3: "audio/mpeg" };

async function put(key: string, body: Uint8Array, contentType: string): Promise<string> {
  const store = b2()!;
  await store.client.send(new PutObjectCommand({ Bucket: store.bucket, Key: key, Body: body, ContentType: contentType }));
  return `b2:${key}`;
}

/** Store the child's original photo. Lives under photos/ (auto-deleted by the bucket lifecycle rule). */
export async function storePhoto(file: File): Promise<string> {
  if (!b2()) return falClient().storage.upload(file, { lifecycle: { expiresIn: "30d" } });
  return put(`photos/${crypto.randomUUID()}.jpg`, new Uint8Array(await file.arrayBuffer()), "image/jpeg");
}

/** Copy a finished fal result into our bucket under previews/, keyed by the job id (idempotent). */
export async function storeResult(falUrl: string, jobId: string, ext: "jpg" | "png" | "webp" | "mp4" | "mp3"): Promise<string> {
  if (!b2()) return falUrl;
  const r = await fetch(falUrl);
  if (!r.ok) throw new Error(`fetch result failed: ${r.status}`);
  return put(`previews/${jobId}.${ext}`, new Uint8Array(await r.arrayBuffer()), TYPES[ext]);
}

/** True when private storage (B2) is configured. Without it, results stay at fal (30 days, public by URL). */
export const privateStorage = () => b2() !== null;

/**
 * Keep a paid order's file under orders/<order id>/ (kept for the movie's lifetime, removed by an erase).
 * Without B2 the provider's URL is returned as it is.
 */
export async function keepOrderFile(orderId: string, name: string, url: string, ext: "jpg" | "png" | "webp" | "mp4" | "mp3"): Promise<string> {
  if (!b2()) return url;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch result failed: ${r.status}`);
  const key = `orders/${orderId}/${name}.${ext}`;
  if (!ORDER_KEY.test(key)) throw new Error(`bad order file name: ${key}`);
  return put(key, new Uint8Array(await r.arrayBuffer()), TYPES[ext]);
}

/** A URL that fal (or a browser, or an email) can fetch. B2 objects get a signed URL. */
export async function toUrl(ref: string, seconds = 3600): Promise<string> {
  if (!ref.startsWith("b2:")) return ref;
  const store = b2();
  if (!store) throw new Error("B2 is not configured");
  return getSignedUrl(store.client, new GetObjectCommand({ Bucket: store.bucket, Key: ref.slice(3) }), {
    expiresIn: Math.min(seconds, 7 * 24 * 3600),
  });
}

export function extFromUrl(url: string, fallback: "jpg" | "mp4"): "jpg" | "png" | "webp" | "mp4" {
  const m = /\.(jpg|jpeg|png|webp|mp4)(?:$|\?)/i.exec(new URL(url).pathname);
  const e = m?.[1].toLowerCase();
  return e === "jpeg" ? "jpg" : ((e as "jpg" | "png" | "webp" | "mp4") ?? fallback);
}
