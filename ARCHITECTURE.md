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

Orders, spend counters and webhook bookkeeping live in Upstash Redis (`src/lib/kv.ts`). The family's work in
progress (the "draft") lives in the browser's `localStorage`.

## Routes

### Pages

| Path | What it is |
| --- | --- |
| `/` | Landing (`src/components/Landing.tsx`, task 09): one main button, the face above the fold on a phone, story cards, three steps, a real movie sample (only when `NEXT_PUBLIC_SAMPLE_*` is set), what $39 buys, privacy and refunds, FAQ, Find my order |
| `/story/[slug]` | A story's own landing page for ads: the same page, led by that story's poster and world; its button opens that story's preview |
| `/order` | Find my order: the order's links go by email to the address it was placed with (task 09) |
| `/create/[story]` | The preview wizard (`src/components/Wizard.tsx`) for one story. `?studio=1` shows the team's studio tools |
| `/success` | After Stripe Checkout, or `?order=`. Shows the order's status from our store (never confirms payment itself) |
| `/studio`, `/studio/orders` | Studio key login; the team's order desk (`src/components/OrderDesk.tsx`, task 05) |
| `/watch?t=` | The family's private movie page (task 06): plays and downloads through `/api/watch`; not indexed |
| `/trailer?t=` | Task 13: the free trailer as an MP4 made on the server; plays, downloads and shares on any device (private link, not indexed) |
| `/gift` | Task 15: buy a movie as a gift (who it is for, from, a note, the buyer's email); no photo |
| `/gift/card?k=` | The buyer's gift card (private key from their email): print, copy the QR link, replace a lost card |
| `/redeem?t=` | The card's QR link: shows the code and keeps it on this device for the order step |
| `/privacy`, `/terms` | Legal pages (`src/components/LegalPage.tsx`) |
| `/opengraph-image` | Generated social card |

### API (all `POST` unless noted)

Paid endpoints first call `guard(request, "api")` (same-origin, per-IP limit) before reading the body, then go
through `admit()` (`src/lib/guard.ts`): same-origin check, per-IP hourly limit, the studio key for
studio tools, then a reservation of the call's estimated cost from today's budget (see "Spend control").

| Path | Does | Budget pot · reserved | Limit (per IP per hour) |
| --- | --- | --- | --- |
| `/api/upload` | Stores one photo (the browser already cropped, turned and re-encoded it: ≤1600 px JPEG). Checks the type by its bytes and strips EXIF/XMP/comments (`src/lib/image-meta.ts`); counts accepted and refused photos per device | — | upload 20 |
| `/api/events` | Anonymous events from the browser: the photo step's `started`, `rejected` (reason `heic`/`unreadable`), `heic` (converted); `visit` (the frames test, task 11: a session opened a story's form; its random id is only hashed); `name_confirmed` (task 12: "Sounds right", with the milliseconds since the first listen, per X-Draft). Nothing else is accepted | — | events 120 |
| `/api/preview/avatar` | Submits the hero portrait job; `count` 2–4 variants is a studio tool | free 4¢ · studio 4¢ × count | avatar 10 / portraits 6 |
| `/api/preview/scenes` | Submits all story scenes, one scene (`only`) or the poster (`poster`, studio) | free 4¢ × scenes · studio 4¢ | scenes 10 / repaint 30 |
| `/api/preview/check` | Face check of a painted scene against the photos (vision LLM, 0–10) | free 1¢ | check 80 |
| `/api/preview/clip` | Animates one frame: 5 s teaser, or 10 s studio shot (`long`) | free 21¢ · studio 42¢ | clip 4 / film 16 |
| `/api/preview/voice-check` | Task 12: reads the movie's last line with the child's name, in the family's spelling, in the movie's voice; the recording belongs to the preview (X-Draft required) and checkout accepts only it | free 2¢ | voicecheck 20 |
| `/api/job` (GET) | Polls a fal job; on completion copies the result into storage | — | — |
| `/api/media` (GET) | Same-origin address for generated media (images proxied, video/audio redirected to a signed URL). Never serves `photos/` | — | — |
| `/api/studio/voice` | Narrates every scene with the child's name (EN or RU) | studio 2¢ × lines | voice 12 |
| `/api/studio/music` | Composes a story soundtrack once (then pinned in `stories.ts`) | studio 120¢ | music 3 |
| `/api/studio/sample` | `POST` composes a finished studio cut into one MP4 with the paid master's tracks (`composeTracks`) and uploads WebVTT captions (`filmCaptions`); `GET ?id=&story=` reports progress and the master's checks. For the landing page's sample (`NEXT_PUBLIC_SAMPLE_*`), only with the family's permission | studio 5¢ | sample 6 / api 300 |
| `/api/studio/login` | Checks `STUDIO_KEY`, sets the httpOnly studio cookie for 30 days | — | studioLogin 10 |
| `/api/checkout` | Creates or resumes the order for this draft and its Checkout Session, only while sales are open (else 503) | — | checkout 30 |
| `/api/stripe/webhook` | Verifies, de-duplicates and applies Checkout events to the order (see "Orders and payments") | — | — |
| `/api/studio/orders` | `GET` paid orders (`?view=all` every checkout, `?offset=` pages of 100) / `?id=` one order with signed file links; `POST` start, tick, redo (with a `reason`), saying (a new spelling of the name), resume, approve, link, deliver, revoke, refund, erase (studio key required) | production cap | api 300 |
| `/api/production/hook` | fal webhook for production jobs: signed per order, only nudges the worker | — | worker 600 |
| `/api/cron` | `GET`, daily (vercel.json, `CRON_SECRET`): walks every paid order, advances production, retries owed emails | — | worker 600 |
| `/api/watch` (GET) | `?t=<token>`: 302 to a 10-minute signed address of the approved movie (`&download=1` as a file); 404 once revoked or erased | — | — |
| `/api/studio/report` (GET) | One day's anonymous numbers; `&reconcile=1` compares payments and refunds with Stripe (studio key) | — | — |
| `/api/orders/link` | "Email me the link again" on the status page: queues the delivery link to the order's own email (3 a day) | — | api 300 |
| `/api/orders/find` | Find my order: queues the status page (and the movie's link once delivered) to every paid order of that address, 2 a day each; the same answer with or without an order. Paid orders are listed under a hash of their email (`orders:email:<hash>`, written by the webhook, removed by an erase) | — | api 300 |
| `/api/erase` | "Delete my photos and this preview": erases every stored version of the draft's photo and preview files (never order files), fences its jobs | — | api 300 |
| `/api/trailer` | Task 13: the browser sends the trailer's intro/outro cards (JPEG), caption overlays (PNG), the soundtrack (WAV) and the plan; the server renders 1280×720 MP4 with `ffmpeg-static` in `after()`; `GET ?t=` status (and restarts a stale render) | free 1¢ | trailer 6 |
| `/api/trailer/file` (GET) | `?t=`: 302 to a 10-minute link of the MP4 (`&download=1` to save) | — | — |
| `/api/credits/redeem` | Tasks 14–15: a pack or gift code pays for this preview's movie (same checks as checkout, amount 0, no Stripe) | — | checkout limit |
| `/api/gift/checkout` | Task 15: Stripe Checkout for a gift ($39) | — | checkout limit |
| `/api/gift/card` (GET) | `?t=` card link or `?k=` buyer key: who/from/note, code, movies left, valid until | — | — |
| `/api/gift/replace` | `{k}`: new code and card link; the old ones stop working | — | — |

### "My movies" (`/family`, `src/lib/family.ts`)

A family is an email address with a paid order; there are no accounts or passwords. `POST /api/orders/find` queues one
`customer-family` email on the newest order. Its link (`family-link:<sha256>`, 24 h) works once and opens a page with a
button, so a mail scanner doesn't use it up. The button (`POST /api/family/open`) trades it for an HttpOnly cookie
(`family-session:<sha256>`, 30 days). Only hashes are stored. `GET /api/family` reads the orders each time, so an erased or
refunded order disappears at once; it returns the movie's pictures as signed addresses (1 h), never the photos or the email.

### Spend control (task 01)

- `src/lib/budget.ts` keeps two daily pots in US cents: `free` (`DAILY_BUDGET_USD`, default $10) and `studio`
  (`DAILY_STUDIO_BUDGET_USD`, default $15). Keys `budget:<pot>:<UTC date>`, kept 2 days.
- A request reserves its estimated cost (`COST_CENTS`) before the fal call. Over the ceiling it gets
  503 `daily_limit`. A reservation remembers its store and day; money goes back only for work fal certainly never
  received (failure before the submit, or an HTTP error from fal). Accepted jobs and network errors keep their
  reservation. In a batch (scenes, portrait variants) accepted jobs are handed over even if others failed.
- The counters live in the shared store (`src/lib/kv.ts`: Upstash Redis REST when `KV_REST_API_URL`/`TOKEN` are set,
  otherwise an in-memory store per instance). If Redis is down, a local counter takes over rather than failing open.
- Studio tools need the studio cookie when `STUDIO_KEY` is set (`src/lib/studio.ts`, page `/studio`).

### Sales gate (tasks 01–03)

`sales()` in `src/lib/sales.ts` is open only with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, the shared store
(`KV_REST_API_URL`) **and** a real `NEXT_PUBLIC_SUPPORT_EMAIL` (placeholder domains count as unset), and not
`SALES_PAUSED=1`. Closed: every price carries "Ordering isn't open yet",
the order button is disabled, and `/api/checkout` answers 503 without calling Stripe. What one movie contains
(`MOVIE` in `src/lib/offers.ts`) is shown next to every price. The 3-movie pack is off unless
`NEXT_PUBLIC_PACK_ENABLED=1`; checkout refuses it while off.

### Pack and gift codes, the price test (tasks 14–15, `src/lib/credits.ts`)

- A paid pack gets a code `PK-XXXX-XXXX-XXXX` for its two remaining movies (the first is the order itself); a paid gift
  gets `GIFT-…` for one movie, a card link and a buyer key. Codes are issued by the webhook with the "paid" change, kept
  in KV as `credit:<sha256(code)>` (movies, uses by order, buyer email, valid 12 months, livemode).
- Any preview's order step takes a code (`/api/credits/redeem`): one use = one order, with that child's own photo
  permission on that order step; repeat requests answer the same; a sandbox code never pays on live keys.
- A refund of the pack or gift revokes its code; erasing the buyer's data forgets the email on the code (no reminder).
  The daily cron emails one reminder 30 days before a code with movies left runs out.
- Gift orders have no deadline and no studio email until the code is used; Stripe sees no names.
- Price test: `NEXT_PUBLIC_PACK_PRICE_TEST=on` shows each anonymous visitor $69 or $79 for the pack (stable group,
  independent of the frames test). The server charges only a price on test. Counters per group
  `exp:<mode>:pack-price-v1:<group>:<metric>` count visitors, checkouts and all payments and refunds of the funnels in
  the group (singles too), so the desk compares money per 100 visitors, not the average check.

## The preview pipeline (browser-driven)

```
photos ──upload──▶ refs ──avatar──▶ hero portrait ──scenes──▶ 5–6 scene stills ──check──▶ repaint once if score < 6
                                                                   │
                                                                   ├─▶ clip: one 5 s teaser
                                                                   └─▶ studio: 10 s shot per scene + narration + music
```

1. The wizard has 3 steps: the hero (name, age, relationship), photos (one main slot, up to 3 optional angles, look,
   consent), email.
   **On the device first** (task 10, `src/lib/photo-prep.ts`, `src/lib/photo-check.ts`): each photo is decoded upright
   (EXIF orientation), HEIC that the browser can't open is converted by `heic2any` (loaded only then; iPhones get the
   JPEG/PNG/WebP list, so iOS converts itself), and an upright JPEG working copy of ≤2048 px replaces the file (no
   hidden data from here on). Checks on the kept part at 512 px: blur (Crete et al., as scikit-image's
   `blur_effect`, > 0.62), darkness (mean luma < 0.2), resolution (shorter side < 700 px, < 480 px for a crop), wide
   (likely a group): each gives a concrete hint, never a block. The crop dialog (`src/components/CropDialog.tsx`)
   keeps a 3:4 part and a quarter-turn rotation; the upload is that part at ≤1600 px. Photos stay on the device until
   the preview starts.
