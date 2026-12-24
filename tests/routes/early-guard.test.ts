import { describe, expect, it } from "vitest";
import { POST as avatar } from "@/app/api/preview/avatar/route";
import { POST as check } from "@/app/api/preview/check/route";
import { POST as clip } from "@/app/api/preview/clip/route";
import { POST as scenes } from "@/app/api/preview/scenes/route";
import { POST as music } from "@/app/api/studio/music/route";
import { POST as voice } from "@/app/api/studio/voice/route";

// Codex stage 2 finding 7: the origin check and the per-IP limit must run before a paid endpoint reads or
// validates the body, so another site can't use our endpoints to probe validation or burn the limit of others.
const routes = { avatar, check, clip, scenes, music, voice };

describe("paid endpoints refuse other sites before reading the body (task 01)", () => {
  for (const [name, POST] of Object.entries(routes)) {
    it(`${name}: a cross-site request with a broken body gets 403, not a validation answer`, async () => {
      const r = await POST(
        new Request(`https://site.test/api/${name}`, {
          method: "POST",
          headers: { origin: "https://evil.test", host: "site.test", "x-forwarded-for": "9.9.9.9", "content-type": "application/json" },
          body: "{not json",
        }),
      );
      expect(r.status).toBe(403);
    });
  }
});
