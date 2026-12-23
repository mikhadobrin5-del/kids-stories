"use client";

import { useState } from "react";

const ID_KEY = "tmm:gift-id";

/** One id per gift purchase in this tab: a repeat click reuses the same order and checkout page (task 15). */
function giftId(): string {
  try {
    const saved = sessionStorage.getItem(ID_KEY);
    if (saved) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(ID_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export default function GiftForm({ priceLabel }: { priceLabel: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Read from the form itself: what was typed before the page finished loading counts too.
  async function buy(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget);
    const [to, from, message, email] = ["to", "from", "message", "email"].map((k) => String(f.get(k) ?? "").trim());
    if (!to || !from || !/.+@.+\..+/.test(email)) {
      setError("Please fill in who the gift is for, who it is from, and your email.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const send = () =>
        fetch("/api/gift/checkout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ giftId: giftId(), from, to, message, email }),
        });
      let r = await send();
      let body = (await r.json().catch(() => ({}))) as { url?: string; error?: string; code?: string };
      if (body.code === "new_gift") {
        // The gift this tab bought before is paid: this is a new one, with a new id.
        try {
          sessionStorage.removeItem(ID_KEY);
        } catch {
          /* no storage: giftId() makes a new one anyway */
        }
        r = await send();
        body = (await r.json().catch(() => ({}))) as typeof body;
      }
      if (!r.ok || !body.url) throw new Error(body.error || "Checkout is unavailable right now. Please try again.");
      window.location.href = body.url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout failed. Please try again.");
      setBusy(false);
    }
  }

  const field = "mt-1 w-full rounded-xl border-2 border-black/10 bg-white px-3 py-2";
  return (
    <form onSubmit={buy} className="space-y-4 text-left" data-testid="gift-form">
      <label className="block text-sm font-bold">
        Who is it for? <span className="font-normal text-muted">(as written on the card)</span>
        <input name="to" required maxLength={40} placeholder="Max and family" className={field} />
      </label>
      <label className="block text-sm font-bold">
        From
        <input name="from" required maxLength={40} placeholder="Grandma and Grandpa" className={field} />
      </label>
      <label className="block text-sm font-bold">
        A few words <span className="font-normal text-muted">(optional)</span>
        <textarea name="message" maxLength={200} rows={3} placeholder="Happy New Year! Can't wait to see your adventure." className={field} />
      </label>
      <label className="block text-sm font-bold">
        Your email <span className="font-normal text-muted">(we send the code and the card here)</span>
        <input name="email" type="email" required maxLength={200} autoComplete="email" className={field} />
      </label>
      {error && <p className="rounded-2xl bg-amber-50 p-3 font-bold text-amber-900">{error}</p>}
      <button type="submit" disabled={busy} className="btn btn-primary w-full text-lg">
        {busy ? "Opening secure checkout…" : `Buy the gift · ${priceLabel} →`}
      </button>
      <p className="text-center text-xs text-muted">No photo needed now: whoever gets the gift adds their child&apos;s photo themselves.</p>
    </form>
  );
}
