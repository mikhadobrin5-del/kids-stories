"use client";
/* eslint-disable @next/next/no-img-element -- short-lived signed URLs from private storage, studio only */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { VARIANTS, VARIANT_LABEL, type Variant } from "@/lib/experiment";
import { VOICES } from "@/lib/voices";

// The team's order desk: every order, and for one order its files, the production queue, costs and actions.
// Data comes from /api/studio/orders (studio key required).

type StepView = { status: string; version: number; attempts: number; error: string; url: string };
type Summary = { id: string; number: string; status: string; story: string; child: string; createdAt: string; paidAt: string | null; dueAt: string | null; costCents: number; waiting: number };
type Detail = Summary & {
  email: string;
  age: number | null;
  relationship: string;
  look: string;
  consent: { version: string; at: string };
  amountCents: number;
  erasedAt: string | null;
  erasePending: boolean;
  deliveredAt: string | null;
  late: boolean;
  refundRequest: { status: string; at: string; error: string; attempt: number } | null;
  refunds: { id: string; amountCents: number; currency: string; status: string; at: string }[];
  disputes: { id: string; amountCents: number; status: string; reason: string; at: string }[];
  delivery: { url: string; createdAt: string; revokedAt: string | null } | null;
  history: { at: string; status: string; note: string }[];
  duplicates: string[];
  outbox: { kind: string; status: string; attempts: number; lastError: string; sentAt: string }[];
  photos: string[];
  portrait: string;
  scenes: string[];
  capCents: number;
  production: null | {
    lang: string;
    voice: string;
    costCents: number;
    qc: { ok: boolean; notes: string[] } | null;
    runs: { at: string; kind: string; shot: string; version: number; cents: number; outcome: string; error?: string }[];
    master: StepView;
    approvedVersion: number | null;
    shots: { key: string; text: string; still: string; paint: StepView | null; clip: StepView; line: StepView }[];
  };
};

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

async function load<T>(url: string): Promise<{ data: T | null; error: string }> {
  const r = await fetch(url, { cache: "no-store" }).catch(() => null);
  if (!r) return { data: null, error: "Network error." };
  const data = await r.json().catch(() => null);
  return r.ok ? { data: data as T, error: "" } : { data: null, error: data?.error ?? `Error ${r.status}` };
}

