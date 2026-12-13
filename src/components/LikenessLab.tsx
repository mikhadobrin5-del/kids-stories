"use client";

import { useState, useSyncExternalStore } from "react";

// Likeness lab: runs several ways of keeping the child's face on every scene of a story, scores each
// with the face check, and lets the parent rate them blind (1–10) before revealing which is which.
// Everything lives in this browser's localStorage, like the preview drafts.

type Img = { ref: string; url: string; score: number | null; why?: string };
type SceneLab = {
  base?: Img;
  cands: Img[];
  best3?: Img;
  refine?: Img;
  best3refine?: Img;
  swap?: Img;
  pro?: Img;
  /** The same scene painted again after its prompt was rewritten (calm face toward the camera). */
  framing?: Img;
  errors: string[];
};
type Source = { slug: string; name: string; photoRefs: string[]; avatarRef: string; age: number | null; look: string; scenes: (Img | null)[] };
type LabState = {
  v: 1;
  source: Source | null;
  proAvatar: Img | null;
  stories: Record<string, SceneLab[]>;
  ratings: Record<string, number>;
};
type StoryInfo = { slug: string; title: string; scenes: string[] };

const KEY = "tmm:lab:v1";
const EMPTY: LabState = { v: 1, source: null, proAvatar: null, stories: {}, ratings: {} };

const VARIANTS = [
  { key: "base", label: "Как сейчас", cost: 0.045 },
  { key: "best3", label: "Лучший из 3", cost: 0.135 },
  { key: "refine", label: "Дорисовка лица", cost: 0.09 },
  { key: "best3refine", label: "Лучший из 3 + дорисовка", cost: 0.18 },
  { key: "swap", label: "Face swap", cost: 0.095 },
  { key: "pro", label: "Портрет на Nano Banana Pro", cost: 0.045 },
  { key: "framing", label: "Новый кадр: спокойное лицо к камере", cost: 0.045 },
] as const;
type VariantKey = (typeof VARIANTS)[number]["key"];

