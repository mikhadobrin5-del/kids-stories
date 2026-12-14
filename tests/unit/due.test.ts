import { describe, expect, it } from "vitest";
import { dueText } from "@/components/DueBy";

describe("delivery deadline (task 03)", () => {
  it("is 48 hours from now in the parent's own time zone, with the zone named", () => {
    const now = Date.parse("2026-12-13T13:41:00Z");
    expect(dueText(48, now, "en-US", "Asia/Saigon")).toBe("Tue, Dec 15, 8:41 PM GMT+7");
    expect(dueText(48, now, "en-US", "America/Toronto")).toBe("Tue, Dec 15, 8:41 AM EST");
  });
});
