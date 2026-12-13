// A real movie sample for the landing page (audit task 09): a short excerpt of a paid-quality movie, published only
// with the family's written permission. The owner sets these in Vercel; until then the page shows no sample.
// Captions are a WebVTT file: the sample starts muted, and sound comes on only when the visitor taps.

const https = (v: string | undefined) => (v && /^https:\/\/[^\s"'<>]+$/.test(v) ? v : "");

export type Sample = { video: string; poster: string; captions: string };

export function sample(env: NodeJS.ProcessEnv = process.env): Sample | null {
  const video = https(env.NEXT_PUBLIC_SAMPLE_VIDEO_URL);
  return video ? { video, poster: https(env.NEXT_PUBLIC_SAMPLE_POSTER_URL), captions: https(env.NEXT_PUBLIC_SAMPLE_CAPTIONS_URL) } : null;
}
