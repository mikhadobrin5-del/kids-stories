import Link from "next/link";

export default function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl px-4 pt-8 pb-16">
      <Link href="/" className="inline-flex min-h-11 items-center text-sm font-bold text-muted hover:text-foreground">
        ← Home
      </Link>
      <div className="card mt-2 p-6 sm:p-10">
        <h1 className="font-display text-3xl font-bold sm:text-4xl">{title}</h1>
        <p className="mt-2 text-sm text-muted">Last updated: {updated}</p>
        <div className="legal mt-4 text-[17px] text-foreground/90">{children}</div>
      </div>
    </article>
  );
}
