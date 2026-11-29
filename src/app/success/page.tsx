import Link from "next/link";

export default function Success() {
  return (
    <div className="mx-auto max-w-xl px-4 py-20 text-center">
      <p className="text-6xl">🎬</p>
      <h1 className="mt-4 text-3xl font-extrabold">Your movie is in production!</h1>
      <p className="mt-4 text-lg text-muted">
        Thank you! We&apos;ve emailed your receipt. Your private viewing link and download will arrive within 48 hours.
        Need a change? Just reply to that email.
      </p>
      <Link href="/" className="mt-8 inline-block rounded-full bg-accent px-6 py-3 font-bold text-white">
        Back to the stories
      </Link>
    </div>
  );
}
