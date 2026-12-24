import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";

// Task 13: the free trailer as a video file made on our server. Storage is a map in memory; the render is real
// (ffmpeg-static), on a tiny plan, so the test proves the MP4 really comes out.
const { files, erased, hooks } = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  erased: [] as string[][],
  hooks: { beforeMp4: null as null | (() => Promise<void>), failErase: 0 },
}));
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  storePreviewFile: async (id: string, ext: string, body: Uint8Array) => {
    if (ext === "mp4" && hooks.beforeMp4) await hooks.beforeMp4();
    const ref = `b2:previews/${id}.${ext}`;
    files.set(ref, body);
    return ref;
  },
  toUrl: async (ref: string, _s?: number, as?: string) =>
    ref.startsWith("b2:") ? `https://files.test/${encodeURIComponent(ref)}${as ? `?as=${as}` : ""}` : ref,
  eraseStored: async (_refs: string[], _p?: string, ids: string[] = []) => {
    if (hooks.failErase > 0) {
      hooks.failErase--;
      throw new Error("storage is down");
    }
    erased.push(ids);
    return ids.length;
  },
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));

import { GET as fileOf } from "@/app/api/trailer/file/route";
import { GET as status, POST as create } from "@/app/api/trailer/route";
import { erasePreview, finishPreviewErasures } from "@/lib/privacy";
import { MAX_TRIES, PlanIn, namesIn, renderTrailer, sniff, trailerFor } from "@/lib/trailer";
import { ffmpegArgs } from "@/lib/trailer-render";

const DRAFT = "0123456789abcdef0123";
const SCENE = "https://v3.fal.media/files/scene-1.jpg";
const CLIP = "https://v3.fal.media/files/clip-1.mp4";
const bin = ffmpegStatic!;
let dir = "";
const input: Record<string, Uint8Array> = {};
const realFetch = globalThis.fetch;

/** Small real inputs, made by ffmpeg itself. */
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "trailer-test-"));
  const make = (name: string, ...args: string[]) => {
    execFileSync(bin, ["-y", "-loglevel", "error", ...args, path.join(dir, name)]);
    input[name] = new Uint8Array(readFileSync(path.join(dir, name)));
  };
  make("card.jpg", "-f", "lavfi", "-i", "color=c=navy:s=1280x720", "-frames:v", "1");
  make("scene.jpg", "-f", "lavfi", "-i", "testsrc=s=1024x768", "-frames:v", "1");
  make("layer.png", "-f", "lavfi", "-i", "color=c=black@0.0:s=1280x720,format=rgba", "-frames:v", "1");
  make("clip.mp4", "-f", "lavfi", "-i", "testsrc=s=640x360:r=24:d=1", "-pix_fmt", "yuv420p");
  make("audio.wav", "-f", "lavfi", "-i", "sine=f=440:d=4", "-ac", "1", "-ar", "22050");
  // The render fetches its inputs: stored files from the map, scene pictures and clips from "fal".
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url);
    const body = u.startsWith("https://files.test/")
      ? files.get(decodeURIComponent(u.slice(19).split("?")[0]))
      : u === SCENE
        ? input["scene.jpg"]
        : u === CLIP
          ? input["clip.mp4"]
          : undefined;
    return body ? new Response(body as BodyInit) : new Response("missing", { status: 404 });
  }) as typeof fetch;
}, 60_000);
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  setKvForTests(new MemoryKv());
  files.clear();
  erased.length = 0;
});

