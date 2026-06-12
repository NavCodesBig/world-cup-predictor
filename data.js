/* ════════════════════════════════════════════════════════════════
   Tournament data + pure scoring logic. No DOM, no network.
   Team ids are "A0".."L3" (group letter + index inside the group).
   ════════════════════════════════════════════════════════════════ */

const GROUPS = {
  A:[["Mexico","mx"],["South Africa","za"],["South Korea","kr"],["Czechia","cz"]],
  B:[["Canada","ca"],["Bosnia & Herz.","ba"],["Qatar","qa"],["Switzerland","ch"]],
  C:[["Brazil","br"],["Morocco","ma"],["Haiti","ht"],["Scotland","gb-sct"]],
  D:[["United States","us"],["Paraguay","py"],["Australia","au"],["Türkiye","tr"]],
  E:[["Germany","de"],["Curaçao","cw"],["Ivory Coast","ci"],["Ecuador","ec"]],
  F:[["Netherlands","nl"],["Japan","jp"],["Sweden","se"],["Tunisia","tn"]],
  G:[["Belgium","be"],["Egypt","eg"],["Iran","ir"],["New Zealand","nz"]],
  H:[["Spain","es"],["Cape Verde","cv"],["Saudi Arabia","sa"],["Uruguay","uy"]],
  I:[["France","fr"],["Senegal","sn"],["Iraq","iq"],["Norway","no"]],
  J:[["Argentina","ar"],["Algeria","dz"],["Austria","at"],["Jordan","jo"]],
  K:[["Portugal","pt"],["DR Congo","cd"],["Uzbekistan","uz"],["Colombia","co"]],
  L:[["England","gb-eng"],["Croatia","hr"],["Ghana","gh"],["Panama","pa"]],
};
const LETTERS = Object.keys(GROUPS);

const ID_BY_CODE = {};
LETTERS.forEach(l => GROUPS[l].forEach(([, code], i) => { ID_BY_CODE[code] = l + i; }));

function teamById(id){
  const [name, code] = GROUPS[id[0]][+id[1]];
  return { id, name, code };
}
const teamByCode = code => ID_BY_CODE[code] ? teamById(ID_BY_CODE[code]) : null;

/* ---------- official knockout template ---------- */
const R32 = {
  73:{a:["r","A"],b:["r","B"]}, 74:{a:["w","E"],b:["t","ABCDF"]},
  75:{a:["w","F"],b:["r","C"]}, 76:{a:["w","C"],b:["r","F"]},
  77:{a:["w","I"],b:["t","CDFGH"]}, 78:{a:["r","E"],b:["r","I"]},
  79:{a:["w","A"],b:["t","CEFHI"]}, 80:{a:["w","L"],b:["t","EHIJK"]},
  81:{a:["w","D"],b:["t","BEFIJ"]}, 82:{a:["w","G"],b:["t","AEHIJ"]},
  83:{a:["r","K"],b:["r","L"]}, 84:{a:["w","H"],b:["r","J"]},
  85:{a:["w","B"],b:["t","EFGIJ"]}, 86:{a:["w","J"],b:["r","H"]},
  87:{a:["w","K"],b:["t","DEIJL"]}, 88:{a:["r","D"],b:["r","G"]},
};
const THIRD_SLOTS = [74,77,79,80,81,82,85,87];
const KO = {
  89:[74,77], 90:[73,75], 91:[76,78], 92:[79,80],
  93:[83,84], 94:[81,82], 95:[86,88], 96:[85,87],
  97:[89,90], 98:[93,94], 99:[91,92], 100:[95,96],
  101:[97,98], 102:[99,100], 104:[101,102],
};
const MATCH_ORDER = [...Object.keys(R32).map(Number), 89,90,91,92,93,94,95,96,97,98,99,100,101,102,103,104];
const BRACKET_ROUNDS = [
  ["Round of 32",[74,77,73,75,83,84,81,82,76,78,79,80,86,88,85,87]],
  ["Round of 16",[89,90,93,94,91,92,95,96]],
  ["Quarter-Finals",[97,98,99,100]],
  ["Semi-Finals",[101,102]],
];

const stageOfMatch = n =>
  n <= 72 ? "group" : n <= 88 ? "r32" : n <= 96 ? "r16" :
  n <= 100 ? "qf" : n <= 102 ? "sf" : n === 103 ? "third" : "final";

