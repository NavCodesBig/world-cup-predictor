// ════════════════════════════════════════════════════════════════
// update-scores — polls football-data.org and syncs public.matches
//
// Updates automatically, for every match it can identify:
//   • home_score / away_score / penalties
//   • status (scheduled → live → finished) + live minute
//   • kickoff times (so knockout placeholder times fix themselves)
//   • knockout pairings (fills home/away as soon as they're known)
//
// Deploy:  npx supabase functions deploy update-scores --no-verify-jwt
// Secret:  npx supabase secrets set FOOTBALL_DATA_TOKEN=your-token
// Schedule: see supabase-cron.sql (runs this every minute)
// ════════════════════════════════════════════════════════════════
import { createClient } from "npm:@supabase/supabase-js@2";

/* team codes used by the app (flagcdn codes), keyed by FIFA TLA */
const TLA: Record<string, string> = {
  MEX:"mx", RSA:"za", KOR:"kr", CZE:"cz", CAN:"ca", BIH:"ba", QAT:"qa", SUI:"ch",
  BRA:"br", MAR:"ma", HAI:"ht", SCO:"gb-sct", USA:"us", PAR:"py", AUS:"au", TUR:"tr",
  GER:"de", CUW:"cw", CIV:"ci", ECU:"ec", NED:"nl", JPN:"jp", SWE:"se", TUN:"tn",
  BEL:"be", EGY:"eg", IRN:"ir", NZL:"nz", ESP:"es", CPV:"cv", KSA:"sa", SAU:"sa",
  URU:"uy", FRA:"fr", SEN:"sn", IRQ:"iq", NOR:"no", ARG:"ar", ALG:"dz", DZA:"dz",
  AUT:"at", JOR:"jo", POR:"pt", COD:"cd", UZB:"uz", COL:"co", ENG:"gb-eng",
  CRO:"hr", GHA:"gh", PAN:"pa",
};
const NAME_HINTS: [string, string][] = [
  ["mexico","mx"],["south africa","za"],["korea","kr"],["czech","cz"],["canada","ca"],
  ["bosnia","ba"],["qatar","qa"],["switzer","ch"],["brazil","br"],["morocco","ma"],
  ["haiti","ht"],["scotland","gb-sct"],["united states","us"],["paraguay","py"],
  ["australia","au"],["türkiye","tr"],["turkey","tr"],["germany","de"],["curaçao","cw"],
  ["curacao","cw"],["ivory","ci"],["côte","ci"],["ecuador","ec"],["netherlands","nl"],
  ["japan","jp"],["sweden","se"],["tunisia","tn"],["belgium","be"],["egypt","eg"],
  ["iran","ir"],["new zealand","nz"],["spain","es"],["cape verde","cv"],["cabo verde","cv"],
  ["saudi","sa"],["uruguay","uy"],["france","fr"],["senegal","sn"],["iraq","iq"],
  ["norway","no"],["argentina","ar"],["algeria","dz"],["austria","at"],["jordan","jo"],
  ["portugal","pt"],["congo","cd"],["uzbek","uz"],["colombia","co"],["england","gb-eng"],
  ["croatia","hr"],["ghana","gh"],["panama","pa"],
];
function codeOf(team: any): string | null {
  if (team?.tla && TLA[team.tla]) return TLA[team.tla];
  const n = (team?.name || "").toLowerCase();
  for (const [k, v] of NAME_HINTS) if (n.includes(k)) return v;
  return null;
}

/* tournament structure — must mirror data.js */
const GROUPS: Record<string, string[]> = {
  A:["mx","za","kr","cz"], B:["ca","ba","qa","ch"], C:["br","ma","ht","gb-sct"],
  D:["us","py","au","tr"], E:["de","cw","ci","ec"], F:["nl","jp","se","tn"],
  G:["be","eg","ir","nz"], H:["es","cv","sa","uy"], I:["fr","sn","iq","no"],
  J:["ar","dz","at","jo"], K:["pt","cd","uz","co"], L:["gb-eng","hr","gh","pa"],
};
const GROUP_OF: Record<string, string> = {};
for (const [l, codes] of Object.entries(GROUPS)) codes.forEach(c => GROUP_OF[c] = l);

