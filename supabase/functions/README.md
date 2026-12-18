# Edge functions

Every call to an outside service runs here, so no API key ever reaches the phone.
Planned, in build order:

- `lookup`: search Metron, then Comic Vine; write `series`, `issues` and `lookup_cache` (milestone 2)
- `scan`: find and read comics in a photo through the owner's AI provider (milestone 5)
- `ask`: answer questions about the collection (milestone 9)
