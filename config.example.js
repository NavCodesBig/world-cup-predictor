/* ════════════════════════════════════════════════════════════════
   Copy this file to config.js and fill in your own values.
   (config.js is gitignored so your settings stay out of the repo.)

   1) SUPABASE_URL + SUPABASE_ANON_KEY:
      Supabase Dashboard → Project Settings → API
      ("Project URL" and the "anon / public" key — the anon key is
      safe to ship in the app; row-level security protects the data)

   2) WATCH_URL: your livestream link. The app never opens it — it
      only shows it inside the "use Brave" instructions modal.
   ════════════════════════════════════════════════════════════════ */
const CONFIG = {
  SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
  SUPABASE_ANON_KEY: "YOUR-ANON-PUBLIC-KEY",
  WATCH_URL: "https://your-stream-link.example.com",
};
