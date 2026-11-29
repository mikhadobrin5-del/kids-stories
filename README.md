# That's Me Movies — MVP

Personalized animated movies where a child is the hero. 1–3 photos → free preview (hero portrait + 5 story frames + a free in-browser trailer + optional 5-second AI clip) → Stripe checkout → movie delivered by email within 48 h.

## Flow

1. `/` — landing, 3 stories (`src/lib/stories.ts`).
2. `/create/[story]` — 4-step form (name + relationship, occasion, 1–3 photos + look "real"/"toon" + consent, email).
   Progress is saved in localStorage, so a refresh, a cancelled checkout or coming back later resumes where the parent left off
   (including jobs still being painted).
3. Preview pipeline (all on fal.ai, models swappable via env):
   - `POST /api/upload` — downscaled photo → Backblaze B2 `photos/` (bucket lifecycle deletes it after ~31 days; fal storage if B2 isn't configured).
   - `POST /api/preview/avatar` — photo → hero character (`FAL_IMAGE_MODEL`, default `fal-ai/nano-banana-2/edit`).
   - `POST /api/preview/scenes` — character → 5 story frames at 21:9, in parallel.
   - `POST /api/preview/clip` — first frame → 5 s clip (`FAL_VIDEO_MODEL`, default Kling 2.5 Turbo standard).
   - `GET /api/job?id=…&kind=image|video` — polled by the browser; finished results are copied to B2 `previews/` and returned as `{ ref, url }`.
   - `GET /api/media?ref=…` — stable same-origin URL for previews (images are proxied so the canvas trailer can use them; videos redirect to a signed URL). Never serves `photos/`.
   - Free trailer (`src/components/Trailer.tsx`): canvas + WebAudio, title card → 5 scenes with Ken Burns moves and captions → end card. "Save as video" records it with MediaRecorder (mp4 on Safari/Chrome, webm elsewhere) and offers Share/Download. No AI credits.
   - Abuse guard (`src/lib/guard.ts`): same-origin check + per-IP hourly limits on the paid endpoints.
4. `POST /api/checkout` — Stripe Checkout; the whole order lives in session metadata (no DB in the MVP; Stripe dashboard = order list).
5. `POST /api/stripe/webhook` — on `checkout.session.completed`, emails the studio inbox (all asset links) and the customer (Resend).

## Run locally

```bash
cp .env.example .env.local   # fill FAL_KEY at minimum
npm install
npm run dev
```

## Known MVP gaps (next steps)

- Stronger abuse protection: Cloudflare Turnstile + a shared rate-limit store (today: in-memory per instance).
- Persist orders/previews in a DB (today Stripe metadata is the order record). Paid movies should be moved out of `previews/` to a non-expiring prefix.
- Full movie pipeline (story templates → shots → narration → FFmpeg) is manual for now.
- Real privacy policy and terms reviewed by counsel.
