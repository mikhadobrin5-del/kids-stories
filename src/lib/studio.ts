import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// The studio tools (10-second shots, narration, music, portrait variants, posters) are for the team.
// When STUDIO_KEY is set, their endpoints need the studio cookie, given by /studio after typing the key.
// Without STUDIO_KEY they stay open, but they still draw on the separate, capped studio budget.

export const STUDIO_COOKIE = "tmm_studio";

/** The key as set in Vercel; a space or line break pasted around it would lock the team out. */
export const studioKey = () => process.env.STUDIO_KEY?.trim();

const token = (key: string) => createHmac("sha256", key).update("tmm-studio-v1").digest("base64url");

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function cookie(request: Request, name: string): string {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return "";
}

export function studioKeySet(): boolean {
  return Boolean(studioKey());
}

export function isStudio(request: Request): boolean {
  const key = studioKey();
  if (!key) return true;
  return same(cookie(request, STUDIO_COOKIE), token(key));
}

/**
 * The team's order desk shows children's names, photos and parents' emails, so unlike the tools above it is
 * closed (not open) when STUDIO_KEY is missing.
 */
export function isStudioAdmin(request: Request): boolean {
  // The cookie is read first on purpose: a GET handler that never touches the request would be prerendered.
  const given = cookie(request, STUDIO_COOKIE);
  const key = studioKey();
  return Boolean(key) && same(given, token(key!));
}

/** The cookie value for a correct key, or null. */
export function studioToken(given: string): string | null {
  const key = studioKey();
  if (!key || !same(given.trim(), key)) return null;
  return token(key);
}