2. The browser uploads the photos, submits fal queue jobs and polls `/api/job` until each is done.
   Job ids are saved in the draft, so a reload resumes polling instead of paying again.
3. Each scene gets the approved portrait **and** the real photos as references (`scenePrompt` in `src/lib/ai.ts`),
   with the story's fixed `outfit`, the child's age and a calm, uncovered face toward the camera.
4. The face check fails open (an unreadable answer passes). Parent ratings showed the LLM judge barely tracks a
   parent's eye (r ≈ 0.25), so the real gate is the parent's own choice (Repaint, up to 3 free).
5. The free trailer (`src/components/Trailer.tsx`) is drawn on a 1280×720 `<canvas>`. "Open your video" (task 13)
   sends its pieces to `/api/trailer`: the server makes the MP4 in the background (Ken Burns stills, the teaser clip,
   crossfades, captions, the soundtrack) and gives a private link `/trailer?t=` that works on a phone and another
   device. Trailer files live under `previews/` with the preview's jobs, so "Delete my photos" and the preview
   clean-up remove them too. The studio cut is still recorded in real time with `MediaRecorder`.

The draft key is `tmm:draft:<story slug>` (version 3), kept 7 days. Up to 3 full generations per draft.

- **The frames test (task 11, `src/lib/experiment.ts`)**: with `NEXT_PUBLIC_FRAMES_TEST=on` (build-time), each
  browser session gets a stable group from an FNV hash of a random id kept on the device (`tmm:anon`): **f3** paints
  the portrait and the story's first two scenes only (`only` = their keys; counted as one preview, not a repaint) and
  stops on the story's `question` (reveal card with locked scenes, and the trailer's end card); **f7** paints every
  scene, as before. The group is set on the draft (`frames`) when a preview is created and sent as `X-Variant` with
  its paid requests. Checkout sends one entry per scene as always (`""` for the unpainted ones), so production paints
  the rest. Off, nobody is in the test (f7). The studio is always f7; `?frames=3|7` shows a variant uncounted.

