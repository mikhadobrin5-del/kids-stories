import "server-only";
import { fal } from "@fal-ai/client";

// Model is configurable so we can swap providers without code changes.
// Nano Banana 2.1 (Oct 2026): about $0.04 per 1K image, half of Nano Banana 2, and better at keeping a person's identity.
export const IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || "google/nano-banana-2.1/edit";

// Every fal call carries these: generated files expire after 30 days on fal's side too (our policy deletes
// previews within 31 days), and tags let fal's usage dashboard show what each kind of call costs.
// Tags never carry a child's details.
export function falRun(kind: string, pot: "free" | "studio") {
  return {
    storageSettings: { expiresIn: "30d" as const },
    tags: { kind, pot, env: process.env.VERCEL_ENV ?? "local" },
  };
}

let configured = false;
export function falClient() {
  if (!process.env.FAL_KEY) throw new Error("FAL_KEY is not set");
  if (!configured) {
    fal.config({ credentials: process.env.FAL_KEY });
    configured = true;
  }
  return fal;
}

// "real" = looks like a real photo of the child (default; best likeness). "toon" = 3D animated-film look.
export type Look = "real" | "toon";
export const parseLook = (v: unknown): Look => (v === "toon" ? "toon" : "real");

const IDENTITY =
  "Preserve this exact child's identity so the family instantly recognizes them: same face shape and proportions, " +
  "same eye shape and the SAME EYE COLOUR as in the photos, same eyebrows, nose, lips, smile, teeth and ears, " +
  "same skin tone, freckles and birthmarks, same hair colour, hair length, texture and hairstyle, same apparent age and build. " +
  "Do not beautify or idealize, do not enlarge the eyes, do not change the eye colour or hair, do not age the child up or down. " +
  // A wide-open laugh or any face the photos don't show makes the model invent a new face.
  "Keep the child's expression close to the photos: a natural, gentle smile; no wide-open laughing or shouting mouth, no grimaces.";

const STYLE: Record<Look, string> = {
  real:
    "Photorealistic cinematic still from a live-action family adventure film: real skin texture, natural proportions, " +
    "warm soft film lighting, gentle depth of field, rich colours. It must look like a real photo of this same child, " +
    "not a cartoon, not 3D animation, not a painting.",
  toon:
    "High-end 3D animated feature film look, but keep the child's real facial proportions and features instead of generic " +
    "cartoon features (no oversized eyes, real eye colour, real face shape), soft warm lighting, rich colours.",
};

const CLEAN = "Family-friendly. No text, no logos, no watermarks, no other people unless described.";

/** The child's age in years, in half-year steps (0.5 = under one). Anything else counts as unknown. */
export function parseAge(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0.5 && n <= 14 ? Math.round(n * 2) / 2 : null;
}

const ageLabel = (age: number) => (age < 1 ? "under one year" : `${Math.floor(age)}${age % 1 ? " and a half" : ""} year${age === 1 ? "" : "s"}`);

// Without an age, models drift to a generic 4-5-year-old, especially in scenes where the child does
// something. Spelling out the age and toddler proportions keeps little ones little.
export function ageLine(age: number | null): string {
  if (age === null) return "";
  const body =
    age < 1
      ? "baby proportions: a big round head, chubby cheeks, tiny hands, baby-sized body"
      : age < 4
        ? "toddler proportions: a large head for the body, short arms and legs, chubby cheeks, a small nose, baby teeth, toddler height"
        : "the height and proportions of a child of exactly this age";
  return `The child is ${ageLabel(age)} old and must look exactly ${ageLabel(age)} old, never older: keep ${body}. `;
}

const photosLabel = (n: number) =>
  n > 1
    ? `These ${n} photos all show the same real child: take the face from the close-ups, and their height and build from any full-length photo.`
    : "This photo shows a real child.";

