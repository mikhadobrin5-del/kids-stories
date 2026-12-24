import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";

const TRACK = "https://v3b.fal.media/files/b/x/new_track.mp3";
const compose = vi.fn();
vi.mock("@/lib/ai", async (original) => ({ ...(await original<typeof import("@/lib/ai")>()), falClient: () => ({ subscribe: compose }) }));
vi.mock("@/lib/stories", async (original) => ({
  ...(await original<typeof import("@/lib/stories")>()),
  getStory: (slug: string) => ({ slug, music: { prompt: "a new story's music" } }),
}));

beforeEach(() => setKvForTests(new MemoryKv()));
afterEach(() => {
  setKvForTests(null);
  compose.mockReset();
  vi.unstubAllEnvs();
});

describe("composing a story's music", () => {
  it("is paid once: a second order while it is composed waits, and a later one gets the same track", async () => {
    const { POST } = await import("@/app/api/studio/music/route");
    const ask = () =>
      POST(
        new Request("https://site.test/api/studio/music", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "10.8.0.1" },
          body: JSON.stringify({ story: "new-story" }),
        }),
      );
    let finish: (r: unknown) => void = () => undefined;
    compose.mockReturnValue(new Promise((r) => (finish = r)));
    const first = ask();
    await vi.waitFor(() => expect(compose).toHaveBeenCalledTimes(1));
    // More asks than the three an hour that the music limit allows: they aren't new orders, so they don't count.
    for (let i = 0; i < 4; i++) expect((await ask()).status).toBe(409);
    finish({ data: { audio: { url: TRACK } }, requestId: "r" });
    expect(await (await first).json()).toEqual({ url: TRACK });
    expect(await (await ask()).json()).toEqual({ url: TRACK });
    expect(compose).toHaveBeenCalledTimes(1);
    vi.stubEnv("STUDIO_KEY", "test-studio-key"); // a stranger doesn't get it
    expect((await ask()).status).toBe(401);
  });
});
