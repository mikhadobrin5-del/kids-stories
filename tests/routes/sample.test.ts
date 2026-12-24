import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { filmCaptions } from "@/lib/production";
import { getStory } from "@/lib/stories";

// A fake fal: the compose queue, storage for the captions, and the metadata endpoint.
const { fal, calls } = vi.hoisted(() => {
  const calls: { submit: unknown[][]; upload: Blob[] } = { submit: [], upload: [] };
  const fal = {
    status: "IN_PROGRESS",
    submitError: null as null | Error,
    queue: {
      submit: async (...args: unknown[]) => {
        calls.submit.push(args);
        if (fal.submitError) throw fal.submitError;
        return { request_id: "0b5e8c1a-7d2f-4c3e-9a10-6f2d8e4b1c77" };
      },
      status: async () => ({ status: fal.status }),
      result: async () => ({ data: { video_url: { url: "https://v3.fal.media/files/movie.mp4" } } }),
    },
    storage: {
      upload: async (b: Blob) => {
        calls.upload.push(b);
        return "https://v3.fal.media/files/captions.vtt";
      },
    },
    subscribe: async () => ({
      data: { media: { container: "mp4", codec: "h264", duration: 50, resolution: { width: 1280, height: 720 }, fps: 24, audio: { codec: "aac" } } },
    }),
  };
  return { fal, calls };
});
vi.mock("@/lib/music-fit", () => ({ fitMusic: async (url: string, ms: number) => `${url}#${ms}` })); // see music-fit.test.ts
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), falClient: () => fal }));

import { GET, POST } from "@/app/api/studio/sample/route";
import { spentToday } from "@/lib/budget";

const story = getStory("ocean-quest")!;
const n = story.scenes.length;
const clips = Array.from({ length: n }, (_, i) => `https://v3.fal.media/files/shot-${i}.mp4`);
const lines = Array.from({ length: n }, (_, i) => `https://v3.fal.media/files/line-${i}.mp3`);
let ip = 0;
const headers = () => ({ "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.9.0.${++ip}` });
const post = (body: unknown) => new Request("https://site.test/api/studio/sample", { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (q: string) => new Request(`https://site.test/api/studio/sample?${q}`, { headers: headers() });

beforeEach(() => {
  setKvForTests(new MemoryKv());
  calls.submit.length = 0;
  calls.upload.length = 0;
  fal.status = "IN_PROGRESS";
  fal.submitError = null;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("studio sample movie", () => {
  it("composes the film exactly like a paid master, with captions that say the name", async () => {
    const r = await POST(post({ story: "ocean-quest", name: "Max", lang: "en", clips, lines }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ requestId: "0b5e8c1a-7d2f-4c3e-9a10-6f2d8e4b1c77", captions: "https://v3.fal.media/files/captions.vtt" });
    const [model, opts] = calls.submit[0] as [string, { input: { tracks: { id: string; keyframes: { url: string; timestamp: number }[] }[] } }];
    expect(model).toMatch(/ffmpeg-api\/compose/);
    const tracks = Object.fromEntries(opts.input.tracks.map((t) => [t.id, t.keyframes]));
    expect(tracks.picture.map((k) => k.url)).toEqual(clips);
    expect(tracks.picture.map((k) => k.timestamp)).toEqual(clips.map((_, i) => i * 10_000));
    expect(tracks.narration.map((k) => k.timestamp)).toEqual(lines.map((_, i) => i * 10_000 + 500));
    expect(tracks.music[0].url).toBe(`${story.music!.url}#${clips.length * 10_000}`); // cut to the film's length
    const vtt = await calls.upload[0].text();
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain(story.scenes[0].caption.replaceAll("{name}", "Max"));
    expect(await spentToday("studio")).toBe(5);
  });

  it("refuses an incomplete film and charges nothing", async () => {
    const r = await POST(post({ story: "ocean-quest", name: "Max", clips: clips.slice(1), lines }));
    expect(r.status).toBe(400);
    expect(calls.submit).toHaveLength(0);
    expect(await spentToday("studio")).toBe(0);
    const bad = await POST(post({ story: "ocean-quest", name: "Max", clips: clips.map(() => "https://evil.test/x.mp4"), lines }));
    expect(bad.status).toBe(400);
  });

  it("gives the money back when fal refused the job", async () => {
    fal.submitError = Object.assign(new Error("Unprocessable"), { status: 422 });
    const r = await POST(post({ story: "ocean-quest", name: "Max", clips, lines }));
    expect(r.status).toBe(502);
    expect(await spentToday("studio")).toBe(0);
  });

  it("is locked without the studio cookie when STUDIO_KEY is set", async () => {
    vi.stubEnv("STUDIO_KEY", "k");
    expect((await POST(post({ story: "ocean-quest", name: "Max", clips, lines }))).status).toBe(401);
    expect((await GET(get("id=0b5e8c1a-7d2f-4c3e-9a10-6f2d8e4b1c77&story=ocean-quest"))).status).toBe(401);
    expect(calls.submit).toHaveLength(0);
  });

  it("reports progress, then the file with the master's automatic checks", async () => {
    expect(await (await GET(get("id=0b5e8c1a-7d2f-4c3e-9a10-6f2d8e4b1c77&story=ocean-quest"))).json()).toEqual({ state: "pending" });
    fal.status = "COMPLETED";
    const done = await (await GET(get("id=0b5e8c1a-7d2f-4c3e-9a10-6f2d8e4b1c77&story=ocean-quest"))).json();
    expect(done.state).toBe("done");
    expect(done.url).toBe("https://v3.fal.media/files/movie.mp4");
    expect(done.qc).toEqual({ ok: true, notes: [] });
    expect((await GET(get("id=nope&story=ocean-quest"))).status).toBe(400);
  });
});

describe("film captions", () => {
  it("shows each line while it is spoken, escaped for WebVTT", () => {
    const vtt = filmCaptions(["Max & the <turtle>", "Second  line"]);
    expect(vtt).toBe(
      ["WEBVTT", "", "1", "00:00:00.500 --> 00:00:09.750", "Max &amp; the &lt;turtle&gt;", "", "2", "00:00:10.500 --> 00:00:19.750", "Second line", ""].join("\n"),
    );
  });
});