export function avatarPrompt(look: Look, photos: number, age: number | null = null): string {
  return (
    `${photosLabel(photos)} Create the hero portrait for their personalized movie: full body, standing, relaxed natural smile, ` +
    "a simple colourful everyday outfit, plain soft light background. " +
    `${ageLine(age)}${IDENTITY} ${STYLE[look]} ${CLEAN}`
  );
}

const FRAMING =
  "The hero is clearly visible, large enough in the frame to recognize, with the face turned toward the camera. " +
  // Parent ratings (Dec 2026): frames with a calm face toward the camera were recognised; big grins, raised arms,
  // turned heads and coloured light on the face were not.
  "Frame the hero in a medium shot (waist or knees up), face sharp, fully visible and in soft natural light: nothing covers, shadows or tints the face. " +
  "Calm, natural expression; if the scene is joyful, show it with the world around the hero, not with a big open-mouthed grin. ";

export function scenePrompt(scene: string, outfit: string, look: Look, photos: number, age: number | null = null): string {
  const real = photos > 1 ? `Images 2 to ${photos + 1} are real photos` : "Image 2 is a real photo";
  return (
    "Image 1 is the hero's approved movie portrait (use it for the face, hair and overall look, but NOT for the clothes). " +
    `${real} of the same child: match the face to the real photo${photos > 1 ? "s" : ""} exactly. ` +
    `Render one wide cinematic frame from their movie: ${scene}. ` +
    `In this movie the hero always wears ${outfit}. Do not reuse the clothes from the portrait or the photos. ` +
    `${FRAMING}${ageLine(age)}${IDENTITY} ${STYLE[look]} ${CLEAN}`
  );
}

// The hero sheet: four portraits a parent approves once. Later frames are painted from them alone, so a family's
// photos can be deleted and the hero still comes back the same.
export const SHEET_POSES = [
  { key: "front", view: "head and shoulders, facing the camera straight on, calm neutral expression" },
  { key: "turned", view: "head and shoulders, head turned about 45 degrees to the side, both eyes visible, calm expression" },
  { key: "smile", view: "head and shoulders, facing the camera, gentle natural smile" },
  { key: "full", view: "full body from head to feet, standing straight, facing the camera, arms relaxed" },
] as const;

/** One portrait of the sheet, painted from the real photos (images 1..n) and the approved portrait (the last image). */
export function sheetPrompt(view: string, look: Look, photos: number, age: number | null = null): string {
  return (
    `${photosLabel(photos)} ` +
    "The LAST image is the hero's approved movie portrait. Paint one reference portrait of this same child for a character sheet: " +
    `${view}. Plain white T-shirt, plain light grey background, soft even daylight, nothing covering the face. ` +
    `Match the face, hair colour and hairstyle to the real photos exactly. ${ageLine(age)}${IDENTITY} ${STYLE[look]} ${CLEAN}`
  );
}

/** A movie frame painted from the approved sheet only (images 1..n): no photos needed. */
export function sheetScenePrompt(scene: string, outfit: string, look: Look, portraits: number, age: number | null = null): string {
  return (
    `Images 1 to ${portraits} are the hero's approved reference portraits: the same child from the front, turned, smiling and full height. ` +
    "Match the face, hair and build to them exactly, but do NOT reuse their clothes or background. " +
    `Render one wide cinematic frame from their movie: ${scene}. ` +
    `In this movie the hero always wears ${outfit}. ` +
    `${FRAMING}${ageLine(age)}${IDENTITY} ${STYLE[look]} ${CLEAN}`
  );
}

// The story's poster on the site: one vertical frame of the hero in the story's world.
export function posterPrompt(scene: string, outfit: string, look: Look, photos: number, age: number | null = null): string {
  const real = photos > 1 ? `Images 2 to ${photos + 1} are real photos` : "Image 2 is a real photo";
  return (
    "Image 1 is the hero's approved movie portrait (use it for the face, hair and overall look, but NOT for the clothes). " +
    `${real} of the same child: match the face to the real photo${photos > 1 ? "s" : ""} exactly. ` +
    `Render the vertical poster image for their movie: ${scene}. ` +
    `The hero wears ${outfit}. Do not reuse the clothes from the portrait or the photos. ` +
    "The hero is the clear centre of the poster, seen from the knees up, face turned to the camera with a happy smile; " +
    "the world around them is rich and magical. No text, no title, no letters. " +
    `${ageLine(age)}${IDENTITY} ${STYLE[look]} ${CLEAN}`
  );
}

