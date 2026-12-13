"use client";

import { useState } from "react";

/** "Email me my link again" on the order status page (task 07): the link goes to the order's own email. */
export default function ResendLink({ order }: { order: string }) {
  const [state, setState] = useState<"" | "busy" | "sent">("");
  const [error, setError] = useState("");
  async function send() {
    setState("busy");
    setError("");
    const r = await fetch("/api/orders/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order }) }).catch(() => null);
    const data = r ? await r.json().catch(() => ({})) : {};
    if (r?.ok) setState("sent");
    else {
      setState("");
      setError(data.error || "That didn't work. Please try again.");
    }
  }
  return (
    <div className="mt-2 text-sm">
      {state === "sent" ? (
        <p className="font-bold">Sent! Check your inbox (and Promotions or Spam).</p>
      ) : (
        <button onClick={send} disabled={state === "busy"} className="font-bold text-accent underline">
          {state === "busy" ? "Sending…" : "Email me the link again"}
        </button>
      )}
      {error && <p className="mt-1 text-red-700">{error}</p>}
    </div>
  );
}