- **Lost answers (Q03, `src/lib/replay.ts`)**: every paid preview request (portrait, scenes, repaint, clip, shot,
  portraits, narration) carries `X-Request-Key`. The key is saved in the draft before the request goes out and
  dropped when its answer arrives, so a retry after a dropped network or a reload sends the same key. The server keeps
  each successful answer for 24 h under `replay:<draft>:<key>` and gives it back (`x-replayed: 1`) instead of
  submitting a new job: no new fal job, no new budget charge. A repeat that arrives while the first is still running
  gets 409 `in_progress`. Errors are not kept (nothing was spent), so their repeat runs again.
- **Names (Q02, `src/lib/names.ts`)**: `cleanName` normalizes what phones type (NFC, curly apostrophes, dashes,
  spaces) and accepts letters of any alphabet with spaces, hyphens, apostrophes and periods, up to 40 characters.
  The form, the studio narrator and checkout use the same rule. The name is never in a URL, an email subject, Stripe
  data or analytics.

- **The name before paying (task 12, `src/lib/voice-check.ts`)**: the order card has "Hear how the movie says Max":
  the movie's last line (the dedication; by default "This movie is for Max, with love from <relationship>.") and an
  optional spelling for the ear ("Maya → MY-uh"; also folded away on the first step). `POST /api/preview/voice-check`
  (X-Draft required, `guard`, `voicecheck` limit, one voice line from the free pot, replayable) reads it with the
  movie's narrator and settings (`spoken()` puts the spelling wherever the name stands as a word), stores it under the
  preview (`noteServerJob`, so deleting the preview deletes it) and notes a hash of what it says
  (`name-rec:<sha256 of the ref>`, 31 days, `src/lib/name-recording.ts`). "Sounds right" is kept on the draft
  (`voiceCheck`), and any change to the name, spelling or line un-confirms it. Checkout requires `nameCheck` and
  accepts only a recording that says exactly that, for that preview and name (code `name_check` otherwise).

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
| Original photos | B2 `photos/<uuid>.jpg` (private) or fal storage | B2 lifecycle rule (31 days); fal upload `expiresIn: 30d`; the family can erase them at once |
| Generated stills, clips, audio | B2 `previews/<job id>.<ext>` or the fal result URL | B2 lifecycle (31 days); fal `expiresIn: 30d` (`falRun`), story music `never` |
| A paid order's files (photos, portrait, scenes, clips, lines, master) | B2 `orders/<order id>/<name>.<ext>` (copied from the preview right after payment) | Up to 12 months (lifecycle rule to add, see TASKS 06); erased with the order |
| Order (child's name, age, email, refs, consent, status history) | Upstash Redis `order:<id>` | Personal fields scrubbed by an erase; the record stays for accounting |
| Order lists | Upstash Redis `orders:paid` (every paid order, never trimmed), `orders:index` (every checkout, newest 2000) | — |
| Movie links | Upstash Redis `delivery:<token>` → order id | Until revoked or erased |
| Draft → order link, processed Stripe events, sent-email markers | Upstash Redis | 90 days / 30 days / 400 days |

Asset references between browser and server are `b2:<key>` (signed URLs on demand, never B2 credentials in the
browser) or a fal URL (`isRef` in `src/lib/storage.ts` accepts nothing else).

### One policy for a family's data (task 06, `src/lib/privacy.ts`)

- **Before an order**: photos and previews live under `photos/` and `previews/` (31-day lifecycle) or at fal (30-day
  expiry). "Delete my photos and this preview" (`/api/erase`) removes every stored version of the draft's files at
  once (`previewRefs`: photos, portraits, scenes, clips and the studio narration). With the draft id it first fences
  the preview (`erased-draft:<id>`: checkout refuses it, before and after creating an order) and settles its orders:
  an unpaid one is erased (its checkout page closes); a paid one copies its files into `orders/<id>/` first, or the
  deletion fails and can be retried. The erase checks "still unpaid" again inside its atomic scrub
  (`eraseOrder(…, { unpaidOnly })`), so a payment recorded in between keeps the order, which then secures its files.
  So does a checkout Stripe already completed whose webhook hasn't arrived (paid, or a bank payment not failed yet). Only preview references are accepted; their random names are the proof of ownership. The browser also sends
  its own draft's job ids (kept per draft, never another story's): each is fenced (`erased-job:<id>`, 32 days) and its result, stored as `previews/<job id>.<ext>`, is
  deleted by id; a `/api/job` poll that stores a result checks the fence afterwards and deletes its own copy, so a
  scene still being collected during the delete is never kept. The browser learns a job's id only from its route's
  answer, so every route that starts preview jobs (portraits, scenes, clips, the studio narration) claims them under
  the preview named by `X-Draft` (`draft-jobs:<id>`) and then checks the preview's fence: if it is up, the jobs are
  fenced (the narration, stored by its own route, removes its own copy) and the route answers 410. The deletion
  raises the fence first and then reads that list, so either side finds every job. A deleted preview gets no new
  jobs. In the browser, an answer or poll for a preview the page no longer shows (after "Start over" or a delete) is
  dropped, and "Start over" clears every job and file reference of the old preview. Deletions that storage refuses go to the
  `previews:erasing` queue, which the daily cron works through (`finishPreviewErasures`).
