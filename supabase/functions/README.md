# Edge functions

Every call to an outside service runs here, so no API key ever reaches the phone.
Planned, in build order:

- `lookup`: search Metron, then Comic Vine; write `series`, `issues` and `lookup_cache` (milestone 2)
- `scan`: find and read comics in a photo through the owner's AI provider (milestone 5)
- `ask`: answer questions about the collection (milestone 9)

## Secrets

Set in Supabase under **Edge Functions → Secrets** (see [docs/SETUP.md](../../docs/SETUP.md#5-comic-lookup-keys-metron-and-comic-vine)):

- `METRON_USERNAME`, `METRON_PASSWORD`: Metron account, sent as HTTP Basic auth (`lookup`)
- `COMICVINE_API_KEY`: Comic Vine API key (`lookup`)
- `COMICVINE_ENABLED`: optional, `false` skips the Comic Vine fallback; default `true` (`lookup`)
- `DEMO_DAILY_LOOKUPS`: optional, the demo account's daily cap on new lookups; default `25` (`lookup`)

Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` itself.