async function act(body: Record<string, unknown>): Promise<string> {
  const r = await fetch("/api/studio/orders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  if (!r) return "Network error.";
  const data = await r.json().catch(() => ({}));
  return r.ok ? "" : data.error || "That didn't work (the order may have moved on). Refresh and try again.";
}

function Badge({ s }: { s: string }) {
  const tone =
    s === "done" || s === "ready" || s === "delivered" || s === "paid"
      ? "bg-emerald-100 text-emerald-800"
      : s === "manual" || s === "payment_failed" || s === "refunded"
        ? "bg-red-100 text-red-800"
        : s === "review"
          ? "bg-amber-100 text-amber-800"
          : "bg-black/5 text-foreground";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${tone}`}>{s}</span>;
}

type Page = { orders: Summary[]; total: number; next: number | null };

function List() {
  const [view, setView] = useState<"paid" | "all">("paid");
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    load<Page>(`/api/studio/orders?view=${view}`).then((r) => {
      setPage(r.data);
      setError(r.error);
    });
  }, [view]);
  async function more() {
    if (page?.next == null) return;
    const r = await load<Page>(`/api/studio/orders?view=${view}&offset=${page.next}`);
    if (r.data) setPage({ ...r.data, orders: [...page.orders, ...r.data.orders] });
    setError(r.error);
  }
  const tabs = (
    <div className="mb-3 flex gap-2 text-sm">
      {(["paid", "all"] as const).map((v) => (
        <button
          key={v}
          className={`rounded-full px-3 py-1 font-bold ${view === v ? "bg-accent text-white" : "bg-black/5"}`}
          onClick={() => {
            setPage(null);
            setView(v);
          }}
        >
          {v === "paid" ? "Paid orders" : "All checkouts"}
        </button>
      ))}
    </div>
  );
  if (error) return <p className="font-bold text-red-700">{error} <Link className="underline" href="/studio">Unlock the studio</Link></p>;
  if (!page) return <>{tabs}<p className="text-muted">Loading…</p></>;
  const orders = page.orders;
  if (!orders.length) return <>{tabs}<p className="text-muted">No orders yet.</p></>;
  return (
    <div className="overflow-x-auto">
      {tabs}
      <table className="w-full text-left text-sm">
        <thead className="text-muted">
          <tr>
            <th className="p-2">Order</th>
            <th className="p-2">Status</th>
            <th className="p-2">Story</th>
            <th className="p-2">Hero</th>
            <th className="p-2">Paid</th>
            <th className="p-2">Due</th>
            <th className="p-2">AI cost</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id} className="border-t border-black/5">
              <td className="p-2 font-bold">
                <Link className="underline" href={`/studio/orders?id=${o.id}`}>{o.number}</Link>
              </td>
              <td className="p-2">
                <Badge s={o.status} /> {o.waiting > 0 && <Badge s="manual" />}
              </td>
              <td className="p-2">{o.story}</td>
              <td className="p-2">{o.child}</td>
              <td className="p-2">{when(o.paidAt)}</td>
              <td className="p-2">{when(o.dueAt)}</td>
              <td className="p-2">{usd(o.costCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-sm text-muted">
        {orders.length} of {page.total}{" "}
        {page.next != null && (
          <button className="font-bold text-accent underline" onClick={more}>
            Show more
          </button>
        )}
      </p>
    </div>
  );
}

function StepCell({ label, s, onRedo }: { label: string; s: StepView; onRedo?: () => void }) {
  return (
    <div className="space-y-1">
      <div>
        {label} v{s.version} <Badge s={s.status} /> {s.attempts > 1 && <span className="text-xs text-muted">try {s.attempts}</span>}
      </div>
      {s.error && <p className="text-xs text-red-700">{s.error}</p>}
      {s.url && label === "clip" && <video className="w-48 rounded-lg" src={s.url} controls preload="none" />}
      {s.url && label === "line" && <audio className="w-48" src={s.url} controls preload="none" />}
      {onRedo && (
        <button className="text-xs font-bold text-accent underline" onClick={onRedo}>
          Redo {label}
        </button>
      )}
    </div>
  );
}

function One({ id }: { id: string }) {
  const [o, setO] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState("en");
  const [voice, setVoice] = useState<string>(VOICES[0]);

  const refresh = useCallback(
    () =>
      load<Detail>(`/api/studio/orders?id=${id}`).then((r) => {
        setO(r.data);
        setError(r.error);
      }),
    [id],
  );
  useEffect(() => {
    load<Detail>(`/api/studio/orders?id=${id}`).then((r) => {
      setO(r.data);
      setError(r.error);
    });
  }, [id]);

  async function run(body: Record<string, unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError(await act({ id, ...body }));
    await refresh();
    setBusy(false);
  }

  if (!o) return <p className={error ? "font-bold text-red-700" : "text-muted"}>{error || "Loading…"}</p>;
  const p = o.production;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-2xl font-bold">{o.number}</h2>
        <Badge s={o.status} />
        <span className="text-muted">
          {o.story} · {o.child}
          {o.age ? `, ${o.age} y.o.` : ""} ({o.relationship}) · {o.look} · {usd(o.amountCents)} · due {when(o.dueAt)}
        </span>
      </div>
      {error && <p className="font-bold text-red-700">{error}</p>}
      {o.erasedAt && <p className="rounded-2xl bg-black/5 p-3 font-bold">Data erased {when(o.erasedAt)}. The payment record stays.</p>}
      {o.erasePending && (
        <p className="rounded-2xl bg-red-50 p-3 font-bold text-red-800">
          Some stored files are not deleted yet (storage was unreachable). Use &ldquo;Finish erasing&rdquo; below; the daily check also retries.
        </p>
      )}
      {o.duplicates.length > 0 && <p className="rounded-2xl bg-red-50 p-3 font-bold text-red-800">Paid twice: refund session(s) {o.duplicates.join(", ")} in Stripe.</p>}
      {o.late && <p className="rounded-2xl bg-red-50 p-3 font-bold text-red-800">Past the promised deadline. The family was offered a full refund: deliver now or refund.</p>}
      {o.disputes.map((d) => (
        <p key={d.id} className="rounded-2xl bg-red-50 p-3 font-bold text-red-800">
          Dispute {d.id}: {d.status} · {usd(d.amountCents)} · {d.reason}. Respond in Stripe.
        </p>
      ))}

      <div className="card space-y-3 p-4">
        <p className="text-sm text-muted">
          Customer {o.email} · consent v{o.consent.version} at {when(o.consent.at)}
        </p>
        <div className="flex flex-wrap gap-2">
          {o.photos.map((u, i) => (u ? <img key={i} src={u} alt={`Photo ${i + 1}`} className="h-24 rounded-lg object-cover" /> : null))}
          {o.portrait && <img src={o.portrait} alt="Portrait" className="h-24 rounded-lg object-cover ring-2 ring-accent" />}
        </div>
      </div>

      {!p && o.status === "paid" && (
        <div className="card flex flex-wrap items-center gap-3 p-4">
          <span className="font-bold">Start production</span>
          <select className="rounded-xl border-2 border-black/10 px-3 py-2" value={lang} onChange={(e) => setLang(e.target.value)}>
            <option value="en">English narration</option>
            <option value="ru">Russian narration</option>
          </select>
          <select className="rounded-xl border-2 border-black/10 px-3 py-2" value={voice} onChange={(e) => setVoice(e.target.value)}>
            {VOICES.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={() => run({ action: "start", lang, voice }, `Start production? About ${o.scenes.length} × $0.44 for clips and lines, plus the master. Cap ${usd(o.capCents)}.`)}
          >
            Start
          </button>
        </div>
      )}

      {p && (
        <div className="card space-y-4 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold">Production</span>
            <span className="text-sm text-muted">
              {p.lang} · {p.voice} · AI cost {usd(p.costCents)} of {usd(o.capCents)} cap
            </span>
            <button className="btn btn-ghost" disabled={busy} onClick={() => run({ action: "tick" })}>
              {busy ? "Working…" : "Check progress"}
            </button>
            {[p.master, ...p.shots.flatMap((s) => [...(s.paint ? [s.paint] : []), s.clip, s.line])].some((s) => s.status === "manual") && (
              <button className="btn btn-ghost" disabled={busy} onClick={() => run({ action: "resume" }, "Run the waiting steps again?")}>
                Run waiting steps again
              </button>
            )}
          </div>
          <div className="grid gap-3">
            {p.shots.map((s, i) => (
              <div key={s.key} className="flex flex-wrap items-start gap-4 border-t border-black/5 pt-3">
                {s.still && <img src={s.still} alt={`Scene ${i + 1}`} className="h-20 rounded-lg object-cover" />}
                <p className="w-56 text-sm">{s.text}</p>
                {s.paint && <StepCell label="scene picture" s={s.paint} />}
                <StepCell label="clip" s={s.clip} onRedo={() => run({ action: "redo", shot: s.key, what: "clip" }, "Make a new clip for this shot (about $0.42)?")} />
                <StepCell label="line" s={s.line} onRedo={() => run({ action: "redo", shot: s.key, what: "line" }, "Record this line again (about $0.02)?")} />
              </div>
            ))}
          </div>
          <div className="space-y-2 border-t border-black/5 pt-3">
            <div>
              Master v{p.master.version} <Badge s={p.master.status} />
            </div>
            {p.master.error && <p className="text-sm text-red-700">{p.master.error}</p>}
            {p.qc && (
              <p className={p.qc.ok ? "text-sm font-bold text-emerald-700" : "text-sm font-bold text-red-700"}>
                {p.qc.ok ? "Automatic checks passed (MP4, H.264, AAC, length). Watch it in Safari and Chrome before approving." : `Checks: ${p.qc.notes.join("; ")}`}
              </p>
            )}
            {p.master.url && <video className="w-full max-w-2xl rounded-xl" src={p.master.url} controls preload="metadata" />}
            {o.status === "review" && (
              <button className="btn btn-primary" disabled={busy} onClick={() => run({ action: "approve" }, "Approve this master for delivery?")}>
                Approve the movie
              </button>
            )}
            {p.approvedVersion != null && !o.erasedAt && (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                {o.delivery?.url ? (
                  <>
                    <span>
                      Family link (shows master v{p.approvedVersion}):{" "}
                      <a className="font-bold underline" href={o.delivery.url} target="_blank" rel="noreferrer">
                        {o.delivery.url.slice(0, 24)}…
                      </a>
                    </span>
                    <button className="font-bold text-red-700 underline" disabled={busy} onClick={() => run({ action: "revoke" }, "Turn this link off? The family will need a new one.")}>
                      Revoke link
                    </button>
                  </>
                ) : (
                  <button className="btn btn-ghost" disabled={busy} onClick={() => run({ action: "link" })}>
                    {o.delivery?.revokedAt ? "Make a new family link" : "Make the family link"}
                  </button>
                )}
              </div>
            )}
            {o.status === "ready" && !o.erasedAt && (
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={() =>
                  run(
                    { action: "deliver" },
                    o.deliveredAt ? `Send the family the fixed movie (v${p.approvedVersion})?` : `Email ${o.email} the private link to the movie?`,
                  )
                }
              >
                {o.deliveredAt ? "Deliver the fixed movie" : "Deliver to the family"}
              </button>
            )}
            {o.deliveredAt && <p className="text-sm text-muted">First delivered {when(o.deliveredAt)} (the fix-or-refund window counts from here).</p>}
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-bold">Runs ({p.runs.length})</summary>
            <ul className="mt-2 space-y-1 text-xs text-muted">
              {p.runs.map((r, i) => (
                <li key={i}>
                  {when(r.at)} · {r.kind} {r.shot} v{r.version} · {r.outcome} · {usd(r.cents)} {r.error ? `· ${r.error}` : ""}
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}

      {(o.paidAt || o.refunds.length > 0) && (
        <div className="card space-y-2 p-4 text-sm">
          <p className="font-bold">Refunds</p>
          {o.refunds.map((r) => (
            <p key={r.id}>
              {r.id} · {usd(r.amountCents)} {r.currency.toUpperCase()} <Badge s={r.status} /> · {when(r.at)}
            </p>
          ))}
          {o.refundRequest && (
            <p className="text-muted">
              Last request: attempt {o.refundRequest.attempt}, {o.refundRequest.status} {when(o.refundRequest.at)}
              {o.refundRequest.error && <span className="text-red-700"> · {o.refundRequest.error}</span>}
            </p>
          )}
          {o.status !== "refunded" && o.paidAt && (
            <button
              className="text-sm font-bold text-red-700 underline"
              disabled={busy}
              onClick={() => run({ action: "refund", note: "requested by the family" }, `Refund ${usd(o.amountCents)} to the family in full? Their movie link stops working.`)}
            >
              Refund in full
            </button>
          )}
        </div>
      )}

      <div className="card space-y-2 p-4 text-sm">
        <p className="font-bold">Emails</p>
        {o.outbox.map((m) => (
          <p key={m.kind}>
            {m.kind} <Badge s={m.status} /> {m.attempts > 0 && `· ${m.attempts} tries`} {m.lastError && <span className="text-red-700">· {m.lastError}</span>}
          </p>
        ))}
        {o.erasePending && (
          <button className="mt-2 text-sm font-bold text-red-700 underline" disabled={busy} onClick={() => run({ action: "erase", note: "retry" })}>
            Finish erasing
          </button>
        )}
        {!o.erasedAt && (
          <button
            className="mt-2 text-sm font-bold text-red-700 underline"
            disabled={busy}
            onClick={() =>
              run(
                { action: "erase", note: "requested by the family" },
                `Erase ${o.child}'s photos, scenes, movie files, name and email for good? The payment record stays. This can't be undone.`,
              )
            }
          >
            Erase this family&apos;s data
          </button>
        )}
        <p className="pt-2 font-bold">History</p>
        {o.history.map((h, i) => (
          <p key={i} className="text-muted">
            {when(h.at)} · {h.status} · {h.note}
          </p>
        ))}
      </div>
    </div>
  );
}

type DayNumbers = {
  day: string;
  mode: string;
  funnels: Record<string, number>;
  costCents: Record<string, number>;
  totalCostCents: number;
  paidFunnelCostCents: number;
  money: Record<string, { paidCents: number; payments: number; refundedCents: number; refunds: number }>;
  uploads?: {
    devices: Record<string, Record<string, number>>;
    reasons: Record<string, number>;
    photosOk: number;
    freeCostCents: number;
    centsPerAcceptedPhoto: number | null;
  };
};
type Reconciliation = {
  rows: { currency: string; ours: { paidCents: number; refundedCents: number }; stripe: { paidCents: number; refundedCents: number }; match: boolean }[];
  match: boolean;
};

/** Task 10: photo uploads per device (started → accepted), why photos were turned away, the cost of an accepted photo. */
function UploadNumbers({ u }: { u: NonNullable<DayNumbers["uploads"]> }) {
  const rows = Object.entries(u.devices).filter(([, e]) => Object.values(e).some(Boolean));
  const reasons = Object.entries(u.reasons).filter(([, v]) => v);
  return (
    <>
      <p>
        Photo uploads (accepted / started):{" "}
        {rows.length
          ? rows
              .map(([d, e]) => `${d} ${e.ok}/${e.started}${e.started ? ` (${Math.round((100 * e.ok) / e.started)}%)` : ""}${e.rejected ? `, ${e.rejected} turned away` : ""}${e.heic ? `, ${e.heic} HEIC converted` : ""}`)
              .join(" · ")
          : "none"}
      </p>
      {reasons.length > 0 && <p>Why: {reasons.map(([k, v]) => `${k} ${v}`).join(" · ")}</p>}
      <p>
        {u.photosOk} photos accepted · free previews cost {usd(u.freeCostCents)}
        {u.centsPerAcceptedPhoto !== null ? ` · ${usd(u.centsPerAcceptedPhoto)} per accepted photo` : ""}
      </p>
    </>
  );
}

type GroupNumbers = {
  visitors: number;
  previews: number;
  checkouts: number;
  orders: number;
  payments: number;
  paidCents: number;
  refunds: number;
  refundedCents: number;
  previewCents: number;
  productionCents: number;
  feeCents: number;
  contributionCents: number;
  per100Cents: number | null;
};
type TestNumbers = { test: string; on: boolean; mode: string; groups: Record<Variant, GroupNumbers> };

/** Decide only with enough paid orders in each group, after the refund window. */
const ENOUGH_ORDERS = 30;

/**
 * Task 11: the frames test so far (lifetime, anonymous). The group with the larger contribution per 100 visitors,
 * after refunds, card fees and AI spend, wins.
 */
function TestNumbersView({ t }: { t: TestNumbers }) {
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "—");
  const per100 = (g: GroupNumbers) => (g.per100Cents === null ? "—" : usd(g.per100Cents));
  const ready = VARIANTS.every((v) => t.groups[v].orders >= ENOUGH_ORDERS);
  const [a, b] = VARIANTS.map((v) => t.groups[v].per100Cents ?? 0);
  return (
    <div className="mt-3 space-y-1 rounded-2xl bg-orange-50 p-3" data-testid="frames-test">
      <p className="font-bold">
        Frames test ({t.test}, {t.mode}): {t.on ? "running" : "off (NEXT_PUBLIC_FRAMES_TEST=on starts it)"}
      </p>
      {VARIANTS.map((v) => {
        const g = t.groups[v];
        return (
          <p key={v}>
            <strong>{VARIANT_LABEL[v]}</strong>: {g.visitors} visitors · {g.previews} previews ({pct(g.previews, g.visitors)}) · {g.checkouts} checkouts ·{" "}
            {g.orders} orders ({pct(g.orders, g.visitors)}) · paid {usd(g.paidCents)} · refunded {usd(g.refundedCents)} ({g.refunds}) · fees ~{usd(g.feeCents)} ·
            previews {usd(g.previewCents)} · production {usd(g.productionCents)} · contribution {usd(g.contributionCents)} ·{" "}
            <strong>{per100(g)} per 100 visitors</strong>
          </p>
        );
      })}
      <p className="text-muted">
        {ready
          ? `Ahead: ${a === b ? "neither" : VARIANT_LABEL[a > b ? VARIANTS[0] : VARIANTS[1]]}. Decide once the last orders are past the refund window.`
          : `Too early to pick: wait for ${ENOUGH_ORDERS} paid orders in each group and for their refund window to pass.`}{" "}
        Fees are an estimate (5.7% + $0.30 per payment).
      </p>
    </div>
  );
}

/** Task 08: one day's anonymous funnel, AI spend, payments and refunds, and the check against Stripe. */
function Numbers() {
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [mode, setMode] = useState<"test" | "live">("test");
  const [data, setData] = useState<{ report: DayNumbers; experiment?: TestNumbers; reconciliation?: Reconciliation } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fetchDay = useCallback(
    async (withStripe: boolean) => {
      setBusy(true);
      const r = await load<{ report: DayNumbers; experiment?: TestNumbers; reconciliation?: Reconciliation }>(
        `/api/studio/report?day=${day}&mode=${mode}${withStripe ? "&reconcile=1" : ""}`,
      );
      setData(r.data);
      setError(r.error);
      setBusy(false);
    },
    [day, mode],
  );
  const r = data?.report;
  return (
    <details className="card p-4 text-sm">
      <summary className="cursor-pointer font-bold">Daily numbers (anonymous) and Stripe check</summary>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input type="date" className="rounded-xl border-2 border-black/10 px-3 py-1" value={day} onChange={(e) => setDay(e.target.value)} />
        <select className="rounded-xl border-2 border-black/10 px-3 py-1" value={mode} onChange={(e) => setMode(e.target.value as "test" | "live")}>
          <option value="test">Test (Sandbox, Preview)</option>
          <option value="live">Live</option>
        </select>
        <button className="btn btn-ghost" disabled={busy} onClick={() => fetchDay(false)}>
          Show
        </button>
        <button className="btn btn-ghost" disabled={busy} onClick={() => fetchDay(true)}>
          Check against Stripe
        </button>
      </div>
      {error && <p className="mt-2 font-bold text-red-700">{error}</p>}
      {r && (
        <div className="mt-3 space-y-1">
          <p>
            Funnels: {Object.entries(r.funnels).map(([k, v]) => `${k} ${v}`).join(" · ")}
          </p>
          <p>
            AI spend {usd(r.totalCostCents)}: {Object.entries(r.costCents).filter(([, v]) => v).map(([k, v]) => `${k} ${usd(v)}`).join(" · ") || "none"}
          </p>
          <p>Previews behind today&apos;s paid orders cost {usd(r.paidFunnelCostCents)}.</p>
          {r.uploads && <UploadNumbers u={r.uploads} />}
          {Object.entries(r.money).map(([c, m]) => (
            <p key={c}>
              {c.toUpperCase()}: paid {usd(m.paidCents)} ({m.payments}) · refunded {usd(m.refundedCents)} ({m.refunds})
            </p>
          ))}
        </div>
      )}
      {data?.experiment && <TestNumbersView t={data.experiment} />}
      {data?.reconciliation && (
        <div className="mt-3 space-y-1">
          <p className={data.reconciliation.match ? "font-bold text-emerald-700" : "font-bold text-red-700"}>
            {data.reconciliation.match ? "Matches Stripe." : "Doesn't match Stripe: check the day's orders and webhooks."}
          </p>
          {data.reconciliation.rows.map((x) => (
            <p key={x.currency}>
              {x.currency.toUpperCase()}: ours paid {usd(x.ours.paidCents)} / refunded {usd(x.ours.refundedCents)} · Stripe paid {usd(x.stripe.paidCents)} / refunded{" "}
              {usd(x.stripe.refundedCents)}
            </p>
          ))}
        </div>
      )}
    </details>
  );
}

export default function OrderDesk() {
  const id = useSearchParams().get("id");
  return (
    <div className="space-y-4">
      {id && (
        <Link className="text-sm font-bold underline" href="/studio/orders">
          ← All orders
        </Link>
      )}
      {!id && <Numbers />}
      {id ? <One key={id} id={id} /> : <List />}
    </div>
  );
}
