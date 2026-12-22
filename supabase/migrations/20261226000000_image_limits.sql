-- Milestone 10.7, image optimization: what the storage buckets accept.
--
-- covers: only the small WebP copies the lookup function makes (75 KB at most).
-- photos: the owner's photos, already made small on the phone (400 KB at most), as WebP, or
-- as JPEG from browsers that can't write WebP (iPhone). The room above that is for app
-- versions from before this milestone, which send one JPEG of up to 1400 px.
--
-- This only applies to new uploads. Files already stored stay as they are until the
-- "Image upkeep" workflow shrinks them (docs/SETUP.md, section 13). Safe to run twice.

update storage.buckets
set file_size_limit = 100 * 1024, allowed_mime_types = array['image/webp']
where id = 'covers';

update storage.buckets
set file_size_limit = 1024 * 1024, allowed_mime_types = array['image/webp', 'image/jpeg']
where id = 'photos';
