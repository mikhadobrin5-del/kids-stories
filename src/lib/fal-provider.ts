import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { IMAGE_MODEL, VIDEO_MODEL, VOICE_MODEL, falClient, firstAudioUrl, firstImageUrl, firstVideoUrl } from "@/lib/ai";
import { fitMusic } from "@/lib/music-fit";
import type { JobKind, MediaInfo, Provider } from "@/lib/production";
import { eraseStored, keepOrderFile, toUrl } from "@/lib/storage";

// The production worker's link to fal and to our storage (see src/lib/production.ts).

export const COMPOSE_MODEL = process.env.FAL_COMPOSE_MODEL || "fal-ai/ffmpeg-api/compose";
export const METADATA_MODEL = "fal-ai/ffmpeg-api/metadata";
const MODEL: Record<JobKind, string> = { still: IMAGE_MODEL, clip: VIDEO_MODEL, line: VOICE_MODEL, master: COMPOSE_MODEL };

/** Signature for the webhook URL, so only fal (which got the URL from us) can nudge the worker for an order. */
function hookSig(orderId: string): string | null {
  const key = process.env.STUDIO_KEY?.trim();
  return key ? createHmac("sha256", key).update(`tmm-production-hook:${orderId}`).digest("base64url") : null;
}

export function hookUrl(orderId: string): string | undefined {
  const base = process.env.NEXT_PUBLIC_SITE_URL;
  const sig = hookSig(orderId);
  return base && sig ? `${base}/api/production/hook?order=${orderId}&sig=${sig}` : undefined;
}

export function hookValid(orderId: string, sig: string): boolean {
  const want = hookSig(orderId);
  if (!want) return false;
  const a = Buffer.from(want);
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function resultUrl(kind: JobKind, data: unknown): string | null {
  if (kind === "still") return firstImageUrl(data);
  if (kind === "clip") return firstVideoUrl(data);
  if (kind === "line") return firstAudioUrl(data);
  const v = (data as { video_url?: unknown }).video_url;
  if (typeof v === "string") return v;
  const nested = (v as { url?: unknown } | undefined)?.url;
  return typeof nested === "string" ? nested : null;
}

export function falProvider(orderId: string): Provider {
  return {
    async submit(kind, input, tags) {
      const r = await falClient().queue.submit(MODEL[kind], {
        input,
        // Results expire on fal after 30 days; the order keeps its own copies in private storage.
        storageSettings: { expiresIn: "30d" },
        tags,
        webhookUrl: hookUrl(orderId),
      });
      return r.request_id;
    },
    async check(kind, requestId) {
      const fal = falClient();
      const s = await fal.queue.status(MODEL[kind], { requestId });
      if (s.status !== "COMPLETED") return { state: "pending" };
      try {
        const r = await fal.queue.result(MODEL[kind], { requestId });
        const url = resultUrl(kind, r.data);
        return url ? { state: "done", url } : { state: "failed", error: "no file in the result", transient: false };
      } catch (e) {
        const status = (e as { status?: unknown }).status;
        const error = `${typeof status === "number" ? `${status} ` : ""}${(e as Error).message}`;
        // 4xx: the request itself was refused (e.g. content moderation); repeating it as it is won't help.
        return { state: "failed", error, transient: !(typeof status === "number" && status >= 400 && status < 500) };
      }
    },
    keep: (id, name, url, ext) => keepOrderFile(id, name, url, ext),
    discard: (ref) => eraseStored([ref]).then(() => undefined),
    url: (ref) => toUrl(ref, 6 * 3600),
    music: fitMusic,
    inspect: inspectMedia,
  };
}

/** What a media file is (container, codecs, length, size, frame rate), read by fal's ffmpeg metadata endpoint. */
export async function inspectMedia(url: string): Promise<MediaInfo> {
  const r = await falClient().subscribe(METADATA_MODEL, { input: { media_url: url } });
  const m = (r.data as { media?: Record<string, unknown> }).media ?? {};
  const res = (m.resolution ?? {}) as { width?: number; height?: number };
  const audio = m.audio as { codec?: string } | undefined;
  return {
    container: String(m.container ?? ""),
    codec: String(m.codec ?? ""),
    duration: Number(m.duration ?? 0),
    width: Number(res.width ?? 0),
    height: Number(res.height ?? 0),
    fps: Number(m.fps ?? 0),
    audioCodec: audio?.codec ? String(audio.codec) : null,
  };
}
