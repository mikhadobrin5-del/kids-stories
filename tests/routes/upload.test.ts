import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";

// Task 10: photo uploads, checked by their bytes and stored without hidden data, and the photo step's anonymous
// per-device counters. Without B2 photos go to fal storage: a fake that keeps what it was given.
const store = vi.hoisted(() => ({ files: [] as File[], fail: false }));
vi.mock("@/lib/ai", async (orig) => ({
  ...(await orig<typeof import("@/lib/ai")>()),
  falClient: () => ({
    storage: {
      upload: async (f: File) => {
        if (store.fail) throw new Error("storage down");
        store.files.push(f);
        return `https://v3.fal.media/files/photo-${store.files.length}.jpg`;
      },
    },
  }),
}));

import { POST as events } from "@/app/api/events/route";
import { POST as upload } from "@/app/api/upload/route";
import { dayReport, deviceOf, trackSpend } from "@/lib/analytics";

const DRAFT = "0123456789abcdef0123";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const today = () => new Date().toISOString().slice(0, 10);
let ip = 0;
const headers = (ua: string, draft = DRAFT) => ({ host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.7.0.${++ip}`, "user-agent": ua, "x-draft": draft });

function send(bytes: Uint8Array, type: string, ua = IPHONE, draft = DRAFT) {
  const form = new FormData();
  form.append("photo", new File([bytes as BlobPart], "photo.jpg", { type }));
  return upload(new Request("https://site.test/api/upload", { method: "POST", headers: headers(ua, draft), body: form }));
}
const event = (body: unknown, ua = IPHONE, draft = DRAFT) =>
  events(new Request("https://site.test/api/events", { method: "POST", headers: { ...headers(ua, draft), "content-type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
  setKvForTests(new MemoryKv());
  store.files.length = 0;
  store.fail = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.restoreAllMocks();
});

describe("photo upload (task 10)", () => {
  it("stores the photo without its EXIF (GPS, camera) and counts it for the device", async () => {
    const r = await send(new Uint8Array(readFileSync("tests/fixtures/exif.jpg")), "image/jpeg");
    expect(r.status).toBe(200);
    expect((await r.json()).ref).toMatch(/^https:\/\/v3\.fal\.media\//);
    const kept = Buffer.from(await store.files[0].arrayBuffer());
    expect(kept.includes("Exif")).toBe(false);
    expect(kept.includes("PhoneMaker")).toBe(false);
    expect(store.files[0].type).toBe("image/jpeg");
    const u = (await dayReport(today(), "test")).uploads;
    expect(u.devices.ios.ok).toBe(1);
    expect(u.photosOk).toBe(1);
  });

  it("refuses a file that only claims to be a photo, and says why in the counters", async () => {
    const r = await send(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/jpeg", WINDOWS);
    expect(r.status).toBe(400);
    expect(store.files).toHaveLength(0);
    const u = (await dayReport(today(), "test")).uploads;
    expect(u.devices.windows.failed).toBe(1);
    expect(u.reasons["failed:type"]).toBe(1);
  });

  it("a storage failure is a 502 the family can retry, counted as such", async () => {
    store.fail = true;
    const r = await send(new Uint8Array(readFileSync("tests/fixtures/meta.png")), "image/png");
    expect(r.status).toBe(502);
    expect((await dayReport(today(), "test")).uploads.reasons["failed:store"]).toBe(1);
  });

  it("the cost of one accepted photo is the free previews' spend over the photos stored", async () => {
    for (const d of ["0123456789abcdef0001", "0123456789abcdef0002"]) await send(new Uint8Array(readFileSync("tests/fixtures/exif.jpg")), "image/jpeg", IPHONE, d);
    await send(new Uint8Array(readFileSync("tests/fixtures/meta.png")), "image/png", IPHONE, "0123456789abcdef0002"); // a second photo
    await trackSpend("scenes", 24, { draftId: "0123456789abcdef0001", mode: "test", pot: "free" });
    await trackSpend("film", 42, { mode: "test", pot: "studio" }); // the team's tools don't count
    const u = (await dayReport(today(), "test")).uploads;
    expect(u.devices.ios.ok).toBe(2); // once per preview
    expect(u.photosOk).toBe(3);
    expect(u.freeCostCents).toBe(24);
    expect(u.centsPerAcceptedPhoto).toBe(8);
  });
});

describe("photo step events from the browser (task 10)", () => {
  it("counts a preview's first photo once per device, with known reasons only", async () => {
    expect((await event({ event: "started" })).status).toBe(204);
    await event({ event: "started" }); // the same preview again
    await event({ event: "started" }, WINDOWS, "0123456789abcdef0009");
    await event({ event: "rejected", reason: "heic" }, WINDOWS, "0123456789abcdef0009");
    await event({ event: "rejected", reason: "Max's birthday.heic" }, WINDOWS, "0123456789abcdef0009"); // free text is dropped
    await event({ event: "heic" }, WINDOWS, "0123456789abcdef0009");
    const u = (await dayReport(today(), "test")).uploads;
    expect(u.devices.ios.started).toBe(1);
    expect(u.devices.windows).toMatchObject({ started: 1, rejected: 1, heic: 1 });
    expect(u.reasons["rejected:heic"]).toBe(1);
    expect(Object.values(u.reasons).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("refuses events the server counts itself, and unknown ones", async () => {
    expect((await event({ event: "ok" })).status).toBe(400);
    expect((await event({ event: "photo", url: "https://x" })).status).toBe(400);
    expect((await dayReport(today(), "test")).uploads.devices.ios.ok).toBe(0);
  });

  it("knows the device class without keeping the user agent", () => {
    expect(deviceOf(IPHONE)).toBe("ios");
    expect(deviceOf(WINDOWS)).toBe("windows");
    expect(deviceOf("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36")).toBe("android");
    expect(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15")).toBe("mac-safari");
    expect(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36")).toBe("mac-other");
    expect(deviceOf(null)).toBe("other");
  });
});