const R32T: Record<number, [string, string]> = {
  73:["r A","r B"], 74:["w E","t ABCDF"], 75:["w F","r C"], 76:["w C","r F"],
  77:["w I","t CDFGH"], 78:["r E","r I"], 79:["w A","t CEFHI"], 80:["w L","t EHIJK"],
  81:["w D","t BEFIJ"], 82:["w G","t AEHIJ"], 83:["r K","r L"], 84:["w H","r J"],
  85:["w B","t EFGIJ"], 86:["w J","r H"], 87:["w K","t DEIJL"], 88:["r D","r G"],
};
const KO: Record<number, [number, number]> = {
  89:[74,77], 90:[73,75], 91:[76,78], 92:[79,80], 93:[83,84], 94:[81,82],
  95:[86,88], 96:[85,87], 97:[89,90], 98:[93,94], 99:[91,92], 100:[95,96],
  101:[97,98], 102:[99,100], 104:[101,102],
};
const API_STAGE: Record<string, string> = {
  GROUP_STAGE:"group", LAST_32:"r32", LAST_16:"r16",
  QUARTER_FINALS:"qf", SEMI_FINALS:"sf", THIRD_PLACE:"third", FINAL:"final",
};

const pairKey = (a: string, b: string) => [a, b].sort().join("|");

/* normalize one API match */
function readApi(m: any) {
  const stage = API_STAGE[m.stage];
  const home = codeOf(m.homeTeam), away = codeOf(m.awayTeam);
  const live = m.status === "IN_PLAY" || m.status === "PAUSED";
  const status = m.status === "FINISHED" ? "finished" : live ? "live" : "scheduled";
  let minute: string | null = null;
  if (m.status === "PAUSED") minute = "HT";
  else if (m.status === "IN_PLAY") {
    minute = m.minute != null ? `${m.minute}'`
      : `${Math.min(90, Math.max(1, Math.round((Date.now() - +new Date(m.utcDate)) / 60000)))}'`;
  }
  return {
    stage, home, away, status, minute,
    kickoff: m.utcDate,
    hs: m.score?.fullTime?.home ?? null, as: m.score?.fullTime?.away ?? null,
    hp: m.score?.penalties?.home ?? null, ap: m.score?.penalties?.away ?? null,
  };
}

/* group standings (pts → GD → GF) from our rows; returns code → 1|2|3|4 when complete */
function positions(rows: any[]): Record<string, { letter: string; pos: number }> {
  const out: Record<string, { letter: string; pos: number }> = {};
  for (const [letter, codes] of Object.entries(GROUPS)) {
    const t: Record<string, { pts: number; gd: number; gf: number }> = {};
    codes.forEach(c => t[c] = { pts: 0, gd: 0, gf: 0 });
    let fin = 0;
    for (const r of rows) {
      if (r.stage !== "group" || r.grp !== letter || r.status !== "finished") continue;
      fin++;
      t[r.home].gf += r.home_score; t[r.away].gf += r.away_score;
      t[r.home].gd += r.home_score - r.away_score; t[r.away].gd += r.away_score - r.home_score;
      if (r.home_score > r.away_score) t[r.home].pts += 3;
      else if (r.home_score < r.away_score) t[r.away].pts += 3;
      else { t[r.home].pts++; t[r.away].pts++; }
    }
    if (fin !== 6) continue;
    codes.slice().sort((x, y) =>
      t[y].pts - t[x].pts || t[y].gd - t[x].gd || t[y].gf - t[x].gf || x.localeCompare(y)
    ).forEach((c, i) => out[c] = { letter, pos: i + 1 });
  }
  return out;
}

function descMatches(desc: string, d: { letter: string; pos: number }): boolean {
  const [kind, ref] = desc.split(" ");
  if (kind === "w") return d.pos === 1 && d.letter === ref;
  if (kind === "r") return d.pos === 2 && d.letter === ref;
  return d.pos === 3 && ref.includes(d.letter); // t
}

function winnerOf(r: any): string | null {
  if (!r || r.status !== "finished" || r.home == null || r.away == null) return null;
  let h = r.home_score, a = r.away_score;
  if (h === a && r.home_pens != null) { h = r.home_pens; a = r.away_pens; }
  return h === a ? null : h > a ? r.home : r.away;
}
const loserOf = (r: any) => {
  const w = winnerOf(r);
  return w ? (w === r.home ? r.away : r.home) : null;
};

