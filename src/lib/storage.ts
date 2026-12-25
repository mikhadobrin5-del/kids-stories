import "server-only";
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { falClient, isFalUrl } from "@/lib/ai";
import { faststart } from "@/lib/faststart";

// Asset references passed between browser and server:
//   "b2:<key>"  — a private object in our Backblaze B2 bucket (preferred)
//   https://…fal.media/… — fal storage, used only when B2 is not configured
// The browser never gets B2 credentials; it gets short-lived signed URLs for display.

const KEY = /^(photos|previews)\/[0-9a-f-]{16,64}\.(jpg|png|webp|mp4|mp3|wav)$/;
// A paid order's files. Never accepted from a browser (isRef rejects them): only the server makes and reads them.
const ORDER_KEY = /^orders\/ord_[0-9a-f]{20}\/[a-z0-9-]{1,60}\.(jpg|png|webp|mp4|mp3)$/;
// The site's own pictures and sample film (src/lib/site-files.ts). No lifecycle rule covers site/, so they stay.
const SITE_KEY = /^site\/[0-9a-f]{16}\.(jpg|png|webp|fast\.mp4|vtt)$/;
/** A fal request id, as preview jobs are named in the bucket. */
export const JOB_ID = /^[0-9a-f-]{16,64}$/;
export const isOrderRef = (ref: unknown): boolean => typeof ref === "string" && ref.startsWith("b2:") && ORDER_KEY.test(ref.slice(3));

let s3: S3Client | null = null;
function keys() {
  // Pasted by hand in Vercel: a space or a line break around a value must not break every upload.
  const [B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT] = ["B2_KEY_ID", "B2_APPLICATION_KEY", "B2_BUCKET", "B2_ENDPOINT"].map((k) => process.env[k]?.trim());
  return B2_KEY_ID && B2_APPLICATION_KEY && B2_BUCKET && B2_ENDPOINT ? { B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT } : null;
}

