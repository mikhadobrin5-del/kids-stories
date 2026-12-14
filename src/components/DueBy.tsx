"use client";

import { useSyncExternalStore } from "react";

// "Tue, Dec 15, 9:41 PM GMT+7": the delivery deadline for an order placed now, in the parent's own time zone.
// Rendered only in the browser (the server can't know the time zone), refreshed every minute.

const subscribe = (tick: () => void) => {
  const t = setInterval(tick, 60_000);
  return () => clearInterval(t);
};
const minute = () => Math.floor(Date.now() / 60_000);

export function dueText(hours: number, nowMs: number, locale?: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(locale ?? "en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(nowMs + hours * 3600_000));
}

export default function DueBy({ hours }: { hours: number }) {
  const m = useSyncExternalStore(subscribe, minute, () => 0);
  if (!m) return null;
  return <>{dueText(hours, m * 60_000)}</>;
}
