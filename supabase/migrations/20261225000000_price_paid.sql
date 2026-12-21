-- Milestone 10.6 (Shop mode): what the owner paid for a copy. Optional.
--
-- Kept apart from estimated_value: a price paid is a fact about the past, and never feeds
-- the collection's value. The existing row-level security on copies covers it.

alter table public.copies add column if not exists price_paid numeric(10, 2)
  check (price_paid is null or price_paid >= 0);