- **After payment** the webhook copies the photos, portrait and scenes into `orders/<order id>/` (server-side copy) and
  remembers the originals in `previewRefs`; production starts only from the order's own copies (`secureOrderFiles`).
  Done once (`filesSecuredAt`); until then every paid event, the status page, the daily cron and production start
  try again.
- **Erase** (order desk, after a parent's request), in this order: close every checkout page (the recorded session
  and one a lost attempt may have created: `stripe.pending` is replayed with its idempotency key, then expired);
  mark the order erased and scrub name, age, email, files, texts and the pending checkout parameters in one atomic
  step (the fence); then remove every stored version of the order's folder and the files it pointed to (kept in
  `eraseQueue` until that works, so the erase can be re-run). A worker or a copy that lands after the fence sees
  `erasedAt` and deletes its own file. The movie link is revoked, the draft link deleted, production stopped.
  `erasedFilesAt` marks the end of the file deletion; until then the order sits in `orders:erasing`, the desk shows
  "Finish erasing" and the daily cron finishes it (`finishPendingErasures`). The cron only finishes an erase that
  reached its fence, or redoes one of an unpaid order; it never starts erasing an order that took money. A late file whose own deletion fails
  is handed back with `requeueErase` (counted in `eraseRequests`): a pass that saw the count change while it ran
  leaves the erase pending for the next one. Kept: id, amounts, Stripe ids, status
  history (accounting). Copies at fal can't be deleted by us; they expire within 30 days (the erase reports how many).
