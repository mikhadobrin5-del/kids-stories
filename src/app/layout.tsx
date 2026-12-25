import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { Fredoka, Nunito } from "next/font/google";
import { BRAND, COMPANY, GIFTS_ENABLED, MY_ORDERS, SUPPORT_EMAIL } from "@/lib/offers";
import { sales } from "@/lib/sales";
import "./globals.css";

const nunito = Nunito({ variable: "--font-nunito", subsets: ["latin", "cyrillic"] });
const fredoka = Fredoka({ variable: "--font-fredoka", subsets: ["latin"] });

const description =
  "Upload one photo and see your child star in their own animated adventure. Free preview in about two minutes, before you pay.";

export const metadata: Metadata = {
  metadataBase: process.env.NEXT_PUBLIC_SITE_URL ? new URL(process.env.NEXT_PUBLIC_SITE_URL) : undefined,
  title: { default: `${BRAND} · Your child, the hero of their own animated movie`, template: `%s · ${BRAND}` },
  description,
  openGraph: { title: `${BRAND} · Your child stars in their own animated movie`, description, siteName: BRAND, type: "website" },
  twitter: { card: "summary_large_image" },
  appleWebApp: { title: BRAND, statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#fff8f1",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${nunito.variable} ${fredoka.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <header className="sticky top-0 print:hidden z-40 border-b border-black/5 bg-background/80 pt-[env(safe-area-inset-top)] backdrop-blur-md">
          <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4">
            <Link href="/" className="flex items-center gap-2" aria-label={`${BRAND} home`}>
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-accent to-accent-2 text-lg shadow-md shadow-accent-2/30">
                🎬
              </span>
              <span className="font-display text-lg font-bold tracking-tight sm:text-xl">{BRAND}</span>
            </Link>
            <nav className="flex items-center gap-1 sm:gap-5">
              <Link href="/#how" className="hidden text-sm font-bold text-muted hover:text-foreground md:block">
                How it works
              </Link>
              <Link href="/#pricing" className="hidden text-sm font-bold text-muted hover:text-foreground md:block">
                Pricing
              </Link>
              <Link href="/#faq" className="hidden text-sm font-bold text-muted hover:text-foreground md:block">
                FAQ
              </Link>
              {/* The page's own button is the one call to action; the header only helps a family find its order. */}
              <Link href={MY_ORDERS.href} className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-extrabold text-accent hover:text-foreground">
                {MY_ORDERS.label}
              </Link>
            </nav>
          </div>
        </header>

        <main className="flex-1">{children}</main>

        <footer id="site-footer" className="print:hidden border-t border-black/5 bg-white/60">
          <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 pt-10 pb-10 text-sm text-muted sm:grid-cols-2">
            <div>
              <p className="font-display text-lg font-bold text-foreground">🎬 {BRAND}</p>
              <p className="mt-1 max-w-xs">Personalized animated movies where your child is the hero.</p>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 sm:justify-end">
              <Link href="/#faq" className="hover:text-foreground">
                FAQ
              </Link>
              <Link href={MY_ORDERS.href} className="hover:text-foreground">
                {MY_ORDERS.label}
              </Link>
              {GIFTS_ENABLED && sales().open && (
                <Link href="/gift" className="hover:text-foreground">
                  Give as a gift
                </Link>
              )}
              <Link href="/privacy" className="hover:text-foreground">
                Privacy Policy
              </Link>
              <Link href="/terms" className="hover:text-foreground">
                Terms of Service
              </Link>
              {SUPPORT_EMAIL && (
                <a href={`mailto:${SUPPORT_EMAIL}`} className="hover:text-foreground">
                  Contact
                </a>
              )}
            </div>
            <p className="text-xs sm:col-span-2">
              © 2026 {COMPANY} All rights reserved. {BRAND} is a service of {COMPANY}
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
