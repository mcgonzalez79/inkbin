# Setting up Inkbin

You do these steps once. They need your Supabase and GitHub accounts, so they
can't be done from the code.

## 1. Create the Supabase project

1. At [supabase.com/dashboard](https://supabase.com/dashboard), create a new project (the free plan is fine).
2. Open **SQL Editor**, paste the whole of
   [`supabase/migrations/20261218000000_foundation.sql`](../supabase/migrations/20261218000000_foundation.sql),
   and run it. (Or, with the Supabase CLI: `supabase link` then `supabase db push`.)
3. Open **Authentication → Sign In / Providers** and turn off **Allow new users to sign up**.
   Leave the Email provider on.

## 2. Create the two accounts

In **Authentication → Users → Add user → Create new user**, tick
**Auto Confirm User**, and create:

| Account | Email                                                      | Password                            |
| ------- | ---------------------------------------------------------- | ----------------------------------- |
| Owner   | your own email                                             | a strong password only you know     |
| Demo    | an alias you control, such as `you+inkbin-demo@gmail.com` | a password you're happy to share    |

Watch out for password managers: they can fill in their own generated
password on this form, so the account ends up with a password you didn't
type. If sign-in says the password doesn't match, set it in **SQL Editor**:

```sql
update auth.users
set encrypted_password = crypt('the-password-you-want', gen_salt('bf'))
where email = 'you@example.com';
```

Each new account automatically gets a settings row and an **Inbox** bin.
Then mark the demo account as a demo, in **SQL Editor**:

```sql
update public.user_settings
set account_type = 'demo'
where user_id = (select id from auth.users where email = 'you+inkbin-demo@gmail.com');
```

## 3. Connect the web app

In Supabase, **Project Settings → API** shows the **Project URL** and the
**anon public** key. Both are safe to publish: row-level security keeps each
account's data private.

In GitHub, open the repo's **Settings → Secrets and variables → Actions →
Variables** and add:

- `SUPABASE_URL`: the Project URL
- `SUPABASE_ANON_KEY`: the anon public key

## 4. Turn on GitHub Pages

1. GitHub Pages needs the repo to be **public** on a free GitHub plan
   (**Settings → General → Danger Zone → Change visibility**).
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Every push to `main` now builds and deploys to
   `https://<your-github-name>.github.io/inkbin/` (or your own domain, below).
4. In Supabase, **Authentication → URL Configuration**, set the **Site URL** to that address.

On your phone, open the address and use **Share → Add to Home Screen** (iPhone)
or **Install app** (Android) to install Inkbin.

### Your own domain (app.inkbin.io)

The deploy asks GitHub where the site is served and builds for that address, so
moving to a custom domain needs no code change. Inkbin's own copy runs at
`https://app.inkbin.io`; use your own subdomain in its place.

1. **Before you switch, empty the scan queue on every phone.** The queue, the
   theme and "Leave them there" live in the browser, per address, so the new
   address starts with none of them. Your comics, boxes and settings in Supabase
   are not affected.
2. **Verify the domain with GitHub** (stops anyone else's Pages site from claiming
   it): your GitHub **profile picture → Settings → Pages → Add a domain**, enter
   `inkbin.io`, and add the **TXT** record it shows at your domain registrar. Come
   back and press **Verify** (DNS can take a few minutes to an hour).
3. **Point the subdomain at GitHub**: at the registrar, add a **CNAME** record,
   host `app`, value `<your-github-name>.github.io` (no `/inkbin`). Leave the
   bare `inkbin.io` alone; it is for the website later.
4. In the repo, **Settings → Pages → Custom domain**: enter `app.inkbin.io` and
   **Save**. Wait for the DNS check to pass, then tick **Enforce HTTPS** (the
   certificate can take up to an hour to appear).
5. **Actions → Deploy to GitHub Pages → Run workflow**. This build is the one
   served from `/` instead of `/inkbin/`. Between steps 4 and 5 the app may not
   load for a minute or two.
6. In Supabase, **Authentication → URL Configuration**: set the **Site URL** to
   `https://app.inkbin.io` and add it under **Redirect URLs**.
7. On each phone, open `https://app.inkbin.io`, sign in again, and add it to the
   home screen. Then delete the old home-screen icon. The old
   `github.io/inkbin/` address forwards to the new one.

To go back, clear **Custom domain** in Settings → Pages and run the deploy again.

## 5. Comic lookup keys (Metron and Comic Vine)

The `lookup` edge function searches Metron first and falls back to Comic Vine.
Both need credentials, and they live only as Supabase secrets: never in the
code, the repo, `.env.local`, or the phone.

### Metron (free account)

1. Go to [metron.cloud](https://metron.cloud/) and choose **Sign up**. Confirm your
   email if it asks.
2. That's it: the Metron API signs in with your Metron **username** (usually
   the name on your profile; if you signed up with your email as the username, use that) and **password** (HTTP Basic auth). There's
   no separate key.
3. Limits: 20 requests a minute and 5,000 a day per account.

Tip: give Metron a password you don't use anywhere else, since it's stored as a
secret the server reads.

### Comic Vine (free API key)

1. Go to [comicvine.gamespot.com/api](https://comicvine.gamespot.com/api/) and sign
   in or create a free account.
2. Back on that page, your **API key** is shown (a 40-character string). Copy it.
3. Limits: about 200 requests per resource per hour. Use is non-commercial only,
   and pages that show its data should credit Comic Vine.

### Save them as Supabase secrets

In the Supabase dashboard, open your project, then **Edge Functions → Secrets**
(in the left sidebar), and add these three, exactly as written:

| Secret name         | Value                          |
| ------------------- | ------------------------------ |
| `METRON_USERNAME`   | your Metron username (whatever you sign in to Metron with) |
| `METRON_PASSWORD`   | your Metron password           |
| `COMICVINE_API_KEY` | your Comic Vine API key        |

Press **Save**. Edge functions read them with `Deno.env.get('METRON_USERNAME')`
and so on; the app and the phone never see them. To change one later, edit it on
the same page; no redeploy is needed.

With the Supabase CLI, the same thing is:

```sh
supabase secrets set METRON_USERNAME=... METRON_PASSWORD=... COMICVINE_API_KEY=...
```

Two optional secrets:

| Secret name          | Value                                                                  |
| -------------------- | ---------------------------------------------------------------------- |
| `COMICVINE_ENABLED`  | `false` turns the Comic Vine fallback off (it's on whenever the key is set) |
| `DEMO_DAILY_LOOKUPS` | new lookups a day for the demo account (default 25)                    |

### Turning Comic Vine off

Comic Vine's API is for non-commercial use only. If Inkbin ever becomes a paid
product, add the secret `COMICVINE_ENABLED` = `false`. From then on lookups use
Metron only, comics Metron doesn't know go to manual entry, and nothing is sent
to Comic Vine or read from its cached answers. To also clear what Comic Vine
supplied earlier, run this in **SQL Editor**:

```sql
delete from public.lookup_cache where source = 'comicvine';
-- Issues and series that came only from Comic Vine (not ones Metron also filled in):
update public.copies c
  set manual_details = coalesce(c.manual_details,
        jsonb_build_object('series', s.title, 'issue', i.issue_number, 'year', i.year)),
      issue_id = null, found_in_database = false
  from public.issues i join public.series s on s.id = i.series_id
  where c.issue_id = i.id and i.metron_id is null;
delete from public.issues where metron_id is null;
delete from public.series where metron_id is null and not exists
  (select 1 from public.issues where issues.series_id = series.id);
update public.issues set comicvine_id = null;
update public.series set comicvine_id = null;
```

## 6. Turn on the comic lookup

The lookup needs one database update and the `lookup` edge function.

### Run the lookup migration

In **SQL Editor**, paste the whole of
[`supabase/migrations/20261219000000_lookup.sql`](../supabase/migrations/20261219000000_lookup.sql)
and run it. It adds the shared rate limiter (so lookups stay under Metron's 20 a
minute), the demo account's daily cap, and room for cover variants.

### Deploy the edge function

The easy way is to let GitHub deploy it whenever it changes:

1. In Supabase, open your avatar menu → **Account preferences → Access Tokens**
   ([supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens))
   and generate a token named `inkbin-github`. Copy it.
2. In GitHub, **Settings → Secrets and variables → Actions**:
   - **Secrets** tab: add `SUPABASE_ACCESS_TOKEN` with that token.
   - **Variables** tab: add `SUPABASE_PROJECT_REF` with your project ref, the
     `abcd1234` part of `https://abcd1234.supabase.co`.
3. Merge the pull request that adds the lookup. The merge deploys the function
   by itself, and so does every later change to `supabase/functions/`. To deploy
   again by hand, open **Actions → Deploy edge functions → Run workflow** (GitHub
   only shows that button once the workflow is on `main`).

Or from your computer with the Supabase CLI:

```sh
supabase login
supabase functions deploy lookup --remote=abcd1234 --no-verify-jwt
```

### Try it

Sign in to Inkbin and tap **Add comics**, then **Comic lookup**. Type `hulk 181`, or open
**Series, issue and run** to fill in the details. One match shows its full
details; several show their covers to tap. Each answer is saved to the shared
catalog and cached, so the same lookup never goes to Metron twice.

## 7. Turn on barcode scanning

### Run the barcode migration

In **SQL Editor**, paste the whole of
[`supabase/migrations/20261220000000_barcode.sql`](../supabase/migrations/20261220000000_barcode.sql)
and run it, **before** merging the barcode pull request. It lets the lookup copy
cover art into the `covers` storage bucket, records when a variant's cover came
from the barcode but its art didn't, and links each scan to the copy it saved.
The updated `lookup` function deploys by itself when the pull request merges, and
it expects these columns.

### Try it

Barcode scanning needs the camera, and phones only allow the camera over HTTPS.

- **Live site:** after merging, open the GitHub Pages address on your phone.
- **Codespace, before merging:** run `npm run dev`, open the **Ports**
  tab, and open the forwarded address for port 5173 on your phone. Its
  `https://…app.github.dev` address works with the camera. A private port asks you
  to sign in to GitHub in the phone's browser; setting the port to **Public** skips that.

Then tap **Add comics → Scan barcodes**, start scanning, and slide comics under the
camera one at a time. A comic counts once both its barcode and the small 5-digit
code to the right of it are read. **Barcode photo** reads every barcode in one photo
of comics laid flat.

Barcodes queue on the phone and are looked up in the background, so scanning
never waits on the network. Matches go straight into your inbox bin. Barcodes
with several possible matches, or none, are saved for review with their barcode
(the review screen comes in a later milestone).

## 8. Core screens

### Run the core screens migration

In **SQL Editor**, paste the whole of
[`supabase/migrations/20261221000000_core_screens.sql`](../supabase/migrations/20261221000000_core_screens.sql)
and run it before merging the core screens pull request. It adds
`user_manual_series`, which holds the collecting goal for series you typed by hand
that no database knows. Everything else works without it, but setting a goal on
such a series fails until it runs.

### Try it

- **Home** shows your long box: one spine per series, wider for more comics, colored
  by era. Tap a spine, or a card under **All series**, to open the series.
- **Series page**: choose **Full run** or **Just what I have**. The run map and the
  issue grid show what you own and what's missing (dashed red). Tap a cover for its
  issue card, then **Edit** to change it, or **Add my own photo**.
- **Search** across series, run, issue, variant, publisher, year, genre, characters
  and notes; **Filter and sort** narrows it down.
- **Add comics → Add by hand**: type a series and an issue number, and the rest is
  filled in from Metron or Comic Vine. Fields you typed are never replaced.

## 9. Settings, backups and restore

No migration needed. Tap **Settings** in the header:

- **Colors**: Match my device, Light or Dark. Saved to your account.
- **Download everything (ZIP)**: the complete backup. One file with the JSON backup, the
  comics spreadsheet, a boxes spreadsheet (place, notes, label color, value), your own cover
  photos in both sizes, your settings and a short README. No keys or passwords are in it.
- **Download a backup (JSON)**: every comic, box and collecting goal, with each
  comic's database ids and details, so it can be restored even if a database issue
  goes away. Your own cover photos aren't in this file; the ZIP has them.
- **Export a spreadsheet (CSV)**: one row per comic. Cells that start with
  `= + - @` get a leading apostrophe so a spreadsheet won't run them as formulas.
- **Restore from a backup**: takes the ZIP or the JSON. Adds back any comic from the file that isn't in your
  collection now (matched by comic and the time it was added). It never changes or
  deletes anything, so running it twice is safe. From the ZIP it also puts back the photos
  of the comics it adds, and your settings.
- **Sign out** moved here from the header.

Barcode lookups now pause the whole queue when Metron or Comic Vine says "slow
down", back off together after network errors, and show a countdown and a
**Retry** button on the home screen.

## 10. Sample comics, the demo account and Delete all data

### Run the milestone 9 migration

In **SQL Editor**, run `supabase/migrations/20261224000000_delete_and_demo_reset.sql`
(safe to run again). It adds a `sample` mark to comics, boxes and wanted comics, and
database functions for Delete all data, Remove sample comics and the demo reset.

### The demo-reset edge function

It deploys with the lookup function when this merges to main (section 6), and uses the
same Metron and Comic Vine secrets. It loads the sample collection: about 40 comics in 6
series, 3 boxes, one comic to review, one year to check, gaps, a duplicate and a short
wanted list. Every row it adds is marked as a sample.

The very first load looks each sample comic up in Metron, which allows about 18 lookups
a minute, so it takes a few minutes and shows a countdown while it waits. The issues are
then in the shared tables, and every later load takes a few seconds.

### Sample comics on a new account

An empty home screen offers **Load sample comics**. Once the owner adds comics of their
own, Needs a look offers **Remove sample comics** (or Keep them), and Settings has
**Remove sample comics** while any are left. Removing takes only the samples, their boxes
and their wanted comics; the owner's own comics stay (any put in a sample box go back to
the inbox bin).

### The demo account

Its Settings has **Reset demo** (tap twice): wipes the account (comics, boxes, goals,
wanted list, own photos, any AI key) and loads the sample again. The banner reads
"Demo account. Changes are reset." The daily lookup cap (`DEMO_DAILY_LOOKUPS`) still
applies to its own lookups. Delete all data isn't offered, and the database refuses it.

### Reset the demo every night (optional)

1. Make up a long random value, for example with `openssl rand -hex 24`.
2. Supabase, **Edge Functions → Secrets**: add `DEMO_RESET_KEY` with that value.
3. GitHub, **Settings → Secrets and variables → Actions → Secrets**: add
   `DEMO_RESET_KEY` with the same value.

The **Reset the demo account** workflow then runs at 08:00 UTC every night (and from the
Actions tab by hand). Without the secret it does nothing.

### Delete all data

At the end of Settings, folded away. It shows what will go (comics, boxes, goals, wanted
list, photos), offers a backup first, and only deletes after you type DELETE. Shared comic
data and your account and settings stay.

## Local development

```sh
npm install
cp .env.example .env.local   # then fill in the two values
npm run dev
```

`npm test` runs the app's unit tests (barcode parsing; the collection model behind the core screens: missing issues, grouping, search; and backups, restore and CSV export). `npm run icons` redraws the logo SVGs and PNG icons in `app/public/brand/`.

## 12. Check comics (Shop mode)

### Run the price paid migration

In **SQL Editor**, run `supabase/migrations/20261225000000_price_paid.sql` (safe to run
again). It adds an optional `price_paid` to each comic. Until it runs, Check comics still
works, and a price typed there is kept in the comic's notes instead.

### Using it

**Check comics** on the home screen (or a long press on the app's icon on Android) answers
"should I buy this?" without adding anything:

- **Scan a comic** (by its barcode) turns the camera on. It never opens by itself, and **Done** turns it off.
- **Type it in**: type the series and the number together, then tap one of your series or look it up. Without a number, the search lists the series with that name, and tapping one shows its issues. Many matches can be narrowed by number, years on the cover and publisher.
- The answer: green *You want this* (on the wanted list, or a gap in a full run),
  yellow *You already have it* (which box, condition, value) or gray *Not in your collection*.
- **Shopping list**: everything wanted, by publisher, series and number.
- **This trip**: the comics checked, and any bought, until **Finish trip**.

**Bought it** puts the comic in the inbox bin, with the price paid if one is typed.

### With no signal

The phone keeps a copy of the collection and wanted list, refreshed every time they load.
Signing out removes it. With no signal, comics you own or want are answered from that copy;
a barcode is recognized when you own an issue of the same series that was matched by barcode.
Purchases and new wants wait on the phone and are sent once there is a signal.

## 13. Pictures (image optimization)

Covers and photos are kept small, so they load fast and use little storage and data:

- **Stock covers** are copied when you add or want a comic, not when you only look one up.
  The lookup function makes them fit 400 x 600, as WebP, usually 20 to 40 KB.
- **Your own photos** are made small on the phone before they are uploaded: one copy like
  the stock covers and one of up to 1200 px for the full-size view. The original stays on
  your phone. iPhones save JPEG, because Safari can't write WebP.
- **Full-size view** loads the large picture when you open it: from Metron or Comic Vine
  for a stock cover, or the larger copy of your own photo.
- Each picture is downloaded once and then kept on the phone until you sign out.

### Run the image limits migration

In **SQL Editor**, run `supabase/migrations/20261226000000_image_limits.sql` (safe to run
again). It sets what the storage buckets accept: small WebP covers, and photos up to 1 MB.

### Make the pictures you already have small

The **Image upkeep** workflow does this. It needs the project's secret key, because it
works on every account's pictures.

1. Supabase, **Project Settings → API Keys**: copy the **secret** key (starts with
   `sb_secret_`; on older projects, the `service_role` key). It can read and change
   everything in the project, so paste it only in the next step.
2. GitHub, **Settings → Secrets and variables → Actions → New repository secret**: name
   `SUPABASE_SECRET_KEY`, and the key as its value.
3. GitHub, **Actions → Image upkeep → Run workflow**. Leave **Make the changes** off: this
   is a dry run. Its summary shows the space used now and what it would be.
4. Run it again with **Make the changes** on.

Each new picture is uploaded and read back, and the database pointed at it, before the old
one is removed. One that fails is tried three times, then left as it was and listed. It is
safe to run again at any time.

### The weekly clean-up

Once that key is set, the same workflow runs every Sunday at 09:00 UTC and removes photos no comic uses (after a
day) and stock covers of comics nobody owns or wants (after 30 days). A cover removed this
way is copied again when someone adds the comic. To stop it, use **Actions → Image upkeep →
... → Disable workflow**.

## 14. Quality of life

### Run the quality of life migration

In **SQL Editor**, run `supabase/migrations/20261227000000_quality_of_life.sql` (safe to run
again). It adds notes, a label color, pinning and a default to boxes, and a key issue mark
with a reason to comics. Until it runs the app still works, and saving one of these says that
the database needs the update first.

### What it adds

- **Check comics, Type it in**: covers carry a yellow **Have** sticker (**Have x2** for
  duplicates) or a green **Want** one, and owned covers are dimmed. **Show** switches between
  All, Missing and Owned.
- **Boxes**: notes and a label color under **Edit box**, and a search over names, places,
  notes and the series inside. **Arrange** moves boxes by their handle or with the arrows; the
  inbox stays first. **Pin to top** keeps a box right under the inbox. **Put new scans here**,
  on a pinned box, makes it the one picked for new scans and for Put comics away.
- **Key issues**: **Mark as key** on a comic, with an optional reason. Keys get a sticker on
  their cover, a **Key issues** filter and a count in Stats, and Check comics shows them too.
- **Details** are in sections: cover date, publisher and series beside the cover, then the
  creative team and comic details, with the other credits folded at the end.