/* ---------- scoring rules (max 2,640 pts) ---------- */
const POINTS = {
  groupWinner: 20, runnerUp: 10, thirdPlace: 10, perfectBonus: 20,
  bestThird: 10,
  r32: 30, r16: 50, qf: 80, sf: 120, final: 400, third: 0,
  MAX: 2640,
};
const STAGE_NAME = { group:"Group Stage", r32:"Round of 32", r16:"Round of 16", qf:"Quarter-Final", sf:"Semi-Final", third:"Bronze Final", final:"Final" };

/* ---------- pick helpers (shared with the editor) ---------- */
function emptyPicks(){
  const p = { order:{}, thirds:[], win:{} };
  LETTERS.forEach(l => p.order[l] = []);
  return p;
}
function normalizePicks(raw){
  const p = emptyPicks();
  if (raw && typeof raw === "object"){
    LETTERS.forEach(l => { if (Array.isArray(raw.order?.[l])) p.order[l] = raw.order[l].slice(0,3); });
    if (Array.isArray(raw.thirds)) p.thirds = raw.thirds.slice(0,8);
    if (raw.win && typeof raw.win === "object") p.win = { ...raw.win };
  }
  return p;
}
const groupDone = (picks, l) => picks.order[l].length >= 3;

/* best-third → bracket-slot assignment (max bipartite matching) */
function assignThirds(picks){
  const taken = {};
  function tryPlace(g, seen){
    for (const m of THIRD_SLOTS){
      if (!R32[m].b[1].includes(g) || seen.has(m)) continue;
      seen.add(m);
      if (!(m in taken) || tryPlace(taken[m], seen)){ taken[m] = g; return true; }
    }
    return false;
  }
  for (const g of picks.thirds) tryPlace(g, new Set());
  return taken; // matchNo -> group letter
}

/* the two teams of any match according to a user's picks */
function pickedTeams(m, picks, thirdMap){
  if (R32[m]){
    return ["a","b"].map(side => {
      const [kind, ref] = R32[m][side];
      if (kind === "t"){
        const g = thirdMap[m];
        return g && groupDone(picks, g) ? teamById(picks.order[g][2]) : null;
      }
      if (!groupDone(picks, ref)) return null;
      return teamById(picks.order[ref][kind === "w" ? 0 : 1]);
    });
  }
  if (m === 103){
    return [101,102].map(sf => {
      const [a,b] = pickedTeams(sf, picks, thirdMap), w = picks.win[sf];
      if (!a || !b || !w) return null;
      return w === a.id ? b : a;
    });
  }
  return KO[m].map(f => picks.win[f] ? teamById(picks.win[f]) : null);
}

/* drop downstream picks that no longer hold after an edit */
function validatePicks(picks){
  picks.thirds = picks.thirds.filter(l => groupDone(picks, l));
  const thirdMap = assignThirds(picks);
  for (const m of MATCH_ORDER){
    if (!picks.win[m]) continue;
    const [a,b] = pickedTeams(m, picks, thirdMap);
    if (!a || !b || (picks.win[m] !== a.id && picks.win[m] !== b.id)) delete picks.win[m];
  }
  return thirdMap;
}

function bracketProgress(picks){
  const groupsDone = LETTERS.filter(l => groupDone(picks, l)).length;
  const koPicks = MATCH_ORDER.filter(m => picks.win[m]).length;
  const total = 12 + 8 + 32;
  const done = groupsDone + picks.thirds.length + koPicks;
  return {
    groupsDone, thirds: picks.thirds.length, koPicks,
    pct: Math.round(done / total * 100),
    complete: groupsDone === 12 && picks.thirds.length === 8 && koPicks === 32,
  };
}

/* ════════════════════════════════════════════════════════════════
   Real-world results, derived from the `matches` table rows
   ════════════════════════════════════════════════════════════════ */

