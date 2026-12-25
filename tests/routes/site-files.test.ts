import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The bucket: a map of keys, behind the S3 client's `send`.
const bucket = new Map<string, Uint8Array>();
let down = false;
vi.mock("@aws-sdk/client-s3", async (original) => {
  const real = await original<typeof import("@aws-sdk/client-s3")>();
  class S3Client {
    async send(cmd: { input: { Key: string; Body?: Uint8Array } }) {
      if (down) throw Object.assign(new Error("denied"), { name: "Forbidden", $metadata: { httpStatusCode: 403 } });
      if (cmd instanceof real.PutObjectCommand) return void bucket.set(cmd.input.Key, cmd.input.Body as Uint8Array);
      if (!bucket.has(cmd.input.Key)) throw Object.assign(new Error("none"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
      return {};
    }
  }
  return { ...real, S3Client };
});
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: async (_c: unknown, cmd: { input: { Key: string } }) => `https://bucket.test/${cmd.input.Key}?signed`,
}));

const FILM = "https://v3b.fal.media/files/b/x/film.mp4";
const CAPTIONS = "https://v3b.fal.media/files/b/x/film.vtt";
const fetched: string[] = [];

beforeEach(() => {
  bucket.clear();
  down = false;
  fetched.length = 0;
  vi.resetModules();
  for (const [k, v] of Object.entries({ B2_KEY_ID: "id", B2_APPLICATION_KEY: "key", B2_BUCKET: "b", B2_ENDPOINT: "s3.us-east-005.example.test" })) vi.stubEnv(k, v);
  vi.stubEnv("NEXT_PUBLIC_SAMPLE_VIDEO_URL", FILM);
  vi.stubEnv("NEXT_PUBLIC_SAMPLE_CAPTIONS_URL", CAPTIONS);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (u: string) => {
    fetched.push(u);
    return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function get(address: string) {
  const { GET } = await import("@/app/api/site/[name]/route");
  return GET(new Request(`https://site.test${address}`), { params: Promise.resolve({ name: address.split("/").pop()! }) });
}

describe("the site's own pictures and sample film", () => {
  it("are copied into the bucket once and served from there", async () => {
    const { siteFile } = await import("@/lib/site-files");
    const { STORIES } = await import("@/lib/stories");
    const poster = STORIES[0].image!;
    const address = siteFile(poster);
    expect(address).toMatch(/^\/api\/site\/[0-9a-f]{16}\.jpg$/);
    const first = await get(address);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toContain("s-maxage");
    expect([...bucket.keys()]).toEqual([`site/${address.split("/").pop()}`]);
    expect((await get(address)).status).toBe(200);
    expect(fetched.filter((u) => u === poster)).toHaveLength(1); // the source is asked once, so it may expire
  });

  it("send the film as a redirect to a signed link, and captions from our own address", async () => {
    const { siteSample } = await import("@/lib/site-files");
    const s = siteSample()!;
    const film = await get(s.video);
    expect(film.status).toBe(302);
    expect(film.headers.get("location")).toMatch(/^https:\/\/bucket\.test\/site\/[0-9a-f]{16}\.fast\.mp4\?signed$/);
    expect(s.captions).toMatch(/^\/api\/site\/[0-9a-f]{16}\.vtt$/);
    expect((await get(s.captions)).status).toBe(200);
  });

  it("serve nothing else, and fall back to the source when the bucket refuses", async () => {
    expect((await get("/api/site/0123456789abcdef.jpg")).status).toBe(404);
    const { siteFile } = await import("@/lib/site-files");
    const { STORIES } = await import("@/lib/stories");
    down = true;
    const r = await get(siteFile(STORIES[0].image!));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(STORIES[0].image);
    down = false;
    vi.stubEnv("B2_KEY_ID", " id\n"); // pasted with a line break: still works
    expect((await get(siteFile(STORIES[0].image!))).status).toBe(200);
    vi.stubEnv("B2_KEY_ID", "keyID: ключ"); // the wrong thing pasted: the source, and a clear message in the log
    expect((await get(siteFile(STORIES[0].image!))).status).toBe(302);
    expect(JSON.stringify(vi.mocked(console.error).mock.lastCall?.map(String))).toContain("B2_KEY_ID has spaces");
    vi.stubEnv("B2_KEY_ID", "");
    expect(siteFile(STORIES[0].image!)).toBe(STORIES[0].image); // no bucket: as before
  });
});

describe("a clip in our bucket (/api/media)", () => {
  it("is redirected to a signed link, and streamed only when the player asks and the file is ours", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1]), { headers: { "content-type": "video/mp4" } }));
    const { GET } = await import("@/app/api/media/route");
    const ask = (ref: string, extra = "") => GET(new Request(`https://site.test/api/media?ref=${encodeURIComponent(ref)}${extra}`));
    const clip = "b2:previews/0123456789abcdef0123.mp4";
    expect((await ask(clip)).status).toBe(302);
    expect((await ask(clip, "&stream=1")).headers.get("content-type")).toBe("video/mp4");
    expect((await ask(FILM, "&stream=1")).status).toBe(302); // never a proxy for files that aren't ours
    expect((await ask("b2:photos/0123456789abcdef0123.jpg")).status).toBe(404);
  });
});
