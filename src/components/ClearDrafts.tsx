"use client";

import { useEffect } from "react";

/** After a successful order, forget the saved preview drafts on this device. */
export default function ClearDrafts() {
  useEffect(() => {
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith("tmm:draft:"))
        .forEach((k) => localStorage.removeItem(k));
    } catch {
      /* ignore */
    }
  }, []);
  return null;
}