function b2(): { client: S3Client; bucket: string } | null {
  const set = keys();
  if (!set) return null;
  const { B2_KEY_ID, B2_APPLICATION_KEY, B2_BUCKET, B2_ENDPOINT } = set;
  for (const [name, v] of Object.entries({ B2_KEY_ID, B2_APPLICATION_KEY })) {
    // Says what is wrong with a mistyped key, never the key.
    if (!/^[\x21-\x7e]+$/.test(v)) throw new Error(`${name} has spaces or non-Latin characters inside (${v.length} characters): paste it again`);
  }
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

const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav", vtt: "text/vtt; charset=utf-8" };

async function put(key: string, body: Uint8Array, contentType: string): Promise<string> {
  const store = b2()!;
  const file = contentType === TYPES.mp4 ? faststart(body) : body; // every film we keep starts without waiting for its end
  await store.client.send(new PutObjectCommand({ Bucket: store.bucket, Key: key, Body: file, ContentType: contentType }));
  return `b2:${key}`;
}

/** Store the child's original photo. Lives under photos/ (auto-deleted by the bucket lifecycle rule). */
export async function storePhoto(file: File): Promise<string> {
  if (!b2()) return falClient().storage.upload(file, { lifecycle: { expiresIn: "30d" } });
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  return put(`photos/${crypto.randomUUID()}.${ext}`, new Uint8Array(await file.arrayBuffer()), TYPES[ext]);
}

/** Copy a finished fal result into our bucket under previews/, keyed by the job id (idempotent). */
export async function storeResult(falUrl: string, jobId: string, ext: "jpg" | "png" | "webp" | "mp4" | "mp3"): Promise<string> {
  if (!b2()) return falUrl;
  const r = await fetch(falUrl);
  if (!r.ok) throw new Error(`fetch result failed: ${r.status}`);
  return put(`previews/${jobId}.${ext}`, new Uint8Array(await r.arrayBuffer()), TYPES[ext]);
}

/**
 * Stores a preview file made on our side (task 13: the trailer's layers, its soundtrack and the finished MP4) as
 * previews/<id>.<ext>, so it is erasable by its id like a job's result. Without B2 it goes to fal storage (30 days).
 */
export async function storePreviewFile(id: string, ext: "jpg" | "png" | "wav" | "mp4", body: Uint8Array): Promise<string> {
  if (!JOB_ID.test(id)) throw new Error(`bad preview file id: ${id}`);
  if (!b2()) {
    return falClient().storage.upload(new Blob([body as BlobPart], { type: TYPES[ext] }), { lifecycle: { expiresIn: "30d" } });
  }
  return put(`previews/${id}.${ext}`, body, TYPES[ext]);
}

/** True when private storage (B2) is configured. Without it, results stay at fal (30 days, public by URL). */
export const privateStorage = () => keys() !== null;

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

/** One of the site's own files from our bucket (copied there from `source` the first time), as a b2 reference. */
export async function keepSiteFile(name: string, source: string): Promise<string> {
  const store = b2();
  const key = `site/${name.replace(/\.mp4$/, ".fast.mp4")}`; // "fast": copied after the index was moved to the front
  if (!store || !SITE_KEY.test(key)) throw new Error(`site file: ${store ? "bad name" : "B2 is not configured"}`);
  const there = await store.client.send(new HeadObjectCommand({ Bucket: store.bucket, Key: key })).then(
    () => true,
    (e: { name?: string; $metadata?: { httpStatusCode?: number } }) => {
      if (e.name === "NotFound" || e.$metadata?.httpStatusCode === 404) return false;
      throw e;
    },
  );
  if (there) return `b2:${key}`;
  const r = await fetch(source);
  if (!r.ok) throw new Error(`fetch site file failed: ${r.status}`);
  return put(key, new Uint8Array(await r.arrayBuffer()), TYPES[name.split(".").pop()!]);
}

/** A URL that fal (or a browser, or an email) can fetch. B2 objects get a signed URL (optionally as a download). */
export async function toUrl(ref: string, seconds = 3600, downloadAs?: string): Promise<string> {
  if (!ref.startsWith("b2:")) return ref;
  const store = b2();
  if (!store) throw new Error("B2 is not configured");
  const disposition = downloadAs ? `attachment; filename="${downloadAs.replace(/[^\w. -]/g, "")}"` : undefined;
  return getSignedUrl(store.client, new GetObjectCommand({ Bucket: store.bucket, Key: ref.slice(3), ResponseContentDisposition: disposition }), {
    expiresIn: Math.min(seconds, 7 * 24 * 3600),
  });
}

/**
 * Copies a file into a paid order's folder (orders/<order id>/<name>.<ext>), so it outlives the 31-day preview
 * lifecycle and is removed with the order. Inside B2 it is a server-side copy. Without B2 the reference is kept.
 */
export async function copyIntoOrder(orderId: string, name: string, ref: string, fallback: "jpg" | "mp3" = "jpg"): Promise<string> {
  const store = b2();
  if (!store || isOrderRef(ref)) return ref;
  const ext = ref.startsWith("b2:") ? (ref.split(".").pop() as "jpg") : extFromUrl(ref, fallback);
  if (!ref.startsWith("b2:")) return keepOrderFile(orderId, name, ref, ext);
  const key = `orders/${orderId}/${name}.${ext}`;
  if (!ORDER_KEY.test(key)) throw new Error(`bad order file name: ${key}`);
  await store.client.send(new CopyObjectCommand({ Bucket: store.bucket, Key: key, CopySource: `${store.bucket}/${ref.slice(3)}` }));
  return `b2:${key}`;
}

/** Keys we may erase: a single preview, photo or order file, or a whole order folder (prefix). */
const ERASABLE_PREFIX = /^orders\/ord_[0-9a-f]{20}\/$/;

/**
 * Removes files for good: every stored version and delete marker (B2 keeps old versions unless they are removed
 * by version id). Takes b2 references and/or an order folder prefix. Returns how many versions were removed.
 */
export async function eraseStored(refs: string[], prefix?: string, jobIds: string[] = []): Promise<number> {
  const store = b2();
  if (!store) return 0;
  const targets: { prefix: string; exact: boolean }[] = refs
    .filter((r) => r.startsWith("b2:") && (KEY.test(r.slice(3)) || ORDER_KEY.test(r.slice(3))))
    .map((r) => ({ prefix: r.slice(3), exact: true }));
  if (prefix) {
    if (!ERASABLE_PREFIX.test(prefix)) throw new Error(`refusing to erase ${prefix}`);
    targets.push({ prefix, exact: false });
  }
  // A preview job's result is stored as previews/<job id>.<ext> (storeResult): erasable by its job id alone, even
  // before the browser has learnt the reference.
  for (const id of jobIds) {
    if (!JOB_ID.test(id)) throw new Error(`refusing to erase job ${id}`);
    targets.push({ prefix: `previews/${id}.`, exact: false });
  }
  let removed = 0;
  for (const t of targets) {
    let KeyMarker: string | undefined;
    let VersionIdMarker: string | undefined;
    do {
      const r = await store.client.send(new ListObjectVersionsCommand({ Bucket: store.bucket, Prefix: t.prefix, KeyMarker, VersionIdMarker }));
      const all = [...(r.Versions ?? []), ...(r.DeleteMarkers ?? [])].filter((v) => v.Key && (!t.exact || v.Key === t.prefix));
      for (const v of all) {
        await store.client.send(new DeleteObjectCommand({ Bucket: store.bucket, Key: v.Key, VersionId: v.VersionId }));
        removed++;
      }
      KeyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
      VersionIdMarker = r.IsTruncated ? r.NextVersionIdMarker : undefined;
    } while (KeyMarker);
  }
  return removed;
}

export function extFromUrl(url: string, fallback: "jpg" | "mp4" | "mp3"): "jpg" | "png" | "webp" | "mp4" | "mp3" {
  const m = /\.(jpg|jpeg|png|webp|mp4|mp3)(?:$|\?)/i.exec(new URL(url).pathname);
  const e = m?.[1].toLowerCase();
  return e === "jpeg" ? "jpg" : ((e as "jpg" | "png" | "webp" | "mp4" | "mp3") ?? fallback);
}
