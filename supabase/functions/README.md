# Edge functions

Every call to an outside service runs here, so no API key ever reaches the phone.
Planned, in build order:

- `lookup`: search Metron, then Comic Vine; write `series`, `issues` and `lookup_cache` (milestone 2, built)
- `scan`: find and read comics in a photo through the owner's AI provider (milestone 5)
- `ask`: answer questions about the collection (milestone 9)

## Secrets

Set in Supabase under **Edge Functions → Secrets** (see [docs/SETUP.md](../../docs/SETUP.md#5-comic-lookup-keys-metron-and-comic-vine)):

- `METRON_USERNAME`, `METRON_PASSWORD`: Metron account, sent as HTTP Basic auth (`lookup`)
- `COMICVINE_API_KEY`: Comic Vine API key (`lookup`)
- `COMICVINE_ENABLED`: optional; `false` turns the Comic Vine fallback off
- `DEMO_DAILY_LOOKUPS`: optional; the demo account's daily cap on new lookups (default 25)

Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` itself.

## lookup

`POST /functions/v1/lookup` with the signed-in user's token. Body, one of:

- `{ "q": "hulk 181" }`: a short search
- `{ "series": "Incredible Hulk", "issue": "181", "run": "1968", "year": "1974", "publisher": "Marvel" }`
- `{ "upc": "75960608954700111" }`: barcode digits (Metron only)
- `{ "pick": { "source": "metron", "id": 1234, "upc": "..." } }`: a choice from an earlier answer

- `{ "covers": [12, 34] }`: not a lookup. Copies the covers of these issues (two per call), if
  the caller owns or wants them, and answers `{ "status": "covers", "done": [12, 34] }`

Answers `{ "status": "match", "issue": ... }` (saved to `issues`), `"choices"` (covers to tap),
`"none"`, `"rate_limited"` (with `retryAfter` seconds), `"demo_limit"` or `"error"`.

Order: cache, then Metron, then Comic Vine. Every outside request first takes a slot from
`take_api_call` (18 a minute and 4,800 a day for Metron; 180 an hour per resource for
Comic Vine), and a 429 from either service blocks that key until its `Retry-After`.

Covers are copied as small WebP files (`cover.ts`: at most 400 x 600 and 75 KB). The codecs
are in `codecs.ts`, made by `npm run codecs`.

Tests: `cd supabase/functions && deno test lookup/`
