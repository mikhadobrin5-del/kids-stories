# That's Me Movies

Personalized AI movies where a child is the hero. A parent adds photos, sees a free preview (hero portrait,
5–6 story scenes, an in-browser trailer, an optional 5-second animated clip) and can order the full narrated movie.

Start here:

- [ARCHITECTURE.md](ARCHITECTURE.md): routes, models and costs, preview pipeline, data, payments.
- [AGENTS.md](AGENTS.md): working rules for people, Claude and Codex.
- [TASKS.md](TASKS.md): launch tasks and their status. [REVIEW.md](REVIEW.md): test and review log. [CHANGELOG.md](CHANGELOG.md).

## Run locally

```bash
cp .env.example .env.local   # FAL_KEY at minimum; without Stripe keys the site runs in preview-only mode
npm install
npm run dev
npm run check                # lint + types + tests
```
