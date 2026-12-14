import type { Metadata } from "next";
import { Suspense } from "react";
import OrderDesk from "@/components/OrderDesk";

export const metadata: Metadata = { title: "Orders · Studio", robots: { index: false, follow: false } };

export default function OrdersPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10">
      <h1 className="mb-6 font-display text-3xl font-bold">🎬 Orders</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <OrderDesk />
      </Suspense>
    </div>
  );
}
