import type { Metadata } from "next";
import { redirect } from "next/navigation";
import FindOrder from "@/components/FindOrder";
import { FAMILY_ENABLED, SUPPORT_EMAIL } from "@/lib/offers";

export const metadata: Metadata = { title: "Find my order", robots: { index: false } };

export default function FindOrderPage() {
  if (FAMILY_ENABLED) redirect("/family");
  return (
    <div className="mx-auto max-w-md px-4 py-12 text-center">
      <h1 className="font-display text-3xl font-bold sm:text-4xl">Find my order</h1>
      <p className="mt-3 text-muted">
        Type the email address you ordered with. We&apos;ll email that address your order&apos;s status page and, once it&apos;s ready, the link to your
        movie.
      </p>
      <div className="card mt-6 p-6">
        <FindOrder />
      </div>
      {SUPPORT_EMAIL && (
        <p className="mt-6 text-sm text-muted">
          Still stuck? Write to{" "}
          <a href={`mailto:${SUPPORT_EMAIL}`} className="font-bold underline">
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      )}
    </div>
  );
}
