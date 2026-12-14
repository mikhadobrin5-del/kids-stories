/** Shares a private link (phones: the share sheet; elsewhere: the clipboard). Returns what happened. Browser only. */
export async function shareLink(url: string, title: string): Promise<"shared" | "copied" | "failed"> {
  const nav = navigator as Navigator & { share?: (d: { url: string; title?: string }) => Promise<void> };
  if (nav.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await nav.share({ url, title });
      return "shared";
    } catch {
      /* cancelled: fall back to copying */
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}

/** What to tell the family after `shareLink`. */
export const sharedNote = (r: "shared" | "copied" | "failed") =>
  r === "copied" ? "Link copied. Open it on any device." : r === "shared" ? "" : "Copy the address from your browser's address bar.";
