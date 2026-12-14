import type { Metadata } from "next";
import StudioLogin from "@/components/StudioLogin";

export const metadata: Metadata = { title: "Studio", robots: { index: false, follow: false } };

export default function StudioPage() {
  return (
    <div className="mx-auto max-w-md px-4 py-14">
      <div className="card p-8">
        <p className="text-4xl">🎬</p>
        <h1 className="mt-3 font-display text-3xl font-bold">Studio</h1>
        <p className="mt-2 text-muted">For the team. Enter the studio key to unlock the movie tools on this browser.</p>
        <StudioLogin />
        <p className="mt-5 text-sm text-muted">
          Then open the <a className="font-bold underline" href="/studio/orders">order desk</a>.
        </p>
      </div>
    </div>
  );
}
