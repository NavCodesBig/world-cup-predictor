# WC Predictor '26

A mobile-first World Cup 2026 bracket predictor you can share with friends.
Vanilla HTML/CSS/JS + Supabase (auth, database, realtime). No build step.

## Files

| File | What it is |
|---|---|
| `index.html` | App shell (home, bracket desk, groups, live, my picks) |
| `app.js` | All app logic |
| `data.js` | Teams, official bracket template, scoring engine |
| `styles.css` | Dark-forest / vintage-patch theme |
| `config.example.js` | Template — copy to `config.js` and fill in your 3 values |
| `config.js` | Your personal settings (gitignored, never committed) |
| `supabase-schema.sql` | Database schema + the full 2026 match schedule |
| `classic-v1.html` | The original single-player version (no account needed) |
| `tools/gen-seed.mjs` | Script that generated the schedule seed (already run) |

## Setup (about 5 minutes)

1. **Create a Supabase project** (free): https://supabase.com → New project.
2. **Run the schema**: Dashboard → SQL Editor → paste the entire contents of
   `supabase-schema.sql` → Run. This creates the tables, security rules, and
   loads all 104 matches of the 2026 schedule.
3. **Enable email sign-in**: Dashboard → Authentication → Sign In / Up →
   make sure **Email** is enabled. For instant signups (no confirmation
   email), turn **off** "Confirm email".
4. **Create your config**: copy `config.example.js` to `config.js`, then
   put your **Project URL** and **anon public key** in it (Dashboard →
   Project Settings → API). The anon key is safe to ship — row-level
   security protects the data. `config.js` is gitignored.
5. **Set your stream link**: put your livestream URL in `WATCH_URL` in
   `config.js`. The app never opens it; it only shows it in the
   "use Brave" instructions modal.

### Sharing it with friends

The app is static files — host it anywhere with HTTPS:

- **Easiest**: https://app.netlify.com/drop — drag the whole folder in, done.
- Or GitHub Pages / Vercel / Cloudflare Pages.

Then in Supabase: Authentication → URL Configuration → set **Site URL** to
your hosted address. Friends open the link, create an account, and join your
group with its invite code. On a phone, "Add to Home Screen" installs it
like an app.

## Automating live scores (recommended)

The `supabase/functions/update-scores` edge function polls
**football-data.org** (free) and syncs the `matches` table automatically:
scores, live status + minute, penalties, knockout pairings, and confirmed
kickoff times. Every open app updates instantly via Realtime.

One-time setup:

1. **Get a free API token**: register at football-data.org (the free tier
   includes the World Cup; we poll once a minute, well under its
   10 requests/minute limit). Then store it as a secret — either
   Dashboard → Edge Functions → Secrets, or:
   `npx supabase secrets set FOOTBALL_DATA_TOKEN=your-token`
2. **Deploy the function** — from the project folder:
   ```
   npx supabase login
   npx supabase link --project-ref YOUR-PROJECT-REF
   npx supabase functions deploy update-scores --no-verify-jwt
   ```
3. **Schedule it**: fill in the two placeholders in `supabase-cron.sql`
   and run it in the SQL Editor. It uses Supabase's built-in cron to call
   the function every minute.

To verify it's working: Dashboard → Edge Functions → update-scores → Logs.
Each run returns `{"checked": N, "updated": N}`.

## Updating scores manually (fallback)

Scores live in the `matches` table and stream to every open app instantly
(Supabase Realtime). To update during a match: Dashboard → Table Editor →
`matches` → edit the row:

- `status`: `scheduled` → `live` → `finished`
- `home_score` / `away_score`, and `minute` (e.g. `67'`, `HT`)
- knockout ties decided on penalties: also fill `home_pens` / `away_pens`
- when knockout pairings become real, fill `home` / `away` with team codes
  (e.g. `br`, `gb-eng` — see `data.js` for the full list)

Knockout kickoff times in the seed are placeholders (the dates are official,
times TBC) — edit `kickoff` when FIFA confirms them. Group standings, best
thirds, and all leaderboard points are computed automatically from match
results.

## Scoring (max 2,640 pts)

| Pick | Points |
|---|---|
| Correct group winner | +20 |
| Correct runner-up | +10 |
| Correct third place | +10 |
| Perfect group order bonus | +20 |
| Each correct best-third | +10 |
| Round of 32 winner | +30 |
| Round of 16 winner | +50 |
| Quarter-final winner | +80 |
| Semi-final winner | +120 |
| Champion | +400 |

Also shown in-app under **Groups → Scoring Rules**.
