"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

// The phone's bottom button (audit task 09): it appears only once the page's main button has scrolled out of view,
// and steps aside while the story cards are on screen (they are buttons themselves, and it used to cover one), while
// the keyboard is open, and at the end of the page (the last call to action and the footer are watched too).

/** The keyboard is open when the visible viewport is much shorter than the layout viewport. */
const keyboardOpen = () => !!window.visualViewport && window.innerHeight - window.visualViewport.height > 150;

export default function StickyCta({ href, label, watch }: { href: string; label: string; watch: string[] }) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const seen = new Map<Element, boolean>();
    const targets = watch.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
    if (!targets.length || !("IntersectionObserver" in window)) return;
    let keyboard = false;
    const decide = () => setShow(!keyboard && ![...seen.values()].some(Boolean));
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set(e.target, e.isIntersecting);
      decide();
    });
    targets.forEach((t) => io.observe(t));
    const onResize = () => {
      keyboard = keyboardOpen();
      decide();
    };
    window.visualViewport?.addEventListener("resize", onResize);
    return () => {
      io.disconnect();
      window.visualViewport?.removeEventListener("resize", onResize);
    };
  }, [watch]);

  return (
    <div
      data-testid="sticky-cta"
      data-shown={show ? "1" : "0"}
      aria-hidden={!show}
      className={`pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-black/5 bg-white/90 px-4 pt-3 backdrop-blur-md transition-transform duration-300 sm:hidden ${
        show ? "translate-y-0" : "pointer-events-none translate-y-full"
      }`}
    >
      <Link href={href} tabIndex={show ? 0 : -1} className="btn btn-primary w-full text-lg">
        {label}
      </Link>
    </div>
  );
}
