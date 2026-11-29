import { falClient } from "@/lib/ai";

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// Receives the (already downscaled) child photo and stores it privately at fal.
// The returned URL is unguessable; it is only passed to the image model and to the order.
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const file = form?.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "No photo received." }, { status: 400 });
  if (!TYPES.has(file.type)) return Response.json({ error: "Please use a JPG, PNG or WebP photo." }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "Photo is too large (max 8 MB)." }, { status: 400 });

  try {
    // Auto-expire the original photo: long enough to produce the movie and handle corrections.
    const url = await falClient().storage.upload(file, { lifecycle: { expiresIn: "30d" } });
    return Response.json({ url });
  } catch (e) {
    console.error("upload failed", e);
    return Response.json({ error: "Upload failed. Please try again." }, { status: 502 });
  }
}
