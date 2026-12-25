"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useState } from "react";

// Test branch only: a blind 1–10 rating of the frames. The pictures and marks live in this browser (localStorage).
type Item = { url: string; key: string; method: string; mark?: number };
type Test = { sheet: Item[]; frames: Item[] };
const KEY = "tmm:hero-test";

export default function HeroTest() {
  const [test, setTest] = useState<Test | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setTest(JSON.parse(localStorage.getItem(KEY) ?? "null")), 0);
    return () => clearTimeout(t);
  }, []);
  const mark = (part: keyof Test, i: number, n: number) => {
    if (!test) return;
    const next = { ...test, [part]: test[part].map((x, j) => (j === i ? { ...x, mark: n } : x)) };
    localStorage.setItem(KEY, JSON.stringify(next));
    setTest(next);
  };
  if (!test) return <p className="p-10 text-center">Здесь пока ничего нет.</p>;
  const all = [...test.frames, ...test.sheet];
  const left = all.filter((x) => !x.mark).length;
  const row = (part: keyof Test) =>
    test[part].map((x, i) => (
      <figure key={x.url} className="card overflow-hidden">
        <img src={x.url} alt={`Картинка ${i + 1}`} className="w-full" />
        <figcaption className="flex flex-wrap items-center gap-1.5 p-3">
          <span className="mr-2 font-bold">№ {i + 1}</span>
          {Array.from({ length: 10 }, (_, k) => k + 1).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => mark(part, i, n)}
              aria-pressed={x.mark === n}
              className={`size-9 rounded-lg border font-bold ${x.mark === n ? "bg-foreground text-white" : "bg-white"}`}
            >
              {n}
            </button>
          ))}
        </figcaption>
      </figure>
    ));
  return (
    <div className="mx-auto grid max-w-3xl gap-6 px-4 py-8">
      <h1 className="font-display text-3xl font-bold">Насколько похож?</h1>
      <p>Поставь каждой картинке оценку от 1 до 10: 1 это чужой ребёнок, 10 это точно он. {left ? `Осталось: ${left}.` : "Готово, спасибо! Напиши в чат «готово»."}</p>
      {row("frames")}
      <h2 className="font-display text-2xl font-bold">Портреты героя</h2>
      {row("sheet")}
    </div>
  );
}
