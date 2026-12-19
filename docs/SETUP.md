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
   `https://<your-github-name>.github.io/inkbin/`.
4. In Supabase, **Authentication → URL Configuration**, set the **Site URL** to that address.

On your phone, open the address and use **Share → Add to Home Screen** (iPhone)
or **Install app** (Android) to install Inkbin.

## 5. Comic lookup keys (Metron and Comic Vine)

The `lookup` edge function searches Metron first and falls back to Comic Vine.
Both need credentials, and they live only as Supabase secrets: never in the
code, the repo, `.env.local`, or the phone.

### Metron (free account)

1. Go to [metron.cloud](https://metron.cloud/) and choose **Sign up**. Confirm your
   email if it asks.
2. That's it: the Metron API signs in with your Metron **username** (the name
   on your profile, not your email) and **password** (HTTP Basic auth). There's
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
| `METRON_USERNAME`   | your Metron username           |
| `METRON_PASSWORD`   | your Metron password           |
| `COMICVINE_API_KEY` | your Comic Vine API key        |

Two optional settings go on the same page. Leave them out to get the defaults:

| Secret name          | Value                                                        | Default |
| -------------------- | ------------------------------------------------------------ | ------- |
| `COMICVINE_ENABLED`  | `false` turns off the Comic Vine fallback without deleting the key | `true`  |
| `DEMO_DAILY_LOOKUPS` | how many new database lookups the demo account gets a day    | `25`    |

Press **Save**. Edge functions read them with `Deno.env.get('METRON_USERNAME')`
and so on; the app and the phone never see them. To change one later, edit it on
the same page; no redeploy is needed.

With the Supabase CLI, the same thing is:

```sh
supabase secrets set METRON_USERNAME=... METRON_PASSWORD=... COMICVINE_API_KEY=...
```

## Local development

```sh
npm install
cp .env.example .env.local   # then fill in the two values
npm run dev
```

`npm run icons` redraws the logo SVGs and PNG icons in `app/public/brand/`.
