import type { Metadata } from "next";
import HeroTest from "@/components/HeroTest";

export const metadata: Metadata = { title: "Тест героя", robots: { index: false, follow: false } };

export default function LabPage() {
  return <HeroTest />;
}