/* live/finished standings of one football group (pts → GD → GF) */
function groupStandings(matchRows, letter){
  const table = {};
  GROUPS[letter].forEach(([, code]) => table[code] = { code, pts:0, gd:0, gf:0, played:0 });
  let finished = 0;
  for (const r of matchRows){
    if (r.stage !== "group" || r.grp !== letter || r.status !== "finished") continue;
    if (!(r.home in table) || !(r.away in table)) continue;
    finished++;
    const h = table[r.home], a = table[r.away];
    h.played++; a.played++;
    h.gf += r.home_score; a.gf += r.away_score;
    h.gd += r.home_score - r.away_score; a.gd += r.away_score - r.home_score;
    if (r.home_score > r.away_score) h.pts += 3;
    else if (r.home_score < r.away_score) a.pts += 3;
    else { h.pts++; a.pts++; }
  }
  const order = Object.values(table)
    .sort((x,y) => y.pts - x.pts || y.gd - x.gd || y.gf - x.gf || x.code.localeCompare(y.code))
    .map(t => ID_BY_CODE[t.code]);
  return { order, complete: finished === 6 };
}

function matchWinnerId(r){
  if (r.status !== "finished" || r.home == null || r.away == null) return null;
  let hs = r.home_score, as = r.away_score;
  if (hs === as && r.home_pens != null && r.away_pens != null){ hs = r.home_pens; as = r.away_pens; }
  if (hs === as) return null;
  return ID_BY_CODE[hs > as ? r.home : r.away] || null;
}

function actualResults(matchRows){
  const order = {}, groupTs = {};
  let lastGroupTs = null;
  for (const l of LETTERS){
    const s = groupStandings(matchRows, l);
    order[l] = s.complete ? s.order.slice(0,3) : null;
    if (s.complete){
      const ts = Math.max(...matchRows.filter(r => r.stage === "group" && r.grp === l).map(r => +new Date(r.kickoff)));
      groupTs[l] = ts;
      lastGroupTs = Math.max(lastGroupTs || 0, ts);
    }
  }
  // thirds that really advanced = any team appearing in a R32 row that
  // finished 3rd in its (completed) group
  const thirdsAdvanced = new Set();
  let r32Filled = 0;
  for (const r of matchRows){
    if (r.stage !== "r32") continue;
    if (r.home && r.away) r32Filled++;
    for (const code of [r.home, r.away]){
      const id = code && ID_BY_CODE[code];
      if (!id) continue;
      const l = id[0];
      if (order[l] && order[l][2] === id) thirdsAdvanced.add(l);
    }
  }
  const winners = {};
  for (const r of matchRows){
    if (r.stage === "group") continue;
    const w = matchWinnerId(r);
    if (w) winners[r.match_no] = w;
  }
  return { order, groupTs, lastGroupTs, thirdsAdvanced, thirdsKnown: r32Filled === 16, winners };
}

/* score one bracket against reality; events carry timestamps so the
   Live page can show "points earned today" */
function scoreBracket(picks, matchRows, actual){
  const A = actual || actualResults(matchRows);
  const events = [];
  let groups = 0, thirds = 0, knockout = 0;

  for (const l of LETTERS){
    if (!A.order[l]) continue;
    const mine = picks.order[l], real = A.order[l];
    let g = 0;
    if (mine[0] === real[0]) g += POINTS.groupWinner;
    if (mine[1] === real[1]) g += POINTS.runnerUp;
    if (mine[2] === real[2]) g += POINTS.thirdPlace;
    if (mine[0] === real[0] && mine[1] === real[1] && mine[2] === real[2]) g += POINTS.perfectBonus;
    if (g){ groups += g; events.push({ pts: g, ts: A.groupTs[l], label: `Group ${l} result` }); }
  }

  if (A.thirdsKnown){
    for (const l of picks.thirds){
      if (A.thirdsAdvanced.has(l)){
        thirds += POINTS.bestThird;
        events.push({ pts: POINTS.bestThird, ts: A.lastGroupTs, label: `3rd place · Group ${l}` });
      }
    }
  }

  for (const r of matchRows){
    if (r.stage === "group") continue;
    const w = A.winners[r.match_no];
    if (!w || picks.win[r.match_no] !== w) continue;
    const pts = POINTS[r.stage] || 0;
    if (!pts) continue;
    knockout += pts;
    events.push({ pts, ts: +new Date(r.kickoff), label: `${STAGE_NAME[r.stage]} · ${teamById(w).name}` });
  }

  return { total: groups + thirds + knockout, groups, thirds, knockout, events };
}