Deno.serve(async () => {
  // set via: npx supabase secrets set FOOTBALL_DATA_TOKEN=...  (or Dashboard → Edge Functions → Secrets)
  const token = Deno.env.get("FOOTBALL_DATA_TOKEN");
  if (!token) return new Response("FOOTBALL_DATA_TOKEN secret not set", { status: 500 });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const res = await fetch("https://api.football-data.org/v4/competitions/WC/matches", {
    headers: { "X-Auth-Token": token },
  });
  if (!res.ok) return new Response(`football-data.org error ${res.status}`, { status: 502 });
  const api = ((await res.json()).matches || []).map(readApi).filter((m: any) => m.stage);

  const { data: rows, error } = await sb.from("matches").select("*").order("match_no");
  if (error || !rows) return new Response("db read failed", { status: 500 });
  const byNo: Record<number, any> = {};
  rows.forEach(r => byNo[r.match_no] = r);

  const updates: Record<number, any> = {};
  const stage = (r: any, patch: any) => {
    const cur = { ...r, ...(updates[r.match_no] || {}) };
    const changed: any = {};
    for (const [k, v] of Object.entries(patch)) {
      const same = k === "kickoff" ? +new Date(cur[k]) === +new Date(v as string) : cur[k] === v;
      if (!same) changed[k] = v;
    }
    if (Object.keys(changed).length) {
      updates[r.match_no] = { ...(updates[r.match_no] || {}), ...changed };
      Object.assign(r, changed);
    }
  };
  const scorePatch = (a: any) => ({
    kickoff: a.kickoff, status: a.status, minute: a.minute,
    home_score: a.hs, away_score: a.as, home_pens: a.hp, away_pens: a.ap,
  });

  /* 1 ─ group stage: each pair of teams meets exactly once */
  const groupRows: Record<string, any> = {};
  rows.forEach(r => { if (r.stage === "group") groupRows[pairKey(r.home, r.away)] = r; });
  for (const a of api) {
    if (a.stage !== "group" || !a.home || !a.away) continue;
    const r = groupRows[pairKey(a.home, a.away)];
    if (!r) continue;
    // keep our home/away orientation aligned with the API's
    if (r.home !== a.home) stage(r, { home: a.home, away: a.away });
    stage(r, scorePatch(a));
  }

  /* 2 ─ round of 32: identify slots via final group positions */
  const pos = positions(rows);
  for (const a of api) {
    if (a.stage !== "r32" || !a.home || !a.away) continue;
    const d1 = pos[a.home], d2 = pos[a.away];
    if (!d1 || !d2) continue;
    for (const [no, [s1, s2]] of Object.entries(R32T)) {
      const fits = (descMatches(s1, d1) && descMatches(s2, d2)) ||
                   (descMatches(s1, d2) && descMatches(s2, d1));
      if (!fits) continue;
      const r = byNo[+no];
      stage(r, { home: a.home, away: a.away, ...scorePatch(a) });
      break;
    }
  }

  /* 3 ─ later rounds: expected pair = winners (or losers) of feeder matches */
  const laterNos = [89,90,91,92,93,94,95,96,97,98,99,100,101,102,103,104];
  for (const no of laterNos) {
    const r = byNo[no];
    const exp = no === 103
      ? [loserOf(byNo[101]), loserOf(byNo[102])]
      : KO[no].map(f => winnerOf(byNo[f]));
    if (!exp[0] || !exp[1]) continue;
    const a = api.find((x: any) => x.stage === r.stage && x.home && x.away &&
      pairKey(x.home, x.away) === pairKey(exp[0]!, exp[1]!));
    if (!a) continue;
    stage(r, { home: a.home, away: a.away, ...scorePatch(a) });
  }

  /* write everything that changed */
  let written = 0;
  for (const [no, patch] of Object.entries(updates)) {
    const { error: e } = await sb.from("matches").update(patch).eq("match_no", +no);
    if (!e) written++;
  }
  return new Response(JSON.stringify({ checked: api.length, updated: written }), {
    headers: { "Content-Type": "application/json" },
  });
});
