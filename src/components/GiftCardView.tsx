"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import QRCode from "qrcode";
import { useCallback, useEffect, useState } from "react";

type Card = { from: string; to: string; message: string; code: string; left: number; expiresAt: string; card?: string };

/**
 * Task 15: the gift card. The buyer opens it with the private key from their email (`?k=`): print it, send its link,
 * or replace it (the old code and QR link stop working). The person receiving it opens the QR link (`?t=`): it shows
 * the code and keeps it on this device for the order step.
 */
export default function GiftCardView({ mode }: { mode: "buyer" | "recipient" }) {
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState("");
  const [qr, setQr] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const load = useCallback(async () => {
    const params = new URLSearchParams(window.location.search);
    const q = mode === "buyer" ? `k=${encodeURIComponent(params.get("k") ?? "")}` : `t=${encodeURIComponent(params.get("t") ?? "")}`;
    const r = await fetch(`/api/gift/card?${q}`, { cache: "no-store" });
    const body = (await r.json().catch(() => ({}))) as Card & { error?: string };
    if (!r.ok) {
      setCard(null);
      setError(body.error || "This gift card is no longer active.");
      return;
    }
    setError("");
    setCard(body);
    const token = mode === "buyer" ? body.card : params.get("t");
    const url = `${window.location.origin}/redeem?t=${token}`;
    setLink(url);
    setQr(await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }));
  }, [mode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the card once the page has its query string
    void load();
  }, [load]);

  async function replace() {
    setBusy(true);
    const k = new URLSearchParams(window.location.search).get("k") ?? "";
    const r = await fetch("/api/gift/replace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ k }) });
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    setConfirmReplace(false);
    if (!r.ok) {
      setError(body.error || "Please try again.");
      return;
    }
    await load();
  }

  function start() {
    if (!card) return;
    try {
      localStorage.setItem("tmm:code", card.code);
    } catch {
      /* no storage: the code is on the card */
    }
    router.push("/#stories");
  }

  if (error) return <p className="card mx-auto max-w-md p-6 text-center font-bold">{error}</p>;
  if (!card) return <p className="text-center text-muted">Opening the gift…</p>;
  const until = new Date(card.expiresAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  return (
    <div className="mx-auto max-w-lg">
      <div className="card overflow-hidden text-center print:border-0 print:shadow-none" data-testid="gift-card">
        <div className="bg-gradient-to-r from-accent to-accent-2 px-6 py-5 text-white">
          <p className="text-4xl">🎁</p>
          <h1 className="mt-1 font-display text-3xl font-bold">A movie gift for {card.to}</h1>
          <p className="mt-1 font-bold">from {card.from}</p>
        </div>
        <div className="space-y-4 p-6">
          {card.message && <p className="text-lg italic">“{card.message}”</p>}
          <p>Your child becomes the hero of their own animated movie, with their name in the story.</p>
          {qr && <div className="mx-auto w-44" aria-label="QR code to open this gift" dangerouslySetInnerHTML={{ __html: qr }} />}
          <div>
            <p className="text-sm text-muted">Gift code</p>
            <p className="font-mono text-2xl font-bold tracking-wider" data-testid="gift-code">
              {card.code}
            </p>
            <p className="text-sm text-muted">{card.left > 0 ? `Valid until ${until}` : "This code has been used."}</p>
          </div>
          <ol className="mx-auto max-w-sm list-decimal space-y-1 pl-5 text-left text-sm">
            <li>Scan the code or open the link and pick a story.</li>
            <li>Add one photo of your child and watch the free preview.</li>
            <li>On the order step, tap “Have a gift or pack code?” and enter the code.</li>
          </ol>
        </div>
      </div>
      <div className="mt-5 space-y-3 print:hidden">
        {mode === "recipient" && card.left > 0 && (
          <button onClick={start} className="btn btn-primary w-full text-lg">
            Make the movie →
          </button>
        )}
        {mode === "buyer" && (
          <>
            <button onClick={() => window.print()} className="btn btn-primary w-full">
              🖨 Print the card
            </button>
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => setCopied(true));
              }}
              className="btn btn-ghost w-full"
            >
              {copied ? "Link copied ✓" : "Copy the gift link to send"}
            </button>
            {card.left > 0 &&
              (confirmReplace ? (
                <div className="rounded-2xl bg-amber-50 p-4 text-sm">
                  <p className="font-bold">The old code and QR link will stop working. Make a new card?</p>
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => void replace()} disabled={busy} className="btn btn-primary flex-1">
                      {busy ? "Replacing…" : "Yes, new card"}
                    </button>
                    <button onClick={() => setConfirmReplace(false)} className="btn btn-ghost flex-1">
                      Keep this one
                    </button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setConfirmReplace(true)} className="block w-full text-center text-sm font-bold text-muted underline">
                  Card sent to the wrong person? Replace the code
                </button>
              ))}
          </>
        )}
        <p className="text-center text-xs text-muted">
          Questions? <Link href="/#faq" className="underline">See the FAQ</Link>.
        </p>
      </div>
    </div>
  );
}