const plan = {
  story: "ocean-quest",
  segments: [
    { kind: "card", file: "intro", ms: 1000 },
    { kind: "still", ref: SCENE, overlay: "o0", ms: 1500, zoomIn: true },
    { kind: "clip", ref: CLIP, overlay: "o1", ms: 1200 },
    { kind: "card", file: "outro", ms: 1000 },
  ],
};
let ip = 0;
function form(p: object = plan, skip = "") {
  const f = new FormData();
  f.set("plan", JSON.stringify(p));
  const parts: Record<string, string> = { intro: "card.jpg", outro: "card.jpg", o0: "layer.png", o1: "layer.png", audio: "audio.wav" };
  for (const [name, file] of Object.entries(parts)) if (name !== skip) f.set(name, new Blob([input[file] as BlobPart]), file);
  return f;
}
const post = (f: FormData, draft = DRAFT) =>
  new Request("https://site.test/api/trailer", {
    method: "POST",
    headers: { host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.9.0.${++ip}`, "x-draft": draft },
    body: f,
  });
const get = (path: string) => new Request(`https://site.test${path}`);

describe("the trailer as a video file (task 13)", () => {
  it("accepts only a plan it can make: cards at the ends, at most two clips, preview pictures, a known story", () => {
    expect(PlanIn.safeParse(plan).success).toBe(true);
    expect(namesIn(PlanIn.parse(plan)).sort()).toEqual(["audio", "intro", "o0", "o1", "outro"]);
    const bad = (change: object) => PlanIn.safeParse({ ...plan, ...change }).success;
    expect(bad({ story: "no-such-story" })).toBe(false);
    expect(bad({ segments: plan.segments.slice(1) })).toBe(false); // no title card
    expect(bad({ segments: [plan.segments[0], plan.segments[2], plan.segments[2], plan.segments[2], plan.segments[3]] })).toBe(false); // 3 clips
    expect(bad({ segments: [plan.segments[0], { ...plan.segments[1], ref: "b2:photos/abc.jpg" }, plan.segments[3]] })).toBe(false); // the family's photo
    expect(bad({ segments: [plan.segments[0], { ...plan.segments[1], ref: "https://evil.test/x.jpg" }, plan.segments[3]] })).toBe(false);
  });

  it("checks each sent file by its first bytes", () => {
    expect(sniff("intro", input["card.jpg"])).toBe("jpg");
    expect(sniff("o0", input["layer.png"])).toBe("png");
    expect(sniff("audio", input["audio.wav"])).toBe("wav");
    expect(sniff("audio", input["card.jpg"])).toBeNull();
    expect(sniff("o0", new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });

  it("crossfades segments at their start times and ends with the soundtrack trimmed to the video", () => {
    const args = ffmpegArgs(
      {
        audio: "a",
        segments: [
          { kind: "card", image: "i", ms: 1000 },
          { kind: "still", image: "s", overlay: "o", ms: 2000, zoomIn: false },
          { kind: "card", image: "e", ms: 1000 },
        ],
      },
      (n) => `/in/${n}`,
      "/out.mp4",
    );
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("xfade=transition=fade:duration=0.800:offset=1.000");
    expect(graph).toContain("offset=3.000");
    expect(graph).toContain("atrim=duration=4.000");
    expect(args.at(-1)).toBe("/out.mp4");
  });

  it("makes the MP4 after the page has gone: the link shows it, as a download too, on any device", async () => {
    const r = await create(post(form()));
    expect(r.status).toBe(200);
    const { token, url, seconds } = (await r.json()) as { token: string; url: string; seconds: number };
    expect(url).toBe(`/trailer?t=${token}`);
    expect(seconds).toBe(5);
    expect(await (await status(get(`/api/trailer?t=${token}`))).json()).toMatchObject({ status: "making", story: "ocean-quest" });
    expect((await fileOf(get(`/api/trailer/file?t=${token}`))).status).toBe(404); // not made yet
    // The render (normally run after the answer, or by the next look at the link).
    const job = await renderTrailer(token);
    expect(job?.status).toBe("done");
    const mp4 = files.get(job!.result)!;
    expect(String.fromCharCode(...mp4.slice(4, 8))).toBe("ftyp");
    expect(await (await status(get(`/api/trailer?t=${token}`))).json()).toMatchObject({ status: "done" });
    const dl = await fileOf(get(`/api/trailer/file?t=${token}&download=1`));
    expect(dl.status).toBe(302);
    expect(dl.headers.get("location")).toContain("as=our-trailer.mp4");
    // A second render of the same link does nothing.
    expect((await renderTrailer(token))?.result).toBe(job!.result);
  }, 60_000);

  it("refuses a missing layer, a fake file, or a sixth video of the same preview", async () => {
    expect((await create(post(form(plan, "audio")))).status).toBe(400);
    const fake = form();
    fake.set("o0", new Blob(["not a picture"]), "o0.png");
    expect((await create(post(fake))).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await create(post(form()))).status).toBe(200);
    const sixth = await create(post(form()));
    expect(sixth.status).toBe(409);
    expect(await sixth.json()).toMatchObject({ code: "limit" });
  });

  it("deleting the preview deletes its videos and their files, and the link stops working", async () => {
    const { token } = (await (await create(post(form()))).json()) as { token: string };
    const job = await renderTrailer(token);
    await erasePreview([], [], DRAFT);
    const ids = erased.flat();
    for (const id of job!.files) expect(ids).toContain(id); // layers, soundtrack and the MP4, by their ids
    expect(await trailerFor(token)).toBeNull();
    expect((await status(get(`/api/trailer?t=${token}`))).status).toBe(404);
    expect((await fileOf(get(`/api/trailer/file?t=${token}`))).status).toBe(404);
    expect((await create(post(form()))).status).toBe(410);
  }, 60_000);

  it("a video stored just as the preview is deleted is removed; if that fails, the daily cron removes it (Codex review)", async () => {
    const { token } = (await (await create(post(form()))).json()) as { token: string };
    hooks.beforeMp4 = async () => {
      await erasePreview([], [], DRAFT); // the family deletes the preview while the MP4 is being saved
      hooks.failErase = 1; // and the storage fails on the late clean-up
    };
    try {
      expect((await renderTrailer(token))?.status).not.toBe("done");
    } finally {
      hooks.beforeMp4 = null;
    }
    const mp4 = [...files.keys()].find((k) => k.endsWith(".mp4"))!;
    const id = mp4.slice("b2:previews/".length, -".mp4".length);
    const times = () => erased.flat().filter((x) => x === id).length;
    expect(times()).toBe(1); // the deletion ran before the file existed; the late delete failed...
    expect(await finishPreviewErasures()).toBeGreaterThan(0); // ...so the daily cron deletes it
    expect(times()).toBe(2);
  }, 60_000);

  it("a render that fails is tried again by the next look, at most MAX_TRIES times", async () => {
    const broken = { ...plan, segments: [plan.segments[0], { ...plan.segments[1], ref: "https://v3.fal.media/files/gone.jpg" }, plan.segments[3]] };
    const { token } = (await (await create(post(form(broken)))).json()) as { token: string };
    for (let i = 1; i <= MAX_TRIES; i++) {
      const j = await renderTrailer(token, Date.now() + i);
      expect(j?.attempts).toBe(i);
      expect(j?.status).toBe(i < MAX_TRIES ? "queued" : "failed");
    }
    expect((await renderTrailer(token))?.attempts).toBe(MAX_TRIES);
    expect(await (await status(get(`/api/trailer?t=${token}`))).json()).toMatchObject({ status: "failed" });
  });
});
