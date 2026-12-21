# Inkbin

**Snap it. Bin it. Sort it.**

Inkbin catalogs a physical comic collection from barcode scans and phone photos,
and shows it as a long box of spines, one per series, with missing issues and
estimated values.

It runs at **https://app.inkbin.io**. It is a phone-first web app (installable to the home screen) backed by
[Supabase](https://supabase.com). Every outside call (Metron, Comic Vine, the AI
vision model) runs in Supabase edge functions, so no API key ever reaches the phone.

Version 1 is private: sign-ups are off, and there are two accounts, the owner's
and a demo account.

## Layout

| Path                     | What                                                     |
| ------------------------ | -------------------------------------------------------- |
| `app/`                   | The web app (Vite + TypeScript, no framework)            |
| `app/public/brand/`      | Logo, favicon and home-screen icons                      |
| `supabase/migrations/`   | Database schema and row-level security                   |
| `supabase/functions/`    | Edge functions (lookups, AI)                             |
| `scripts/make-icons.mjs` | Draws the logo files                                     |
| `docs/SETUP.md`          | One-time Supabase and GitHub Pages setup                 |

## Build order

1. **Foundation**: schema and RLS, two accounts, installable app shell with the Inkbin style
2. **Database lookup**: Metron, then Comic Vine (switchable off), cached and rate-limited
3. **Barcode scanning**: continuous camera scan and barcode photos, read with a bundled zxing-cpp (WebAssembly) reader, queued on the phone and looked up in the background ← *you are here*
4. Core screens
5. Photo identification
6. Review and batch flow
7. Runs and years
8. Boxes
9. Stats and questions
10. Values
11. Settings and hardening

## Getting started

See [docs/SETUP.md](docs/SETUP.md), then:

```sh
npm install
npm run dev
```

App tests: `npm test`. Edge function tests: `cd supabase/functions && deno test lookup/`

## Credits

Comic data from [Metron](https://metron.cloud) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/))
and [Comic Vine](https://comicvine.gamespot.com). The app credits the source on every lookup result.
