# Architecture

State as of 2026-12-13: `main` at PR #7 plus branch `audit/p0` (launch audit stages). Sections marked **Gap** are open launch tasks, numbered as in [TASKS.md](TASKS.md).

## Stack

| Layer | Choice |
| --- | --- |
| App | Next.js 16 App Router (`cacheComponents`), React 19, TypeScript, Tailwind v4 |
| Hosting | Vercel (Hobby). `main` → production, every branch → Preview deployment |
| AI | fal.ai queue API (`@fal-ai/client`): images, video, voice, music, vision check |
| Storage | Backblaze B2 (S3 API) when configured, otherwise fal storage (`fal.media`) |
| Payments | Stripe Hosted Checkout + webhook |
| Email | Resend (only from the Stripe webhook today) |
| Tests | Vitest, Node environment, no network (`tests/`) |

There is no database. The family's work in progress (the "draft") lives in the browser's `localStorage`.

## Routes

### Pages

| Path | What it is |
| --- | --- |
| `/` | Landing: hero, story cards, how it works, pricing, privacy, FAQ |
| `/create/[story]` | The preview wizard (`src/components/Wizard.tsx`) for one story. `?studio=1` shows the team's studio tools |
| `/success` | After Stripe Checkout. Reads the Checkout Session from Stripe and shows the order |
| `/privacy`, `/terms` | Legal pages (`src/components/LegalPage.tsx`) |
| `/opengraph-image` | Generated social card |

### API (all `POST` unless noted)

Paid endpoints go through `admit()` (`src/lib/guard.ts`): same-origin check, per-IP hourly limit, the studio key for
studio tools, then a reservation of the call's estimated cost from today's budget (see "Spend control").

| Path | Does | Budget pot · reserved | Limit (per IP per hour) |
| --- | --- | --- | --- |
| `/api/upload` | Stores one photo (browser already downscaled it to ≤1600 px JPEG) | — | upload 20 |
| `/api/preview/avatar` | Submits the hero portrait job; `count` 2–4 variants is a studio tool | free 4¢ · studio 4¢ × count | avatar 10 / portraits 6 |
| `/api/preview/scenes` | Submits all story scenes, one scene (`only`) or the poster (`poster`, studio) | free 4¢ × scenes · studio 4¢ | scenes 10 / repaint 30 |
| `/api/preview/check` | Face check of a painted scene against the photos (vision LLM, 0–10) | free 1¢ | check 80 |
| `/api/preview/clip` | Animates one frame: 5 s teaser, or 10 s studio shot (`long`) | free 21¢ · studio 42¢ | clip 4 / film 16 |
| `/api/job` (GET) | Polls a fal job; on completion copies the result into storage | — | — |
| `/api/media` (GET) | Same-origin address for generated media (images proxied, video/audio redirected to a signed URL). Never serves `photos/` | — | — |
| `/api/studio/voice` | Narrates every scene with the child's name (EN or RU) | studio 2¢ × lines | voice 12 |
| `/api/studio/music` | Composes a story soundtrack once (then pinned in `stories.ts`) | studio 120¢ | music 3 |
| `/api/studio/login` | Checks `STUDIO_KEY`, sets the httpOnly studio cookie for 30 days | — | studioLogin 10 |
| `/api/checkout` | Creates a Stripe Checkout Session, only while sales are open (else 503) | — | checkout 30 |
| `/api/stripe/webhook` | Verifies the signature; on `checkout.session.completed` logs the order and emails studio + customer | — | — |

### Spend control (task 01)

- `src/lib/budget.ts` keeps two daily pots in US cents: `free` (`DAILY_BUDGET_USD`, default $10) and `studio`
  (`DAILY_STUDIO_BUDGET_USD`, default $15). Keys `budget:<pot>:<UTC date>`, kept 2 days.
- A request reserves its estimated cost (`COST_CENTS`) before the fal call. Over the ceiling it gets
  503 `daily_limit` and the reservation is returned. If the fal submit throws, the route gives the reservation back.
- The counters live in the shared store (`src/lib/kv.ts`: Upstash Redis REST when `KV_REST_API_URL`/`TOKEN` are set,
  otherwise an in-memory store per instance). If Redis is down, a local counter takes over rather than failing open.
- Studio tools need the studio cookie when `STUDIO_KEY` is set (`src/lib/studio.ts`, page `/studio`).

### Sales gate (tasks 01–03)

`sales()` in `src/lib/sales.ts` is open only with `STRIPE_SECRET_KEY` **and** a real `NEXT_PUBLIC_SUPPORT_EMAIL`
(placeholder domains count as unset), and not `SALES_PAUSED=1`. Closed: every price carries "Ordering isn't open yet",
the order button is disabled, and `/api/checkout` answers 503 without calling Stripe. What one movie contains
(`MOVIE` in `src/lib/offers.ts`) is shown next to every price. The 3-movie pack is off unless
`NEXT_PUBLIC_PACK_ENABLED=1`; checkout refuses it while off.

## The preview pipeline (browser-driven)

```
photos ──upload──▶ refs ──avatar──▶ hero portrait ──scenes──▶ 5–6 scene stills ──check──▶ repaint once if score < 6
                                                                   │
                                                                   ├─▶ clip: one 5 s teaser
                                                                   └─▶ studio: 10 s shot per scene + narration + music
```