- **The movie** is reachable only through `/watch?t=<token>` (24 random bytes): each view gets a 10-minute signed
  address, so revoking the link (order desk) stops it at once. The file's own address is never handed out. The link
  serves the master the team approved (`production.approved`); a redo's new master stays private until approved.
- **Real money needs private storage**: the sales gate stays closed (`no_private_storage`) with live Stripe keys and
  no B2. Sandbox testing works without it.
- **Analytics** (task 08): anonymous daily counters only; child identifiers never reach it (see below).

**Still open (TASKS 06):** B2 keys in Vercel; the B2 lifecycle rule for `orders/` (12 months); fal early deletion
(`X-Fal-Store-IO` / object lifecycle headers, untested); legal review of the wording (COPPA, PIPEDA).

## Orders and payments (task 04)

```
wizard ──POST /api/checkout──▶ order in our store (status "checkout") ──▶ Stripe Checkout Session (order id + price only)
                                                                                 │
Stripe ──POST /api/stripe/webhook (signed)──▶ checks ──▶ atomic status change ──▶ after the response: emails (once each)
/success?session_id=… or ?order=… ──▶ reads the status from our store (never confirms payment itself)
```

- **Order store** (`src/lib/orders.ts`): JSON at `order:<id>` in Upstash Redis; ids `ord_<20 hex>`, shown to
  families as `TM-XXXX-XXXX`. Every update is a compare-and-set (`kv.cas`, a Lua script on Redis), retried on
  conflict, so concurrent webhooks or clicks can't overwrite each other.
- **One order per draft**: the draft gets a random id on its first save (legacy drafts on load), and checkout sends
  it; `draft-order:<draftId>:<offer>` is claimed with set-if-absent, so simultaneous clicks or two tabs share one
  order. The order itself is created "if absent" on every click, so a link whose order write failed heals itself.
  An unpaid order takes the latest content.
- **One payable session per order** (`openSession` in `src/app/api/checkout/route.ts`):
  - the stored session is reused until Stripe's own expiry (default 24 h; no `expires_at` is sent);
  - before a replacement, the old session is expired at Stripe; if it turns out `complete`, the family gets the
    status page ("confirming") instead of a second payment;
  - the next attempt number and the exact session parameters are stored on the order (`stripe.pending`) before Stripe
    is called, with idempotency key `checkout:<order id>:<attempt>`. A retry after a lost response or a second tab
    sends the same key and the same parameters, so Stripe returns the same session. A 409/429 is retried with the
    same key; any other 4xx retires the attempt. A session the order did not record is expired, never handed out.
  - a session whose bank payment failed (`failedSessions`) is never reused: the family gets a fresh one.
  - Promotion codes are off (amounts must match exactly).
- **Stripe sees no child data**: metadata is `order_id`, `offer`, `brand`; the product name is the story title.
  The child's name, photos and scenes stay in our store. The parent's email goes to Stripe for the receipt.
- **Webhook**: signature on the raw body; events from the other mode (live vs Sandbox, from the key prefix) are
  ignored; `stripe-event:<id>` is recorded only after successful handling (failures answer 500 so Stripe retries).
  The session must match the order's amount, currency and mode.

| Event | From | To |
| --- | --- | --- |
| `checkout.session.completed`, `payment_status=paid` | checkout, payment_pending, payment_failed | paid (+ `paidAt`, `dueAt` = +48 h) |
| `checkout.session.completed`, unpaid | checkout, payment_failed | payment_pending |
| `checkout.session.async_payment_succeeded` | checkout, payment_pending, payment_failed | paid |
| `checkout.session.async_payment_failed` | checkout, payment_pending | payment_failed (session added to `failedSessions`; its late `completed` is ignored) |
| `checkout.session.expired` | checkout | checkout (the stored session is forgotten) |

  A paid event for another session of an already paid order is a **duplicate payment**: it is recorded in
  `stripe.duplicates`, the history says DUPLICATE and the studio gets an email to refund it.
