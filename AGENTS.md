<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# That's Me Movies: shared rules for Claude, Codex and people

Personalized AI movies where a child is the hero. Next.js App Router on Vercel, AI on fal, payments on Stripe.
Read these before changing anything:

- [ARCHITECTURE.md](ARCHITECTURE.md): routes, models, data, the preview and film pipeline, payments.
- [TASKS.md](TASKS.md): the launch task list (P0/P1/P2) and the status of each task.
- [REVIEW.md](REVIEW.md): test runs, Codex review remarks and how each change can be rolled back.
- [CHANGELOG.md](CHANGELOG.md): what changed, per pull request.

## Workflow

1. Work on a branch, never on `main`. `main` auto-deploys to production; only the owner approves a merge.
2. Open a pull request. Vercel builds a Preview at `kids-stories-git-<branch>-<owner>.vercel.app`.
3. Codex reviews every pull request (automatic on open; comment `@codex review` after new commits).
   Fix its findings, re-run the tests, and record the round in REVIEW.md.
4. Task status in TASKS.md: `IMPLEMENTED` once the code and its automated test pass on the Preview;
   `VERIFIED` only after an independent review (Codex) found no open issues. Never mark a task done without a test
   that anyone can re-run.
5. After each finished block of work update TASKS.md, CHANGELOG.md and REVIEW.md in the same pull request.
   For every change record: files, test, actual result, how to roll it back.

## Commands

```bash
npm run check      # eslint + tsc + vitest: run before every push
npm test           # vitest only (no network, no keys: every paid provider is mocked)
npx next build     # also regenerates the PageProps/LayoutProps types that tsc needs
```

## Hard rules

- No real charges. Stripe keys outside production are Sandbox (`sk_test_…`) only; never test with a real card.
- No ad campaigns and no production mailings while testing. Test emails go only to inboxes the team controls.
- Paid AI calls cost real money (see ARCHITECTURE.md, "Costs"). Tests mock them. A manual run that spends more than
  about $1 needs the owner's OK first.
- No secrets in the repo, in code comments or in test fixtures. Keys live in Vercel env vars, set by the owner.
- The repository is public: no names, emails, photos or other personal data of real people, children or customers,
  in code, docs, fixtures or commit messages. Tests use synthetic, drawn images only.
- Never send a child's name, photo or photo URL to Stripe, analytics or logs that leave our systems.
- Keep the current visual style (warm gradients, Fredoka display font, `card`/`btn` classes, theme colours
  `accent`, `accent-2`, `muted`, `card`, `background`, `foreground`).

## Code conventions

- Server-only modules start with `import "server-only"`. Validate every request body (zod or explicit checks).
- Every endpoint that spends money calls `guard()` (same-origin + rate limit) before doing anything.
- React 19 compiler lint rules apply: no `try/catch` around JSX logic inside components (use module-level helpers),
  no synchronous setState in effects unless justified with an eslint comment.
- Prices live in `src/lib/offers.ts`; story templates in `src/lib/stories.ts`; prompts and models in `src/lib/ai.ts`.
- User-facing copy is English (US/CA market first). Team docs may be Russian.
