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
});

describe("composing a story's music", () => {
  it("is paid once: a second order while it is composed waits, and a later one gets the same track", async () => {
    const { POST } = await import("@/app/api/studio/music/route");
    const ask = (ip: number) =>
      POST(
        new Request("https://site.test/api/studio/music", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `10.8.0.${ip}` },
          body: JSON.stringify({ story: "new-story" }),
        }),
      );
    let finish: (r: unknown) => void = () => undefined;
    compose.mockReturnValue(new Promise((r) => (finish = r)));
    const first = ask(1);
    await vi.waitFor(() => expect(compose).toHaveBeenCalledTimes(1));
    expect((await ask(2)).status).toBe(409);
    finish({ data: { audio: { url: TRACK } }, requestId: "r" });
    expect(await (await first).json()).toEqual({ url: TRACK });
    expect(await (await ask(3)).json()).toEqual({ url: TRACK });
    expect(compose).toHaveBeenCalledTimes(1);
  });
});
