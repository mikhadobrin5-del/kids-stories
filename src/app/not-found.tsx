import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-20 text-center">
      <p className="text-7xl">🛸</p>
      <h1 className="mt-4 font-display text-3xl font-bold">This page flew off to another galaxy</h1>
      <p className="mt-2 text-muted">Let&apos;s get you back to the adventures.</p>
      <Link href="/" className="btn btn-primary mt-6">
        Back home
      </Link>
    </div>
  );
}
