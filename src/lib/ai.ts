import "server-only";
import { fal } from "@fal-ai/client";

// Model is configurable so we can swap providers without code changes.
export const IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || "fal-ai/nano-banana-2/edit";

let configured = false;
export function falClient() {
  if (!process.env.FAL_KEY) throw new Error("FAL_KEY is not set");
  if (!configured) {
    fal.config({ credentials: process.env.FAL_KEY });
    configured = true;
  }
  return fal;
}

const STYLE =
  "Stylized 3D feature-animation look, soft warm lighting, expressive friendly eyes, rich colours, family-friendly. " +
  "No text, no logos, no watermarks.";

const LIKENESS =
  "Keep the child's real likeness so the family instantly recognizes them: same face shape, eye shape and colour, " +
  "eyebrows, nose, skin tone, hair colour, hair length and hairstyle, and apparent age.";

export function avatarPrompt(): string {
  return (
    "Turn the child in this photo into the hero character of an animated family movie. " +
    LIKENESS +
    " Full body, standing, gentle smile, simple colourful everyday outfit, plain light background. " +
    STYLE
  );
}

export function scenePrompt(scene: string): string {
  return (
    "Using the character in the reference image as the hero (keep exactly the same face, hair, skin tone and age), " +
    `render one cinematic frame from an animated family movie: ${scene}. ` +
    "The hero is clearly visible and their face is turned toward the camera. " +
    STYLE
  );
}

/** Pull the first image URL out of a fal result, whatever the exact model. */
export function firstImageUrl(data: unknown): string | null {
  const d = data as { images?: { url?: string }[]; image?: { url?: string } };
  return d?.images?.[0]?.url ?? d?.image?.url ?? null;
}

/** Only accept image URLs that fal itself served, so callers can't make us process arbitrary hosts. */
export function isFalUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname.endsWith(".fal.media") || u.hostname.endsWith(".fal.ai") || u.hostname === "fal.media");
  } catch {
    return false;
  }
}

// Image-to-video for the short animated clip (5 s). Also swappable via env.
export const VIDEO_MODEL = process.env.FAL_VIDEO_MODEL || "fal-ai/kling-video/v2.5-turbo/standard/image-to-video";

export function clipPrompt(scene: string): string {
  return (
    `Gentle cinematic camera push-in. ${scene}. The hero moves naturally, smiles and looks around with wonder; ` +
    "soft ambient motion in the background. Keep the hero's face consistent. Animated family movie style."
  );
}

export function firstVideoUrl(data: unknown): string | null {
  const d = data as { video?: { url?: string } };
  return d?.video?.url ?? null;
}