1. The wizard has 3 steps: the hero (name, age, relationship), photos (1–4 guided slots, look, consent), email.
2. The browser uploads the photos, submits fal queue jobs and polls `/api/job` until each is done.
   Job ids are saved in the draft, so a reload resumes polling instead of paying again.
3. Each scene gets the approved portrait **and** the real photos as references (`scenePrompt` in `src/lib/ai.ts`),
   with the story's fixed `outfit`, the child's age and a calm, uncovered face toward the camera.
4. The face check fails open (an unreadable answer passes). Parent ratings showed the LLM judge barely tracks a
   parent's eye (r ≈ 0.25), so the real gate is the parent's own choice (Repaint, up to 3 free).
5. The free trailer (`src/components/Trailer.tsx`) is drawn on a 1280×720 `<canvas>` and can be recorded with
   `MediaRecorder` in real time ("Save as video").

The draft key is `tmm:draft:<story slug>` (version 3), kept 7 days. Up to 3 full generations per draft.

**Gap 05:** the "studio cut" of the whole movie is assembled in the team's browser. There is no server-side job queue,
no retry policy, no per-run cost record and no server-rendered MP4.

## Models and costs (fal, checked 2026-12-10)

| Use | Model (env override) | Cost |
| --- | --- | --- |
| Portrait, scenes, poster | `google/nano-banana-2.1/edit` (`FAL_IMAGE_MODEL`) | ≈ $0.04 per image |
| Teaser / studio shot | `fal-ai/kling-video/v2.5-turbo/standard/image-to-video` (`FAL_VIDEO_MODEL`) | $0.21 per 5 s, $0.42 per 10 s |
| Face check | `openrouter/router/vision` with `google/gemini-3.8-flash` (`FAL_CHECK_MODEL`, `FAL_CHECK_LLM`) | ≈ $0.005 |
| Narration | `fal-ai/elevenlabs/tts/multilingual-v2` (`FAL_VOICE_MODEL`) | $0.10 per 1,000 characters (≈ $0.06 a film) |
| Soundtrack | `elevenlabs/music/v2.5` (`FAL_MUSIC_MODEL`) | $0.60 per minute, once per story |

A free preview costs about $0.30 (portrait + 5–6 scenes + checks); with the 5 s teaser about $0.50.
A studio film is about $3 (6 × $0.42 shots + stills + voice); video is ~85 % of it.

## Data and storage

| Data | Where it lives | Retention |
| --- | --- | --- |
| Draft (name, age, email, refs, job ids) | Browser `localStorage` | 7 days, cleared after a paid order |
| Original photos | B2 `photos/<uuid>.jpg` (private) or fal storage | B2 lifecycle rule; fal upload `expiresIn: 30d` |
| Generated stills, clips, audio | B2 `previews/<job id>.<ext>` or the fal result URL | B2 lifecycle; fal default (not set) |
| Order | Stripe Checkout Session metadata (story, offer, child's name, age, refs) | Stripe |

Asset references between browser and server are `b2:<key>` (signed URLs on demand, never B2 credentials in the
browser) or a fal URL (`isRef` in `src/lib/storage.ts` accepts nothing else).

**Gap 06 / R8:** B2 is not configured in Vercel today, so every photo and result is a public `fal.media` URL.
Consent version is not stored, there is no deletion path, and the Privacy page lists providers "for example".

## Payments today

1. `/api/checkout` validates the order (zod), builds one line item from `OFFERS` and puts the whole order in
   the session metadata.
2. Stripe redirects to `/success?session_id=…`, which retrieves the session and shows it when `payment_status = paid`.
3. `/api/stripe/webhook` verifies the signature on the raw body and, on `checkout.session.completed`, logs the order
   and sends two emails through Resend.

**Gap 04 / R2, R3:** no server-side order id or order store, no idempotency (every click is a new session), the
child's name and photo links go to Stripe, no amount/currency/mode checks, no event de-duplication, no async payment
events, no order status, and the emails are sent inline from the webhook.

## Environment variables

See `.env.example`. Secrets are set by the owner in Vercel, per environment (Production / Preview).

| Variable | Needed for |
| --- | --- |
| `FAL_KEY` | Every AI call |
| `B2_KEY_ID`, `B2_APPLICATION_KEY`, `B2_BUCKET`, `B2_ENDPOINT` | Private storage (optional; fal storage otherwise) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Checkout and webhook (Sandbox keys outside production) |
| `RESEND_API_KEY`, `EMAIL_FROM`, `ORDERS_EMAIL` | Order emails |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_BRAND_NAME`, `NEXT_PUBLIC_SUPPORT_EMAIL`, `NEXT_PUBLIC_COMPANY_NAME` | Public site settings (a real support email is required to open sales) |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_*`) | Shared store for spend counters (Upstash Redis via Vercel Marketplace) |
| `DAILY_BUDGET_USD`, `DAILY_STUDIO_BUDGET_USD` | Daily AI spend ceilings (defaults $10 and $15) |
| `STUDIO_KEY` | Locks the studio tools behind `/studio` |
| `SALES_PAUSED`, `NEXT_PUBLIC_PACK_ENABLED` | Sales kill switch; turn the 3-movie pack on |

## Tests

`npm test` runs Vitest on `tests/**/*.test.ts` with every key blanked (`vitest.config.ts`), so no test can reach a
paid provider. `server-only` is stubbed. Route handlers are tested by calling their exported `GET`/`POST` with a
`Request`.
