# 2027

A minimal, infinite-scrolling typographic wall for 2027 resolutions. Single-file HTML/CSS/JS frontend hosted on GitHub Pages, backed by a shared Cloudflare Worker + D1 API.

- **Live site (GitHub Pages):** https://2027.watch
- **API (Cloudflare Worker):** https://wall-2027.sorryaboutyourcats.workers.dev

## Features

* **Overflowing Infinite Wall** — Seamless 3-block vertical loop with damped slow scrolling and brisk auto-panning for long notes.
* **Shared 24-Hour Daily Check-In** — Clicking a note you created shifts its tint slightly and fades back into the wall over 24 hours across everyone viewing the wall (ownership is tracked privately via a hashed browser `X-Author-Key` in Cloudflare D1). Clicking someone else's note still focuses and pans it without altering its 24-hour color.
* **Public In-Wall Composer (`+`)** — Parts the middle row so anyone can type directly inside the wall, with a lock-in animation on Enter, built-in profanity filtering, and per-IP rate limiting.
* **Themes, FX & Fonts (Local)** — 4 Neo-Brutalism palettes (default: Void Acid), smooth scroll effects (Ribbon, Cascade, None), and 7 fonts including Wingdings and a case-sensitive Emoji cipher. These preferences stay local to each browser in `localStorage`.
* **ASMR Web Audio** — Always-on mechanical dial scroll detents, hover whisper, click press, typing ticks, and auto-advance chime.
* **Note Manager (`Shift + E`)** — Anyone can filter and export JSON read-only; unlocking with the `ADMIN_TOKEN` secret enables quick-add, inline editing, deletion, JSON import, and resetting defaults on the shared wall.

## Architecture

| Piece | Location | Purpose |
| --- | --- | --- |
| Frontend | `index.html`, `CNAME` | Static single-file app served via GitHub Pages at `2027.watch` (`.nojekyll` disables Jekyll) |
| Worker API | `worker/src/index.js` | Shared wall API (`/api/health`, `/api/wall`, `/api/notes`, `/api/checkins`, `/api/admin/*`) |
| Worker Config | `worker/cloudflare.config.ts` | Typed `cf` CLI configuration (`DB` D1 binding, `ALLOWED_ORIGINS`, `ADMIN_TOKEN`, `IP_SALT`) |
| D1 Schema | `worker/schema.sql` | `notes` and `rate_limits` tables for Cloudflare D1 (`wall-2027`) |
| Tests | `worker/test/worker.test.mjs` | Node.js unit test suite with an in-memory mock D1 database |

## Local Development & Testing

Open `index.html` directly in a browser (it falls back to `localStorage` when offline), or append `?api=http://localhost:8787` to point the frontend at a local Worker instance.

Run Worker syntax checks and unit tests:

```bash
node --check worker/src/index.js
node --test worker/test/worker.test.mjs
```

Run or deploy the Worker with the Cloudflare `cf` CLI (from `worker/`):

```bash
cf dev
cf deploy
```

Rotate or update the admin token (used to unlock `Shift + E`):

```bash
npx wrangler secret put ADMIN_TOKEN --name wall-2027
```
