"use client";

import { useState } from "react";

async function unlock(key: string): Promise<string> {
  const r = await fetch("/api/studio/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
  const data = await r.json().catch(() => ({}));
  return r.ok ? "" : data.error || "Could not unlock the studio.";
}

export default function StudioLogin() {
  const [key, setKey] = useState("");
  const [state, setState] = useState<"" | "busy" | "done">("");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    const err = await unlock(key);
    setError(err);
    setState(err ? "" : "done");
  }

  if (state === "done") return <p className="mt-5 rounded-2xl bg-emerald-50 p-4 font-bold text-emerald-800">✓ Studio unlocked on this browser for 30 days.</p>;
  return (
    <form onSubmit={submit} className="mt-5 space-y-3">
      <input
        type="password"
        autoComplete="current-password"
        className="w-full rounded-2xl border-2 border-black/10 bg-white px-4 py-3 text-lg outline-none focus:border-accent"
        placeholder="Studio key"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      {error && <p className="font-bold text-red-700">{error}</p>}
      <button className="btn btn-primary w-full" disabled={!key || state === "busy"}>
        {state === "busy" ? "Checking…" : "Unlock the studio"}
      </button>
    </form>
  );
}
