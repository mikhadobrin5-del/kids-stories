import { deviceOf, trackUpload } from "@/lib/analytics";
import { guard } from "@/lib/guard";
import { stripMetadata } from "@/lib/image-meta";
import { storePhoto } from "@/lib/storage";

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

// Receives the (already downscaled) child photo and stores it privately
// (Backblaze B2 photos/, auto-deleted by the bucket lifecycle rule; fal storage as a fallback).
// Task 10: the file must really be a JPEG, PNG or WebP (by its bytes), and is stored without the data a camera hides
// in it (GPS position, time, device): the browser already drops it when it re-encodes the photo, this is the
// server's own guarantee. Accepted and refused photos are counted per device, anonymously (X-Draft).
export async function POST(request: Request) {
  const refused = guard(request, "upload");
  if (refused) return refused;
  const draft = request.headers.get("x-draft") ?? "";
  const device = deviceOf(request.headers.get("user-agent"));
  const fail = async (reason: "type" | "size" | "store", error: string, status: number) => {
    await trackUpload("failed", draft, device, { reason });
    return Response.json({ error }, { status });
  };
  const form = await request.formData().catch(() => null);
  const file = form?.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "No photo received." }, { status: 400 });
  if (file.size > MAX_BYTES) return fail("size", "Photo is too large (max 8 MB).", 400);
  const clean = stripMetadata(new Uint8Array(await file.arrayBuffer()));
  if (!clean) return fail("type", "Please use a JPG, PNG or WebP photo.", 400);

  try {
    const ref = await storePhoto(new File([clean.bytes as BlobPart], `photo.${clean.kind === "jpeg" ? "jpg" : clean.kind}`, { type: TYPES[clean.kind] }));
    await trackUpload("ok", draft, device, { photos: 1 });
    return Response.json({ ref });
  } catch (e) {
    console.error("upload failed", e);
    return fail("store", "Upload failed. Please try again.", 502);
  }
}