- **Emails (outbox)**: the transition to `paid` writes the owed emails into the order itself (`outbox`), in the same
  compare-and-set. `flushOutbox` (`src/lib/fulfil.ts`) runs after the webhook response and whenever the status page
  sees an owed email: it composes the message once and stores it on the item (a retry must send the identical
  payload, or Resend refuses the reused key), leases each item for 60 s, sends with Resend idempotency key `<order>:<kind>`, checks the
  returned `error`, and puts a failed item back (up to 8 attempts, then `failed` for a person to look at).
  Emails need `RESEND_API_KEY` + `EMAIL_FROM`; Preview deployments without them send nothing and keep the items owed.
- **Statuses after payment** (queued → rendering → review → ready → delivered, refunded, cancelled) are defined;
  the production queue that moves them is task 05.
- **Consent**: the photo-permission wording has a version (`src/lib/consent.ts`); checkout requires the current one
  and stores it with the time on the order.

## After payment: delivery, delays, refunds and disputes (task 07)

- **Outbox items have a key** (`kind` plus what makes them unique: `customer-delivered:v2`, `customer-link:3`,
  `customer-refunded:re_…`); the key is also Resend's idempotency key `<order>:<key>`. An email that no longer
  applies when it is composed (link revoked, data erased) is marked `failed: no longer applies`, not sent.
- **Delivery** (`src/lib/delivery.ts`, desk "Deliver to the family"): only from `ready` (an approved master). Creates
  or keeps the private link, sets `delivered` and `deliveredAt` (first delivery: the 14-day fix-or-refund window counts
  from here), queues `customer-delivered:v<approved version>`. A fix after delivery: redo is allowed on `delivered`
  orders, the family keeps seeing the approved version, and delivering the new approved version sends
  "Your updated movie is ready". Delivering the same version twice sends nothing.
- **Link again**: the status page (`/success?order=…`) shows "Email me the link again" for delivered orders; the link
  only goes to the order's email, at most 3 times in 24 h.
- **Late orders**: `flagIfLate` (daily cron and the production hook) queues one apology to the family with a full
  refund offer and one `studio-late` alert once a paid, undelivered order passes `dueAt`. Fixes after delivery are
  never "late".
- **Refunds** (`src/lib/refunds.ts`, desk "Refund in full"): the click claims a numbered attempt on the order
  (compare-and-set) and calls Stripe with idempotency key `refund:<order>:<attempt>` and `metadata.order_id`. A second
  click while one is in flight does nothing; a click whose answer from Stripe was lost is retried after a minute with
  the same key (same refund); only a refusal (4xx other than 409/429) or a `failed` refund lets a new attempt start.
