-- Milestone 3: barcode scanning.
--
-- 1. issues.cover_path: the database's cover art, copied into the covers bucket by the
--    lookup function so thumbnails keep working if Metron or Comic Vine change.
-- 2. issues.variant_art_missing: the variant was read from the barcode add-on, and the
--    database had no art for it, so the cover shown is the main one ("Stock cover").
-- 3. scans.copy_id: which copy a barcode scan saved, so the review queue can find it.

alter table public.issues add column if not exists cover_path text;
alter table public.issues add column if not exists variant_art_missing boolean not null default false;

alter table public.scans add column if not exists copy_id bigint references public.copies (id) on delete set null;
create index if not exists scans_copy_idx on public.scans (copy_id) where copy_id is not null;
