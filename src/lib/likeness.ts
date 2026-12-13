import "server-only";
import sharp from "sharp";
import { CHECK_MODEL, FACE_CHECK_PROMPT, IMAGE_MODEL, ageLine, falClient, firstImageUrl, parseFaceScore } from "@/lib/ai";

// Ways to make the child in a painted scene look more like the real child.
// Used by the likeness lab (/lab) to compare them before one goes into the preview pipeline.

export type Box = { x: number; y: number; w: number; h: number }; // pixels in the scene image

const BOX_PROMPT =
  "Find the face of the young child who is the main character of this image. " +
  'Answer with JSON only: {"box_2d": [ymin, xmin, ymax, xmax]} with coordinates from 0 to 1000, ' +
  "covering the whole face from the hairline to the chin and ear to ear. If there is no visible child face, answer {\"box_2d\": null}.";

async function fetchBytes(url: string): Promise<Buffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch failed: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function upload(bytes: Buffer): Promise<string> {
  const blob = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
  return falClient().storage.upload(blob, { lifecycle: { expiresIn: "30d" } });
}

/** The child's face in the image, found by the same vision model as the face check (about $0.002). */
export async function findFace(imageUrl: string, width: number, height: number): Promise<Box | null> {
  const r = await falClient().subscribe(CHECK_MODEL, {
    input: {
      model: process.env.FAL_CHECK_LLM || "google/gemini-3.8-flash",
      prompt: BOX_PROMPT,
      image_urls: [imageUrl],
      temperature: 0,
      max_tokens: 2000,
      reasoning: true,
    },
  });
  const out = (r.data as { output?: string })?.output ?? "";
  const all = [...out.matchAll(/"box_2d"\s*:\s*\[\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\]/g)];
  const m = all.at(-1);
  if (!m) return null;
  const [y0, x0, y1, x1] = m.slice(1, 5).map(Number);
  if (!(x1 > x0 && y1 > y0)) return null;
  return {
    x: Math.round((x0 / 1000) * width),
    y: Math.round((y0 / 1000) * height),
    w: Math.round(((x1 - x0) / 1000) * width),
    h: Math.round(((y1 - y0) / 1000) * height),
  };
}

const REFINE_PROMPT = (photos: number, age: number | null) =>
  `Image 1 is a close-up crop from a live-action movie frame of a young child. ` +
  `${photos > 1 ? `Images 2 to ${photos + 1} are real photos` : "Image 2 is a real photo"} of that same child. ` +
  "Redraw ONLY the child's face in image 1 so the parents instantly recognise their own child from the photos: " +
  "the same face shape and width, eyes and eye colour, eyebrows, nose, mouth, teeth, ears, skin tone, freckles, hair colour and hairline. " +
  "Keep exactly the same head position, size, tilt and angle, the same gaze direction and expression, the same lighting, colours, grain and focus, " +
  "and leave everything around the face untouched (hair, hats, helmets, clothes, hands, background). " +
  "Same framing: do not zoom, crop, move or rotate anything. Do not beautify, do not enlarge the eyes, do not age the child. " +
  `${ageLine(age)}Photorealistic, matching the rest of the frame.`;

/**
 * Face pass: crop around the face, paint the face again at full resolution from the real photos,
 * then blend it back with a soft oval mask. Small faces in wide shots gain the most.
 */
export async function refineFace(opts: {
  sceneUrl: string;
  photoUrls: string[];
  age: number | null;
  model?: string;
}): Promise<{ url: string; box: Box; cropUrl: string; patchUrl: string }> {
  const scene = await fetchBytes(opts.sceneUrl);
  const meta = await sharp(scene).metadata();
  const W = meta.width ?? 0;
  const H = meta.height ?? 0;
  if (!W || !H) throw new Error("unreadable scene");
  const box = await findFace(opts.sceneUrl, W, H);
  if (!box) throw new Error("no face found");

  // A square around the face, 2.4× its size, kept inside the frame.
  const side = Math.min(W, H, Math.max(160, Math.round(Math.max(box.w, box.h) * 2.4)));
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const left = Math.round(Math.min(Math.max(cx - side / 2, 0), W - side));
  const top = Math.round(Math.min(Math.max(cy - side / 2, 0), H - side));

  const crop = await sharp(scene)
    .extract({ left, top, width: side, height: side })
    .resize(1024, 1024, { kernel: "lanczos3" })
    .jpeg({ quality: 95 })
    .toBuffer();
  const cropUrl = await upload(crop);

  const r = await falClient().subscribe(opts.model || IMAGE_MODEL, {
    input: {
      prompt: REFINE_PROMPT(opts.photoUrls.length, opts.age),
      image_urls: [cropUrl, ...opts.photoUrls],
      aspect_ratio: "1:1",
      num_images: 1,
      output_format: "jpeg",
    },
  });
  const patchUrl = firstImageUrl(r.data);
  if (!patchUrl) throw new Error("face pass returned no image");

  // Soft oval over the face (a little larger than the face box), blurred so the seam disappears.
  const fx = box.x - left + box.w / 2;
  const fy = box.y - top + box.h / 2;
  const mask = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}">` +
        `<rect width="100%" height="100%" fill="black"/>` +
        `<ellipse cx="${fx}" cy="${fy}" rx="${(box.w / 2) * 1.45}" ry="${(box.h / 2) * 1.4}" fill="white"/></svg>`,
    ),
  )
    .flatten({ background: "#000" })
    .blur(Math.max(2, side * 0.035))
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Two steps: sharp would otherwise drop the joined mask channel along with any alpha.
  const rgb = await sharp(await fetchBytes(patchUrl)).resize(side, side, { kernel: "lanczos3" }).removeAlpha().raw().toBuffer();
  const patch = await sharp(rgb, { raw: { width: side, height: side, channels: 3 } })
    .joinChannel(mask.data, { raw: { width: side, height: side, channels: 1 } })
    .png()
    .toBuffer();

  const out = await sharp(scene).composite([{ input: patch, left, top }]).jpeg({ quality: 92 }).toBuffer();
  return { url: await upload(out), box, cropUrl, patchUrl };
}

/** Face swap from a ready-made model (Easel on fal, $0.05): the face from the best close-up onto the scene. */
export const SWAP_MODEL = process.env.FAL_SWAP_MODEL || "easel-ai/advanced-face-swap";

export async function swapFace(opts: { sceneUrl: string; faceUrl: string; gender: "male" | "female" }): Promise<string> {
  const r = await falClient().subscribe(SWAP_MODEL, {
    input: {
      face_image_0: opts.faceUrl,
      gender_0: opts.gender,
      target_image: opts.sceneUrl,
      workflow_type: "target_hair",
      upscale: false,
    },
  });
  const url = firstImageUrl(r.data);
  if (!url) throw new Error("swap returned no image");
  return url;
}

/** Face-check score 0–10 of a painted image against the photos (the same judge as /api/preview/check). */
export async function scoreFace(photoUrls: string[], imageUrl: string): Promise<{ score: number | null; why: string }> {
  const r = await falClient().subscribe(CHECK_MODEL, {
    input: {
      model: process.env.FAL_CHECK_LLM || "google/gemini-3.8-flash",
      prompt: FACE_CHECK_PROMPT(photoUrls.length),
      image_urls: [...photoUrls, imageUrl],
      temperature: 0,
      max_tokens: 2000,
      reasoning: true,
    },
  });
  const out = (r.data as { output?: string })?.output ?? "";
  const why = [...out.matchAll(/"why"\s*:\s*"([^"]{0,200})/g)].at(-1)?.[1] ?? "";
  return { score: parseFaceScore(out), why };
}