// ---- tiny store over localStorage ----
let state: LabState = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();
function snapshot(): LabState {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      const x = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (x?.v === 1) state = { ...EMPTY, ...x };
    } catch {}
  }
  return state;
}
function setState(fn: (s: LabState) => LabState) {
  state = fn(snapshot());
  localStorage.setItem(KEY, JSON.stringify(state));
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---- server calls ----
type Ctx = { slug: string; keys: string[]; src: Source; proAvatar: Img | null; gender: "male" | "female" };

async function lab(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch("/api/lab", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (r.ok) return j;
    if (attempt >= 1 || r.status < 500) throw new Error(String(j.error ?? `HTTP ${r.status}`));
  }
}

const common = (c: Ctx) => ({ photoRefs: c.src.photoRefs, age: c.src.age, look: c.src.look });

async function scored(c: Ctx, img: { ref: string; url: string }): Promise<Img> {
  const r = await lab({ op: "check", imageRef: img.ref, ...common(c) }).catch(() => ({ score: null, why: "check failed" }));
  return { ref: img.ref, url: img.url, score: typeof r.score === "number" ? r.score : null, why: String(r.why ?? "") };
}

async function make(c: Ctx, body: Record<string, unknown>): Promise<Img> {
  const r = await lab({ ...body, ...common(c) });
  if (typeof r.ref !== "string" || typeof r.url !== "string") throw new Error("no image");
  return scored(c, { ref: r.ref, url: r.url });
}

function sceneOf(slug: string, i: number): SceneLab {
  return state.stories[slug]?.[i] ?? { cands: [], errors: [] };
}
function put(slug: string, i: number, patch: Partial<SceneLab>) {
  setState((s) => {
    const arr = [...(s.stories[slug] ?? [])];
    arr[i] = { ...(arr[i] ?? { cands: [], errors: [] }), ...patch };
    return { ...s, stories: { ...s.stories, [slug]: arr } };
  });
}

async function attempt(slug: string, i: number, name: string, fn: () => Promise<Img>): Promise<Img | null> {
  try {
    return await fn();
  } catch (e) {
    put(slug, i, { errors: [...sceneOf(slug, i).errors, `${name}: ${e instanceof Error ? e.message : "failed"}`] });
    return null;
  }
}

async function runScene(c: Ctx, i: number) {
  const { slug } = c;
  const scene = c.keys[i];
  const paint = (avatarRef: string) => make(c, { op: "paint", story: slug, scene, avatarRef });
  const get = () => sceneOf(slug, i);

  if (!get().base) {
    const existing = c.src.slug === slug ? c.src.scenes[i] : null;
    const b = await attempt(slug, i, "paint", () => (existing ? scored(c, existing) : paint(c.src.avatarRef)));
    if (!b) return;
    put(slug, i, { base: b });
  }
  const base = get().base!;

  await Promise.all([
    (async () => {
      while (get().cands.length < 2) {
        const x = await attempt(slug, i, "paint", () => paint(c.src.avatarRef));
        if (!x) break;
        put(slug, i, { cands: [...get().cands, x] });
      }
      const best = [base, ...get().cands].reduce((a, b) => ((b.score ?? -1) > (a.score ?? -1) ? b : a));
      put(slug, i, { best3: best });
      if (!get().best3refine && best.ref !== base.ref) {
        const r = await attempt(slug, i, "refine", () => make(c, { op: "refine", imageRef: best.ref }));
        if (r) put(slug, i, { best3refine: r });
      }
    })(),
    (async () => {
      if (get().refine) return;
      const r = await attempt(slug, i, "refine", () => make(c, { op: "refine", imageRef: base.ref }));
      if (r) put(slug, i, { refine: r });
    })(),
    (async () => {
      if (get().swap) return;
      const r = await attempt(slug, i, "swap", () => make(c, { op: "swap", imageRef: base.ref, gender: c.gender, face: 0 }));
      if (r) put(slug, i, { swap: r });
    })(),
    (async () => {
      if (get().pro || !c.proAvatar) return;
      const r = await attempt(slug, i, "pro", () => paint(c.proAvatar!.ref));
      if (r) put(slug, i, { pro: r });
    })(),
  ]);
  // When the best of three is the first picture, its face pass is the plain face pass.
  if (!get().best3refine && get().best3?.ref === base.ref && get().refine) put(slug, i, { best3refine: get().refine });
}

function loadSource(slug: string): Source | null {
  try {
    const d = JSON.parse(localStorage.getItem(`tmm:draft:${slug}`) ?? "null");
    if (!d?.avatar?.ref || !Array.isArray(d.photoRefs) || !d.photoRefs.length) return null;
    const faces: (number | null)[] = Array.isArray(d.faces) ? d.faces : [];
    return {
      slug,
      name: String(d.name ?? ""),
      photoRefs: d.photoRefs,
      avatarRef: d.avatar.ref,
      age: typeof d.age === "number" ? d.age : null,
      look: d.look === "toon" ? "toon" : "real",
      scenes: (Array.isArray(d.scenes) ? d.scenes : []).map((s: { ref?: string; url?: string } | null, i: number) =>
        s && s.ref && s.url ? { ref: s.ref, url: s.url, score: faces[i] ?? null } : null,
      ),
    };
  } catch {
    return null;
  }
}

async function runAll(slugs: string[], stories: StoryInfo[], gender: "male" | "female", log: (s: string) => void) {
  const src = snapshot().source;
  if (!src) return log("Нет исходного черновика.");
  if (!snapshot().proAvatar) {
    log("Рисую портрет на Nano Banana Pro…");
    const c0: Ctx = { slug: "", keys: [], src, proAvatar: null, gender };
    try {
      const p = await make(c0, { op: "portrait", model: "pro" });
      setState((s) => ({ ...s, proAvatar: p }));
    } catch (e) {
      log(`Портрет Pro не получился: ${e instanceof Error ? e.message : ""}`);
    }
  }
  const jobs: [Ctx, number][] = [];
  for (const slug of slugs) {
    const info = stories.find((s) => s.slug === slug);
    if (!info) continue;
    const c: Ctx = { slug, keys: info.scenes, src, proAvatar: snapshot().proAvatar, gender };
    info.scenes.forEach((_, i) => jobs.push([c, i]));
  }
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [c, i] = jobs[next++];
      await runScene(c, i);
      log(`Готово сцен: ${++done} из ${jobs.length}`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  log("Тест закончен.");
}

// Same order for the same scene every time, but not the order of the variants.
function shuffled<T>(items: T[], seed: string): T[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0;
    const j = h % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const fmt = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : "—");

export default function LikenessLab({ stories }: { stories: StoryInfo[] }) {
  const s = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [srcSlug, setSrcSlug] = useState("ocean-quest");
  const [picked, setPicked] = useState<string[]>(["ocean-quest", "christmas-helper"]);
  const say = (m: string) => setLog((l) => [...l.slice(-30), m]);

  const start = () => {
    setBusy(true);
    runAll(picked, stories, "male", say).finally(() => setBusy(false));
  };
  const useSource = () => {
    const src = loadSource(srcSlug);
    if (!src) return say("В этом браузере нет готового черновика этой истории.");
    setState((x) => ({ ...x, source: src }));
    say(`Фото взяты из черновика «${srcSlug}»: ${src.photoRefs.length} фото, имя ${src.name}.`);
  };
  const rate = (ref: string, n: number) => setState((x) => ({ ...x, ratings: { ...x.ratings, [ref]: n } }));

  // Each scene's distinct pictures, with the variants that produced each.
  const rows = Object.entries(s.stories).flatMap(([slug, scenes]) =>
    scenes.map((sc, i) => {
      const byRef = new Map<string, { img: Img; variants: VariantKey[] }>();
      for (const v of VARIANTS) {
        const img = sc?.[v.key];
        if (!img) continue;
        const e = byRef.get(img.ref) ?? { img, variants: [] };
        e.variants.push(v.key);
        byRef.set(img.ref, e);
      }
      return { slug, i, errors: sc?.errors ?? [], items: shuffled([...byRef.values()], `${slug}:${i}`) };
    }),
  );
  const total = rows.reduce((n, r) => n + r.items.length, 0);
  const rated = rows.reduce((n, r) => n + r.items.filter((x) => s.ratings[x.img.ref]).length, 0);

  const summary = VARIANTS.map((v) => {
    const imgs = Object.values(s.stories).flatMap((sc) => sc.map((x) => x?.[v.key]).filter((x): x is Img => !!x));
    const mine = imgs.map((x) => s.ratings[x.ref]).filter((x): x is number => typeof x === "number");
    const judge = imgs.map((x) => x.score).filter((x): x is number => typeof x === "number");
    return {
      ...v,
      n: imgs.length,
      mine: avg(mine),
      mine8: mine.length ? Math.round((100 * mine.filter((x) => x >= 8).length) / mine.length) : NaN,
      judge: avg(judge),
      judge8: judge.length ? Math.round((100 * judge.filter((x) => x >= 8).length) / judge.length) : NaN,
    };
  });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold">Лаборатория сходства</h1>
        <p className="text-muted">
          Одни и те же фото, несколько способов нарисовать сцены. Оцени каждую картинку от 1 до 10: насколько это твой ребёнок. Какой способ
          какой, видно только после «Показать результаты».
        </p>
      </header>

      <section className="space-y-3 rounded-3xl bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold">Фото из черновика:</span>
          <select className="rounded-xl border px-3 py-2" value={srcSlug} onChange={(e) => setSrcSlug(e.target.value)} aria-label="Source draft">
            {stories.map((x) => (
              <option key={x.slug} value={x.slug}>
                {x.title}
              </option>
            ))}
          </select>
          <button className="rounded-xl border px-3 py-2 font-bold" onClick={useSource} disabled={busy}>
            Взять фото
          </button>
          {s.source && (
            <span className="text-sm text-muted">
              ✓ {s.source.photoRefs.length} фото, {s.source.name}, возраст {s.source.age ?? "?"}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-bold">Истории:</span>
          {stories.map((x) => (
            <label key={x.slug} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={picked.includes(x.slug)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, x.slug] : p.filter((y) => y !== x.slug)))}
              />
              {x.title}
            </label>
          ))}
        </div>
        <button className="rounded-full bg-accent px-5 py-3 font-bold text-white disabled:opacity-50" onClick={start} disabled={busy || !s.source}>
          {busy ? "Идёт тест…" : "▶ Запустить тест"}
        </button>
        {log.length > 0 && <pre className="max-h-40 overflow-auto rounded-xl bg-black/5 p-2 text-xs whitespace-pre-wrap">{log.join("\n")}</pre>}
      </section>

      {total > 0 && (
        <section className="space-y-4">
          <div className="sticky top-16 z-10 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-white/95 p-3 shadow-sm backdrop-blur">
            <span className="font-bold">
              Оценено {rated} из {total}
            </span>
            <button className="rounded-full border px-4 py-2 font-bold" onClick={() => setReveal((r) => !r)}>
              {reveal ? "Скрыть, какой способ" : "Показать результаты"}
            </button>
          </div>

          {reveal && (
            <table className="w-full overflow-hidden rounded-2xl bg-white text-sm shadow-sm">
              <thead>
                <tr className="bg-black/5 text-left">
                  <th className="p-2">Способ</th>
                  <th className="p-2">Картинок</th>
                  <th className="p-2">Твоя оценка</th>
                  <th className="p-2">Твоих 8+</th>
                  <th className="p-2">Судья</th>
                  <th className="p-2">Судья 8+</th>
                  <th className="p-2">≈ $ за сцену</th>
                </tr>
              </thead>
              <tbody>
                {summary.map((r) => (
                  <tr key={r.key} className="border-t">
                    <td className="p-2 font-bold">{r.label}</td>
                    <td className="p-2">{r.n}</td>
                    <td className="p-2">{fmt(r.mine)}</td>
                    <td className="p-2">{Number.isFinite(r.mine8) ? `${r.mine8}%` : "—"}</td>
                    <td className="p-2">{fmt(r.judge)}</td>
                    <td className="p-2">{Number.isFinite(r.judge8) ? `${r.judge8}%` : "—"}</td>
                    <td className="p-2">{r.cost.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {rows.map((row) => (
            <div key={`${row.slug}:${row.i}`} className="space-y-2 rounded-3xl bg-white p-4 shadow-sm">
              <h2 className="font-bold">
                {stories.find((x) => x.slug === row.slug)?.title} · сцена {row.i + 1}
              </h2>
              <div className="grid gap-4 sm:grid-cols-2">
                {row.items.map(({ img, variants }, k) => (
                  <figure key={img.ref} className="space-y-1">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.url} alt={`Вариант ${k + 1}`} className="w-full rounded-2xl" loading="lazy" />
                    <div className="flex flex-wrap gap-1" role="group" aria-label={`Оценка варианта ${k + 1}`}>
                      {Array.from({ length: 10 }, (_, n) => n + 1).map((n) => (
                        <button
                          key={n}
                          onClick={() => rate(img.ref, n)}
                          aria-pressed={s.ratings[img.ref] === n}
                          className={`h-9 w-9 rounded-lg border text-sm font-bold ${s.ratings[img.ref] === n ? "bg-accent text-white" : ""}`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                    {reveal && (
                      <figcaption className="text-xs text-muted">
                        {variants.map((v) => VARIANTS.find((x) => x.key === v)?.label).join(" = ")} · судья {img.score ?? "—"}
                        {img.why ? ` (${img.why})` : ""}
                      </figcaption>
                    )}
                  </figure>
                ))}
              </div>
              {reveal && row.errors.length > 0 && <p className="text-xs text-red-600">{row.errors.join(" · ")}</p>}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
