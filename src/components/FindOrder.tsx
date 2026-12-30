"use client";

import { useState } from "react";

// The "Find my order" form. Whatever the address, it says the same thing: the link goes only to an address that
// placed an order, so the page never tells anyone whether an address ordered.
export default function FindOrder({ button = "Email me my order" }: { button?: string }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setState("sending");
    const r = await fetch("/api/orders/find", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }).catch(() => null);
    if (r?.ok) return setState("sent");
    const data = r ? await r.json().catch(() => ({})) : {};
    setError(data.error || "Something went wrong. Please try again.");
    setState("idle");
  };

  if (state === "sent")
    return (
      <p role="status" className="mt-6 rounded-2xl bg-emerald-50 p-4 font-bold text-emerald-900">
        📩 If there&apos;s an order for this address, we&apos;ve just emailed you its link. It can take a few minutes, so check your spam folder too.
      </p>
    );
  return (
    <form onSubmit={submit} className="mt-6 grid gap-3">
      <label htmlFor="order-email" className="text-left font-extrabold">
        The email address you ordered with
      </label>
      <input
        id="order-email"
        type="email"
        required
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="min-h-12 rounded-2xl border border-black/10 bg-white px-4 text-lg"
        placeholder="Email address"
      />
      {error && (
        <p role="alert" className="text-left text-sm font-bold text-red-700">
          {error}
        </p>
      )}
      <button type="submit" disabled={state === "sending"} className="btn btn-primary w-full text-lg disabled:opacity-60">
        {state === "sending" ? "Sending…" : button}
      </button>
    </form>
  );
}