- **Stripe is the truth**: `refund.created/updated/failed` and `charge.dispute.created/updated/closed` webhooks record
  refunds and disputes on the order, idempotently by id and status. A refund's status only moves forward
  (`requires_action` → `pending` → `succeeded` → `failed`/`canceled`): a late event that would move it back is ignored.
  A success that later fails is taken out of the refunded total (and the day's analytics); if the order was
  `refunded` and is now owed money again, it goes back to `paid` so the desk can refund it again.
  Our refunds carry the order id; refunds made in the Stripe dashboard are found through `payment-order:<payment_intent>`,
  written by the paid webhook, or else the order id on the PaymentIntent. A refund or dispute whose payment's
  checkout event hasn't been handled yet answers 500, so Stripe sends it again after the payment. A succeeded refund
  emails the family; when the whole amount is back the order is `refunded`, production stops and the movie link
  dies (`movieForToken` refuses refunded orders, the token is revoked). A result collected after a refund stays on
  record but never puts the order back up for approval, and no new job is submitted for it. A failed refund and a new dispute alert the
  team (`studio-refund-failed`, `studio-dispute`). Amounts and Stripe ids stay after an erase (accounting).
- The Stripe webhook endpoint must subscribe to these events too (Sandbox setup).

## Anonymous analytics and reconciliation (task 08, `src/lib/analytics.ts`)

- **Only counters**, per UTC day and mode: `stats:<test|live>:<day>:<metric>` (kept 400 days). Metrics: funnels that
  reached a stage (`preview`, `checkout`, `paid`, `delivered`, `refunded`, once per funnel), AI spend per endpoint
  (`cost:avatar`, `cost:scenes`, …, `cost:production`), payments and refunds per currency (cents and count), and
  `paid_funnel_cost_cents`: what the previews of the funnels that paid that day cost.
- **Photo uploads** (task 10): per device class (`ios`, `android`, `mac-safari`, `mac-other`, `windows`, `other`,
  from the user agent; the agent itself is never kept) and once per funnel: `uploads:started` (first photo chosen),
  `uploads:rejected` (couldn't be opened on the device; reason `heic`/`unreadable`), `uploads:heic` (converted),
  `uploads:ok` (stored), `uploads:failed` (reason `type`/`size`/`store`). `uploads:photos_ok` counts every stored photo;
  `cost_pot:free` is the free previews' spend (`admit()` passes its pot). The desk shows accepted/started per device
  and the cost of one accepted photo (`cost_pot:free` ÷ `photos_ok`).
- **A funnel** is an HMAC of the draft id (`ANALYTICS_SALT`), never the draft id itself. The preview page sends its
  draft id as `X-Draft`; `admit()` counts each reservation (minus what is given back) toward the endpoint and the
  funnel. No name, email, photo, file reference, IP or order content is stored (a test scans every key and value).
- **Test vs live**: payments and refunds by Stripe's `livemode`; AI spend by the deployment (Vercel production is
  live, Preview and local are test). The webhook already ignores the other mode's events.
- **Exactly once**: a payment counts once per paying session (`counted:paid:<session>`, a duplicate payment counts
  too: Stripe has that money), a refund once when it reaches `succeeded` (`counted:refund:<id>` = `1`), on the day Stripe
  created it. A refund that fails is taken back out once if it was counted (`counted:refund-failed:<id>`); if it was
  not (yet), its marker becomes `failed` in the same atomic step, so a success handled after the failure never counts
  (steps can carry a `when` condition, checked inside the script). A refund of a duplicate payment is recorded on the order as `duplicate` and never refunds the movie.
  Each count and its marker are written in one atomic step (`kv().apply`, one Redis script), so a marker never exists
  without its counters. Counting a payment or refund throws on a store failure: the webhook answers 500, Stripe
  sends the event again, and the retry counts it once.
- **The frames test** (task 11): lifetime counters per group, `exp:<mode>:frames-v1:<f3|f7>:<metric>` (400 days).
  A funnel joins a group once, with its first paid preview request (`X-Variant`, free pot only, only while the test
  is on): `funnel:<hash>:variant`. From then on its preview spend (`preview_cents`, give-backs too), its order's
  production spend (`production_cents`, via `trackSpend({ orderOf })`), checkout (`checkouts`, once), payments
  (`orders` once per funnel; `payments` and `paid_cents` per paying session), refunds (`refunds`, `refunded_cents`,
  taken back out if the refund fails) count toward that group, in the same atomic step as their task-08 markers.
  `visitors`: sessions that opened a story's form, once each (`exp:seen:<mode>:frames-v1:<HMAC of the session id>`).
  The desk shows per group: contribution = paid − refunded − fees (estimate 5.7% + $0.30 per payment, as in the audit)
  − preview − production, and contribution per 100 visitors. Decide with ≥ 30 paid orders per group, after the
  refund window.
- **Reconciliation** (desk "Check against Stripe", `GET /api/studio/report?day=&reconcile=1`): succeeded charges and
  refunds Stripe created that UTC day, limited to payments of our orders (`payment-order:<pi>`, or an order id of ours
  on the PaymentIntent, so a payment whose webhook never arrived shows up as a mismatch), summed per currency and
  compared with our counters. A payment counts on the day its charge was created (a bank payment that succeeds days
  later too), so both sides use the same day.

## Production of paid orders (task 05)

```
order desk "Start" ─▶ queued ─▶ rendering: per shot a 10 s clip (Kling) + a narrated line (ElevenLabs)
                                   └─ all done ─▶ master: fal ffmpeg compose ─▶ QC (fal ffmpeg metadata) ─▶ review
order desk "Approve" ─▶ ready ─▶ delivery (task 07)          "Redo clip/line" ─▶ new version ─▶ recompose
```

- **Worker** (`advance()` in `src/lib/production.ts`): idempotent, run by the order desk ("Check progress"), by fal's
  webhook (`/api/production/hook?order=&sig=`, HMAC of the order id with `STUDIO_KEY`; only a nudge, results are
  always read from fal) and by the daily cron (`/api/cron`, `CRON_SECRET`, `vercel.json`).
- **Scenes are positional**: `order.sceneRefs[i]` is story scene `i`, `""` when its preview picture failed. Such a
  shot gets a `still` job (the same Nano Banana request as the preview) before its clip; the painted picture takes
  the same place in the order. A list whose length doesn't match the story is refused, never guessed.
- **Jobs** per order × shot × version, stored on the order (`order.production`): `todo → running → done`, or
  `retry` (two retries after 1 and 5 minutes) and then `manual` (a person decides). A step is claimed with
  compare-and-set before it is submitted, so parallel workers never submit it twice; a claim whose submission was never
  recorded is retried after 2 minutes. A result from an older version is ignored.
- **Many workers at once (Q08)**: when a film's jobs finish together, fal's webhooks, the desk and the cron all run
  `advance()` on one order. A writer that loses the order's compare-and-set waits a short random time and reads again
  (up to 20 tries). Right after fal takes a job its request id is also written aside
  (`prod-req:<order>:<claim>`, a random id per claim, plain write, 30 days; attempts restart when a person resumes a
  step, so they can't name a claim): if putting it on the order still
  loses, the next pass adopts the job from there instead of paying for it again. Load test on stubs:
  `tests/unit/load.test.ts` (1, 5 and 20 orders; a storm of 40 workers per order).
- **Costs**: every submission is a run with its estimated cost (still $0.04, clip $0.42, a 5-second outro clip $0.21, line $0.02, master $0.05); refused
  submissions are not charged. Past `PRODUCTION_CAP_USD` (default $8 per order) nothing is submitted without a person.
  fal calls carry tags `kind`, `order` (opaque id) and `env`, so fal's usage page shows the real bill per order.
- **The family's name and dedication (task 12)**: `order.nameCheck` holds the spelling for the ear, the dedication, the
  confirmed recording (copied to `orders/<id>/dedication.mp3` with the other files), its voice and language, and when
  it was heard and confirmed. Every line says the name in that spelling (`shot.spoken`; `shot.text` keeps the name as
  typed for captions). The last shot, `outro`, animates the story's last scene (`from`; it waits for that scene when
  it is still being painted) for 5 s, or 10 s when the dedication is over 55 characters, with a calm pull-back prompt
  (`outroClipPrompt`); its line is the confirmed recording itself when the movie's voice and language are the ones it
  was heard in, otherwise the same words read again. Orders from before task 12 have no outro.
- **Fixes (task 12)**: every desk "Redo" names a reason (`src/lib/fix-reasons.ts`: name, face, story, sound, other);
  "Fix how the name is said" (`changeSaying`) sets a new spelling and reads every line with the name again (the outro
  too) as a name fix. Redos with the same reason before the next delivery are one fix (`order.fixes`); delivering the
  fixed movie closes it. Counters: `fixes:<reason>` once per fix, `fixes_done` and `fix_ms` once per delivered fix;
  `name:heard|changed|confirmed` once per funnel, `name:changes`, `name:confirm_ms` / `name:confirm_timed` (time from the
  first listen to "Sounds right", sent as the anonymous `name_confirmed` event).
- **Master**: clips back to back (10 s each, the outro 5 or 10 s), each line 0.5 s into its shot, the story's pinned soundtrack under all.
  Production doesn't start for a story without a pinned soundtrack (`music.url` in `stories.ts`).
  Automatic QC: MP4, H.264, AAC, length within 1.5 s, width ≥ 1024 px, sane frame rate. A person still watches it in
  Safari and Chrome before "Approve". Title and end cards are not in the server master yet (the browser studio cut has them).
- **Files**: results are kept under `orders/<order id>/` in B2 (`keepOrderFile`) when B2 is configured, otherwise at
  fal (30 days). Order files are never accepted from a browser (`isRef` rejects them) and never served by `/api/media`.
- **Order desk** (`/studio/orders`, `/api/studio/orders`): needs `STUDIO_KEY` and the studio cookie, and stays closed
  when `STUDIO_KEY` is missing (it shows children's photos and parents' emails). It lists `orders:paid` (every paid
  order, written by the webhook, which answers 500 until it is written so Stripe retries) page by page; "All
  checkouts" lists `orders:index`, which every checkout click re-checks.
- **Daily cron** walks every page of `orders:paid` (4-minute budget, logs if it stops early). The hook and the cron
  call `guard(request, "worker")` before anything else, as every paid entry point does.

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
| `STUDIO_KEY` | Locks the studio tools behind `/studio`; opens the order desk; signs the fal webhook |
| `PRODUCTION_CAP_USD`, `CRON_SECRET`, `FAL_COMPOSE_MODEL` | Per-order AI ceiling; the daily worker; the master's compose model |
| `SALES_PAUSED`, `NEXT_PUBLIC_PACK_ENABLED` | Sales kill switch; turn the 3-movie pack on |
| `NEXT_PUBLIC_FAMILY` | `1` turns on "My movies" (`/family`) and points "Find my order" to it; needs Resend, since the only way in is an emailed link |
| `NEXT_PUBLIC_PACK_PRICE_TEST`, `NEXT_PUBLIC_GIFTS` | `on` starts the $69/$79 pack test; `0` hides gifts (on by default) |
| `FFMPEG_PATH` | Optional ffmpeg binary for trailer videos (default: `ffmpeg-static`) |
| `NEXT_PUBLIC_SAMPLE_VIDEO_URL`, `NEXT_PUBLIC_SAMPLE_POSTER_URL`, `NEXT_PUBLIC_SAMPLE_CAPTIONS_URL` | The landing page's real movie sample (https only; captions as WebVTT). Publish only with the family's written permission |
| `ANALYTICS_SALT` | Key of the hash that links a preview funnel's anonymous counters (task 08); set once, never change |

## Tests

`npm test` runs Vitest on `tests/**/*.test.ts` with every key and store address blanked (`vitest.config.mts`), so no test can reach a
paid provider. `server-only` is stubbed. Route handlers are tested by calling their exported `GET`/`POST` with a
`Request`.