// Face check for painted scenes: a vision model compares the frame with the real photos.
export const CHECK_MODEL = process.env.FAL_CHECK_MODEL || "openrouter/router/vision";
/** Scenes scoring below this are repainted once before the family sees them. */
const FACE_PASS = 6;
export const facePasses = (score: number | null) => score === null || score >= FACE_PASS;

export const FACE_CHECK_PROMPT = (photos: number) =>
  `The first ${photos > 1 ? `${photos} images are real photos` : "image is a real photo"} of one young child. ` +
  "The LAST image is a frame from an AI-painted movie that is meant to star this same child; the clothes, setting, lighting and pose are meant to differ. " +
  "Judge only the child's face and head: would the parents instantly recognise their own child in the last image? " +
  "Compare face shape and width, eyes and eye colour, eyebrows, nose, mouth and teeth, ears, hair colour, hairline and hairstyle, and apparent age. " +
  "Score from 0 to 10: 10 = unmistakably the same child, 7 = clearly the same child, 5 = could be a sibling, 3 = a different child who looks similar, 0 = a different child. " +
  'Answer with JSON only, like {"score": 7, "why": "nose and hair match, face a bit wider"}.';

/** The last {"score": n} in the answer (any reasoning comes before the final JSON). */
export function parseFaceScore(text: string): number | null {
  const all = [...text.matchAll(/"score"\s*:\s*(\d+(?:\.\d+)?)/g)];
  const m = all.at(-1) ?? /\b(\d+(?:\.\d+)?)\s*\/\s*10\b/.exec(text);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 10 ? n : null;
}

// Narration and music for the studio cut (both ElevenLabs on fal).
// TTS: $0.10 per 1,000 characters (a whole film is ~600). Music: $0.60 per minute, composed once per story.
export const VOICE_MODEL = process.env.FAL_VOICE_MODEL || "fal-ai/elevenlabs/tts/multilingual-v2";
export const MUSIC_MODEL = process.env.FAL_MUSIC_MODEL || "elevenlabs/music/v2.5";

export function firstAudioUrl(data: unknown): string | null {
  const d = data as { audio?: { url?: string } };
  return d?.audio?.url ?? null;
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

export function clipPrompt(scene: string, look: Look = "real", age: number | null = null): string {
  return (
    `Gentle cinematic camera push-in. ${scene}. The hero moves naturally, smiles and looks around with wonder; ` +
    "soft ambient motion in the background. Keep the hero's face exactly the same throughout. " +
    (age !== null ? `The hero is ${ageLabel(age)} old: keep their age, size and proportions; they must not grow older. ` : "") +
    (look === "real" ? "Live-action family film look." : "3D animated family film look.")
  );
}

/**
 * The movie's last shot (task 12): the final scene settles while the dedication is read. Calm on purpose: no waving,
 * grins or turned heads, the moments where the face drifts most (likeness test, Dec 2026).
 */
export function outroClipPrompt(scene: string, look: Look = "real", age: number | null = null): string {
  return (
    `Slow, gentle cinematic camera pull-back. ${scene}. The story settles into a calm, warm ending: the hero stays ` +
    "still and looks softly toward the camera with a calm, gentle expression; only soft ambient motion around them. " +
    "Keep the hero's face exactly the same throughout. " +
    (age !== null ? `The hero is ${ageLabel(age)} old: keep their age, size and proportions; they must not grow older. ` : "") +
    (look === "real" ? "Live-action family film look." : "3D animated family film look.")
  );
}

export function firstVideoUrl(data: unknown): string | null {
  const d = data as { video?: { url?: string } };
  return d?.video?.url ?? null;
}
