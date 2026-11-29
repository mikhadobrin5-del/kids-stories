import type { Metadata } from "next";
import Link from "next/link";
import { Nunito } from "next/font/google";
import { BRAND } from "@/lib/offers";
import "./globals.css";

const nunito = Nunito({ variable: "--font-nunito", subsets: ["latin"] });

export const metadata: Metadata = {
  title: `${BRAND} · Your child, the hero of their own animated movie`,
  description:
    "Upload one photo and see your child star in an animated adventure. Free preview before you pay.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${nunito.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col font-sans">
        <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-4">
          <Link href="/" className="text-lg font-extrabold tracking-tight">
            🎬 {BRAND}
          </Link>
          <Link href="/#stories" className="rounded-full bg-accent px-4 py-2 text-sm font-bold text-white">
            Create a movie
          </Link>
        </header>
        <main className="flex-1">{children}</main>
        <footer className="mx-auto w-full max-w-5xl px-4 py-10 text-sm text-muted">
          <div className="flex flex-wrap gap-4">
            <span>© 2026 {BRAND}</span>
            <Link href="/privacy" className="underline">Photos &amp; privacy</Link>
            <a href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "hello@example.com"}`} className="underline">
              Contact
            </a>
          </div>
        </footer>
      </body>
    </html>
  );
}
