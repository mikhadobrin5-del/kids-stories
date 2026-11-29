import { guard } from "@/lib/guard";
import { storePhoto } from "@/lib/storage";

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// Receives the (already downscaled) child photo and stores it privately
// (Backblaze B2 photos/, auto-deleted by the bucket lifecycle rule; fal storage as a fallback).
export async function POST(request: Request) {
  const refused = guard(request, "upload");
  if (refused) return refused;
  const form = await request.formData().catch(() => null);
  const file = form?.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "No photo received." }, { status: 400 });
  if (!TYPES.has(file.type)) return Response.json({ error: "Please use a JPG, PNG or WebP photo." }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "Photo is too large (max 8 MB)." }, { status: 400 });

  try {
    return Response.json({ ref: await storePhoto(file) });
  } catch (e) {
    console.error("upload failed", e);
    return Response.json({ error: "Upload failed. Please try again." }, { status: 502 });
  }
}
