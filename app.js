/* ════════════════════════════════════════════════════════════════
   WC Predictor '26 — app logic (auth, views, editor, realtime)
   ════════════════════════════════════════════════════════════════ */

let sb = null, me = null;
const cache = {
  matches: [],        // all rows from public.matches
  brackets: [],       // my brackets
  leagues: [],        // leagues I'm in: {…, members:[{user_id, username}]}
  memberBrackets: [], // brackets of everyone in my leagues
  actual: null,       // derived real-world results
};
let currentView = "home";
let currentLeagueId = null;
let signupMode = false;
let tickTimer = null;

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

const SELECTED_KEY = "wc26-selected-bracket";
const getSelectedBracket = () => {
  const id = localStorage.getItem(SELECTED_KEY);
  return cache.brackets.find(b => b.id === id) || cache.brackets[0] || null;
};

/* ---------- patches ---------- */
const flag = code => `https://flagcdn.com/w80/${code}.png`;
function patch(t, cls = ""){
  if (!t) return `<span class="patch tbd ${cls}">— TBD —</span>`;
  const rk = t.rank ? `<i class="rk" title="FIFA world ranking">№${t.rank}</i>` : "";
  return `<span class="patch ${cls}"><img src="${flag(t.code)}" alt="" loading="lazy"><span>${esc(t.name)}</span>${rk}</span>`;
}
function tbdPatch(label, cls = ""){
  return `<span class="patch tbd ${cls}">${esc(label)}</span>`;
}
function userPatch(name, cls = ""){
  const init = (name || "?").trim().split(/\s+/).map(w => w[0]).join("").slice(0,2).toUpperCase();
  return `<span class="patch user ${cls}"><b>${esc(init)}</b><span>${esc(name)}</span></span>`;
}

/* ---------- formatting ---------- */
const fmtTime = iso => new Date(iso).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" });
const fmtDay = iso => new Date(iso).toLocaleDateString([], { weekday:"long", month:"long", day:"numeric" });
const sameLocalDay = (iso, d2 = new Date()) => {
  const d = new Date(iso);
  return d.getFullYear() === d2.getFullYear() && d.getMonth() === d2.getMonth() && d.getDate() === d2.getDate();
};

/* ════════════════════ boot ════════════════════ */
window.addEventListener("DOMContentLoaded", () => {
  // config.js is gitignored — fresh clones won't have it until they copy config.example.js
  if (typeof CONFIG === "undefined" || !CONFIG.SUPABASE_URL || CONFIG.SUPABASE_URL.includes("YOUR-PROJECT")){
    $("#setup").classList.remove("hidden");
    return;
  }
  sb = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
  wireStaticEvents();
  // defer all work out of the callback: supabase-js holds an internal auth
  // lock during onAuthStateChange, and queries inside it deadlock
  sb.auth.onAuthStateChange((_event, session) => setTimeout(() => handleSession(session), 0));
});

let loadedFor = null;
async function handleSession(session){
  if (!session){
    loadedFor = null; me = null;
    if (matchChannel){ sb.removeChannel(matchChannel); matchChannel = null; }
    $("#app").classList.add("hidden");
    $("#auth").classList.remove("hidden");
    return;
  }
  $("#auth").classList.add("hidden");
  if (loadedFor === session.user.id){ $("#app").classList.remove("hidden"); return; }
  loadedFor = session.user.id;
  try{
    await loadAll(session.user);
    $("#app").classList.remove("hidden");
    render();
  }catch(err){
    loadedFor = null;
    document.body.insertAdjacentHTML("beforeend",
      `<div style="position:fixed;inset:auto 12px 12px;z-index:999;background:#a83232;color:#fff;
        padding:12px 16px;border-radius:6px;font:14px sans-serif">
        Couldn't load your data: ${esc(err.message || err)} — pull to refresh or try again.</div>`);
  }
}

async function loadAll(user){
  const [{ data: prof }, { data: matches }, { data: brackets }] = await Promise.all([
    sb.from("profiles").select("*").eq("id", user.id).single(),
    sb.from("matches").select("*").order("kickoff"),
    sb.from("brackets").select("*").eq("user_id", user.id).order("bracket_no"),
  ]);
  me = prof || { id: user.id, username: user.email.split("@")[0] };
  cache.matches = matches || [];
  cache.brackets = brackets || [];
  await loadLeagues();
  recomputeActual();
  subscribeRealtime();
  startTicker();
}

async function loadLeagues(){
  const { data: myMems } = await sb.from("league_members").select("league_id").eq("user_id", me.id);
  const ids = (myMems || []).map(m => m.league_id);
  if (!ids.length){ cache.leagues = []; cache.memberBrackets = []; return; }
  const { data: leagues } = await sb.from("leagues")
    .select("*, league_members(user_id, profiles(username))").in("id", ids);
  cache.leagues = (leagues || []).map(l => ({
    ...l,
    members: (l.league_members || []).map(m => ({ user_id: m.user_id, username: m.profiles?.username || "player" })),
  }));
  const memberIds = [...new Set(cache.leagues.flatMap(l => l.members.map(m => m.user_id)))];
  const { data: mb } = memberIds.length
    ? await sb.from("brackets").select("id,user_id,name,picks,bracket_no").in("user_id", memberIds)
    : { data: [] };
  cache.memberBrackets = mb || [];
}

function recomputeActual(){ cache.actual = actualResults(cache.matches); }

let matchChannel = null;
function subscribeRealtime(){
  if (matchChannel) return; // already listening — channels can't be re-subscribed
  matchChannel = sb.channel("matches-live")
    .on("postgres_changes", { event:"*", schema:"public", table:"matches" }, payload => {
      const row = payload.new;
      if (!row || !row.match_no) return;
      const i = cache.matches.findIndex(m => m.match_no === row.match_no);
      if (i >= 0) cache.matches[i] = row; else cache.matches.push(row);
      recomputeActual();
      if (["home","live","leagues"].includes(currentView)) render();
    })
    .subscribe();
}

/* ════════════════════ scoring helpers ════════════════════ */
const scoreOf = picksRaw => scoreBracket(normalizePicks(picksRaw), cache.matches, cache.actual);

function leagueEntries(league){
  // every bracket of every member is one leaderboard entry
  const entries = [];
  for (const m of league.members){
    for (const b of cache.memberBrackets.filter(x => x.user_id === m.user_id)){
      const s = scoreOf(b.picks);
      entries.push({ username: m.username, bracketName: b.name, userId: m.user_id, ...s });
    }
  }
  entries.sort((a,b) => b.total - a.total);
  return entries;
}

/* ════════════════════ navigation / render ════════════════════ */
function switchView(v){
  currentView = v;
  $$(".bottomnav button").forEach(b => b.classList.toggle("active", b.dataset.nav === v));
  $$(".view").forEach(el => el.classList.toggle("active", el.id === "view-" + v));
  currentLeagueId = v === "leagues" ? currentLeagueId : null;
  render();
}

function render(){
  if (!me) return;
  if (currentView === "home") renderHome();
  else if (currentView === "desk") renderDesk();
  else if (currentView === "leagues") currentLeagueId ? renderLeagueDetail() : renderLeagues();
  else if (currentView === "live") renderLive();
  else if (currentView === "picks") renderPicks();
  $$(".view").forEach(el => el.classList.toggle("active", el.id === "view-" + currentView));
}

/* ════════════════════ HOME ════════════════════ */
function nextMatchInfo(){
  const now = Date.now();
  const live = cache.matches.find(m => m.status === "live");
  if (live) return { live: true, m: live };
  const next = cache.matches
    .filter(m => m.status === "scheduled" && +new Date(m.kickoff) > now)
    .sort((a,b) => +new Date(a.kickoff) - +new Date(b.kickoff))[0];
  return next ? { live: false, m: next } : null;
}

function matchTeamsHTML(m, ringPickId){
  const h = m.home ? teamByCode(m.home) : null;
  const a = m.away ? teamByCode(m.away) : null;
  const ring = id => ringPickId && id === ringPickId ? "ring" : "";
  const left = h ? patch(h, ring(h.id)) : tbdPatch(m.label ? m.label.split(" vs ")[0] : "TBD");
  const right = a ? patch(a, ring(a.id)) : tbdPatch(m.label ? m.label.split(" vs ")[1] || "TBD" : "TBD");
  return { left, right };
}

function renderHome(){
  const hour = new Date().getHours();
  const word = hour < 12 ? "Good Morning" : hour < 18 ? "Good Afternoon" : "Good Evening";
  const nm = nextMatchInfo();

  let kickoffHTML = `<div class="kickoff"><div class="lab">Tournament Complete</div></div>`;
  if (nm){
    const { left, right } = matchTeamsHTML(nm.m);
    const stageLab = nm.m.stage === "group" ? `Group ${nm.m.grp}` : STAGE_NAME[nm.m.stage];
    kickoffHTML = `
      <div class="kickoff">
        <div class="lab">${nm.live ? "Match In Progress" : "Next Kickoff"} · ${esc(stageLab)}</div>
        <div class="teams">${left}<span class="vs">vs</span>${right}</div>
        ${nm.live
          ? `<span class="live-now">● Live Now ${esc(nm.m.minute || "")}</span>`
          : `<div class="clock" id="clock" data-kick="${nm.m.kickoff}">
               <div class="cell"><b>--</b><i>days</i></div><div class="cell"><b>--</b><i>hrs</i></div>
               <div class="cell"><b>--</b><i>min</i></div><div class="cell"><b>--</b><i>sec</i></div>
             </div>
             <div class="when">${esc(fmtDay(nm.m.kickoff))} · ${esc(fmtTime(nm.m.kickoff))} your time</div>`}
      </div>`;
  }

  const bracketCards = cache.brackets.map(b => {
    const p = normalizePicks(b.picks);
    const prog = bracketProgress(p);
    const f4 = [97,98,99,100].map(q => p.win[q] ? patch(teamById(p.win[q])) : tbdPatch("—")).join("");
    const champ = p.win[104]
      ? `<span class="star">★</span>${patch(teamById(p.win[104]), "big ring")}`
      : `<span class="star" style="color:#55694f">☆</span>${tbdPatch("No champion yet")}`;
    return `
      <div class="card bcard" data-open-bracket="${b.id}">
        <button class="fav ${b.favorite ? "on" : ""}" data-fav="${b.id}" title="Favorite">★</button>
        <div class="bname">${esc(b.name)}</div>
        <div class="meta">
          <span class="tag ${prog.complete ? "gold" : ""}">${prog.complete ? "Complete" : "In Progress · " + prog.pct + "%"}</span>
        </div>
        <div class="f4lab">Final Four</div>
        <div class="f4">${f4}</div>
        <div class="f4lab">Champion</div>
        <div class="champline">${champ}</div>
      </div>`;
  }).join("");

  const leagueCards = cache.leagues.map(l => homeLeagueCard(l)).join("");

  $("#view-home").innerHTML = `
    <div class="hello"><div class="hi">${word}</div><h1>${esc(me.username)}</h1></div>
    ${kickoffHTML}
    <div class="section-title"><span>My Brackets · ${cache.brackets.length}</span>
      <button class="more" data-goto="desk">Bracket Desk ›</button></div>
    ${cache.brackets.length
      ? `<div class="hscroll">${bracketCards}</div>`
      : `<div class="card empty-note">No brackets yet — open the Bracket Desk to make your first one.</div>`}
    <div class="section-title"><span>My Groups · ${cache.leagues.length}</span>
      <button class="more" data-goto="leagues">All Groups ›</button></div>
    ${cache.leagues.length ? leagueCards
      : `<div class="card empty-note">You're not in any groups yet — create one and invite your friends.</div>`}`;
  tick();
}

function homeLeagueCard(l){
  const entries = leagueEntries(l);
  const bracketCount = cache.memberBrackets.filter(b => l.members.some(m => m.user_id === b.user_id)).length;
  const top3 = entries.slice(0,3).map((e,i) => `
    <div class="standrow"><span class="rk">${i+1}</span>${userPatch(e.username)}
      <span class="bn">${esc(e.bracketName)}</span><span class="pts">${e.total} pts</span></div>`).join("");
  return `
    <div class="card lcard" data-open-league="${l.id}">
      <div class="top"><h3>${esc(l.name)}</h3>
        <span class="tag ${l.is_private ? "red" : ""}">${l.is_private ? "Private" : "Public"}</span></div>
      <div class="nums">
        <span><b>${l.members.length}</b> member${l.members.length === 1 ? "" : "s"}</span>
        <span><b>${bracketCount}</b> bracket${bracketCount === 1 ? "" : "s"}</span>
      </div>
      <div class="standings">${top3 || `<div class="empty-note">No brackets scored yet</div>`}</div>
    </div>`;
}

/* live countdown */
function startTicker(){
  clearInterval(tickTimer);
  tickTimer = setInterval(tick, 1000);
}
function tick(){
  const el = $("#clock");
  if (!el) return;
  let dist = +new Date(el.dataset.kick) - Date.now();
  if (dist <= 0){
    // clamp at zero; the realtime feed flips the match to "live" and re-renders
    if (!el.dataset.zero){
      el.dataset.zero = "1";
      el.querySelectorAll("b").forEach(b => b.textContent = "00");
    }
    return;
  }
  const d = Math.floor(dist / 864e5), h = Math.floor(dist % 864e5 / 36e5),
        m = Math.floor(dist % 36e5 / 6e4), s = Math.floor(dist % 6e4 / 1e3);
  const cells = el.querySelectorAll("b");
  [d,h,m,s].forEach((v,i) => cells[i].textContent = String(v).padStart(2,"0"));
}

/* ════════════════════ BRACKET DESK ════════════════════ */
let deskFilter = "all";
function renderDesk(){
  const filtered = cache.brackets.filter(b => {
    const prog = bracketProgress(normalizePicks(b.picks));
    if (deskFilter === "progress") return !prog.complete;
    if (deskFilter === "complete") return prog.complete;
    if (deskFilter === "favorites") return b.favorite;
    return true;
  });
  const rows = filtered.map(b => {
    const prog = bracketProgress(normalizePicks(b.picks));
    return `
      <div class="card deskrow" data-open-bracket="${b.id}">
        <div class="top">
          <h3>${esc(b.name)}</h3>
          <button class="fav ${b.favorite ? "on" : ""}" data-fav="${b.id}">★</button>
          <button class="del" data-del="${b.id}" title="Delete">✕</button>
        </div>
        <div class="sub">
          <span class="tag ${prog.complete ? "gold" : ""}">${prog.complete ? "Complete" : "In Progress"}</span>
          <div class="pbar"><i style="width:${prog.pct}%"></i></div>
          <span class="pct">${prog.pct}% · ${prog.groupsDone}/12 groups · ${prog.koPicks}/32 knockout</span>
        </div>
      </div>`;
  }).join("");
  const f = (key, lab) => `<button class="fchip ${deskFilter === key ? "active" : ""}" data-filter="${key}">${lab}</button>`;
  $("#view-desk").innerHTML = `
    <div class="deskhead">
      <div><h2>Bracket Desk</h2>
        <div class="count">${cache.brackets.length} bracket${cache.brackets.length === 1 ? "" : "s"} made</div></div>
      <button class="btn gold" id="new-bracket">+ New Bracket</button>
    </div>
    <div class="filters">${f("all","All")}${f("progress","In Progress")}${f("complete","Complete")}${f("favorites","Favorites")}</div>
    ${rows || `<div class="card empty-note">Nothing here ${deskFilter === "all" ? "yet — make your first bracket!" : "under this filter."}</div>`}`;
}

async function createBracket(){
  const n = Math.max(0, ...cache.brackets.map(b => b.bracket_no)) + 1;
  const row = {
    user_id: me.id, bracket_no: n,
    name: `Bracket #${n} · ${me.username}`,
    picks: emptyPicks(),
  };
  const { data, error } = await sb.from("brackets").insert(row).select().single();
  if (error){ alert(error.message); return; }
  cache.brackets.push(data);
  openEditor(data.id);
}

/* ════════════════════ GROUPS (leagues) ════════════════════ */
function renderLeagues(){
  const cards = cache.leagues.map(l => homeLeagueCard(l)).join("");
  $("#view-leagues").innerHTML = `
    <div class="deskhead">
      <div><h2>Groups</h2><div class="count">${cache.leagues.length} joined</div></div>
      <button class="btn small" data-open-modal="score-overlay">Scoring Rules</button>
    </div>
    <div class="leagueforms">
      <div class="card"><h4>Create a Group</h4>
        <input class="field" id="nl-name" placeholder="Group name" maxlength="40">
        <label class="checkline"><input type="checkbox" id="nl-private"> Private (invite code only)</label>
        <button class="btn gold" id="nl-create" style="width:100%">Create</button>
      </div>
      <div class="card"><h4>Join with a Code</h4>
        <div class="row"><input class="field" id="jl-code" placeholder="ABC123" maxlength="6" style="text-transform:uppercase">
        <button class="btn gold" id="jl-join">Join</button></div>
        <p class="empty-note" style="padding:12px 0 0">Ask a friend for their group's invite code.</p>
      </div>
    </div>
    <div class="section-title"><span>My Groups</span></div>
    ${cards || `<div class="card empty-note">No groups yet.</div>`}`;
}

function renderLeagueDetail(){
  const l = cache.leagues.find(x => x.id === currentLeagueId);
  if (!l){ currentLeagueId = null; renderLeagues(); return; }
  const entries = leagueEntries(l);
  const bracketCount = entries.length;
  const rows = entries.map((e,i) => `
    <div class="lbrow ${i === 0 ? "first" : ""}" data-toggle-row>
      <span class="rk">${i+1}</span>${userPatch(e.username)}
      <span class="bn">${esc(e.bracketName)}</span>
      <span class="pts">${e.total}<i>pts</i></span>
      <div class="brk">
        <span>Groups <b>${e.groups}</b></span><span>Thirds <b>${e.thirds}</b></span>
        <span>Knockout <b>${e.knockout}</b></span><span>Max <b>${POINTS.MAX}</b></span>
      </div>
    </div>`).join("");
  $("#view-leagues").innerHTML = `
    <div class="leaguehead">
      <button class="back" id="league-back">‹ All Groups</button>
      <h2>${esc(l.name)}</h2>
      <div class="meta">
        <span class="tag ${l.is_private ? "red" : ""}">${l.is_private ? "Private" : "Public"}</span>
        <span class="tag">${l.members.length} members</span>
        <span class="tag">${bracketCount} brackets</span>
        <button class="codechip" data-copy-code="${esc(l.invite_code)}">Code: ${esc(l.invite_code)} ⧉</button>
        <button class="btn small" data-open-modal="score-overlay">Scoring</button>
      </div>
    </div>
    <div class="lb">${rows || `<div class="card empty-note">No brackets in this group yet.</div>`}</div>`;
}

/* ════════════════════ LIVE ════════════════════ */
function renderLive(){
  const today = cache.matches.filter(m => sameLocalDay(m.kickoff));
  const played = today.filter(m => m.status === "finished").length;
  const sel = getSelectedBracket();

  let perfHTML = "";
  if (sel){
    const s = scoreOf(sel.picks);
    const todayPts = s.events.filter(e => sameLocalDay(new Date(e.ts).toISOString())).reduce((a,e) => a + e.pts, 0);
    perfHTML = `
      <div class="section-title"><span>Today's Performance · ${esc(sel.name)}</span></div>
      <div class="perf">
        <div class="card"><b>+${todayPts}</b><i>points today</i></div>
        <div class="card"><b>${played}/${today.length || 0}</b><i>matches finished</i></div>
      </div>`;
  }

  const cards = today.map(m => {
    const { left, right } = matchTeamsHTML(m);
    const stageLab = m.stage === "group" ? `Group ${m.grp}` : STAGE_NAME[m.stage];
    const stat = m.status === "live"
      ? `<span class="stat live">● Live ${esc(m.minute || "")}</span>`
      : m.status === "finished"
        ? `<span class="stat ft">Full Time</span>`
        : `<span class="stat sched">${esc(fmtTime(m.kickoff))}</span>`;
    const score = m.status === "scheduled"
      ? `<div class="score">vs</div>`
      : `<div class="score">${m.home_score ?? "–"} : ${m.away_score ?? "–"}
           ${m.home_pens != null ? `<small>(${m.home_pens}–${m.away_pens} pens)</small>` : ""}</div>`;
    return `
      <div class="card mcard">
        <div class="meta"><span class="tag">${esc(stageLab)}</span>${stat}</div>
        <div class="row"><div class="side">${left}</div>${score}<div class="side away">${right}</div></div>
      </div>`;
  }).join("");

  $("#view-live").innerHTML = `
    <div class="livehead"><h2>Live · ${esc(fmtDay(new Date().toISOString()))}</h2>
      <span class="fractionpatch">${played} / ${today.length} played</span></div>
    ${perfHTML}
    ${cards || `<div class="card empty-note">No matches scheduled today.</div>`}`;
}

/* ════════════════════ MY PICKS ════════════════════ */
function renderPicks(){
  const sel = getSelectedBracket();
  if (!sel){
    $("#view-picks").innerHTML = `
      <div class="pickshead"><h2>My Picks</h2></div>
      <div class="card empty-note">Make a bracket first, then your picks show up here.</div>`;
    return;
  }
  const picks = normalizePicks(sel.picks);
  const thirdMap = validatePicks(picks);
  const prog = bracketProgress(picks);
  const options = cache.brackets.map(b =>
    `<option value="${b.id}" ${b.id === sel.id ? "selected" : ""}>${esc(b.name)}</option>`).join("");

  const groupCards = LETTERS.map(l => {
    const ord = picks.order[l];
    const ranked = ["1st","2nd","3rd"].map((p,i) => `
      <div class="rankedrow"><span class="p">${p}</span>
        ${ord[i] ? patch(teamById(ord[i]), i === 0 ? "ring" : "") : tbdPatch("not picked")}</div>`).join("");
    return `<div class="card pickgroup"><div class="lab">Group ${l}</div><div class="ranked">${ranked}</div></div>`;
  }).join("");

  const thirdsHTML = picks.thirds.length
    ? `<div class="patchwrap">${picks.thirds.map(l => patch(teamById(picks.order[l][2]))).join("")}</div>`
    : `<div class="empty-note">No best-thirds chosen yet.</div>`;

  const koHTML = [...BRACKET_ROUNDS, ["The Final",[104]], ["Bronze Final",[103]]].map(([title, ms]) => {
    const rows = ms.map(m => {
      const [a,b] = pickedTeams(m, picks, thirdMap);
      const w = picks.win[m];
      const duo = `
        ${a ? patch(a, w === a.id ? "ring" : (w ? "dim" : "")) : tbdPatch(slotLabel(m,0))}
        <span class="v">vs</span>
        ${b ? patch(b, w === b.id ? "ring" : (w ? "dim" : "")) : tbdPatch(slotLabel(m,1))}`;
      return `<div class="card pickmatch"><div class="lab">${STAGE_NAME[stageOfMatch(m)]} · Match ${m}</div>
        <div class="duo">${duo}</div></div>`;
    }).join("");
    return `<div class="stagechip">${title}</div>${rows}`;
  }).join("");

  $("#view-picks").innerHTML = `
    <div class="pickshead"><h2>My Picks</h2>
      <select class="field" id="pick-bracket">${options}</select></div>
    <div class="filters">
      <span class="tag ${prog.complete ? "gold" : ""}">${prog.complete ? "Complete" : "In Progress · " + prog.pct + "%"}</span>
      <button class="fchip" data-open-bracket="${sel.id}">Edit This Bracket</button>
    </div>
    <div class="stagechip">Group Stage</div>
    <div class="groups" style="padding:0">${groupCards}</div>
    <div class="stagechip">Best Third-Placed Teams · ${picks.thirds.length}/8</div>
    ${thirdsHTML}
    ${koHTML}`;
}

function slotLabel(m, side){
  if (R32[m]){
    const [kind, ref] = R32[m][side ? "b" : "a"];
    return kind === "w" ? `Winner Grp ${ref}` : kind === "r" ? `Runner-up Grp ${ref}` : `3rd · ${ref.split("").join("/")}`;
  }
  if (m === 103) return `Loser SF${side + 1}`;
  return `Winner M${KO[m][side]}`;
}

/* ════════════════════ EDITOR ════════════════════ */
let edBracket = null, edPicks = null, edThirdMap = {}, saveTimer = null;

function openEditor(id){
  edBracket = cache.brackets.find(b => b.id === id);
  if (!edBracket) return;
  edPicks = normalizePicks(edBracket.picks);
  edThirdMap = validatePicks(edPicks);
  $("#ed-name").textContent = edBracket.name;
  $("#ed-save").textContent = "saved";
  $("#editor").classList.add("show");
  edTab("groups");
  renderEditor();
}
function closeEditor(){
  $("#editor").classList.remove("show");
  edBracket = null;
  render();
}
function edTab(which){
  $$("[data-edtab]").forEach(b => b.classList.toggle("active", b.dataset.edtab === which));
  $("#ed-groups").classList.toggle("hidden", which !== "groups");
  $("#ed-bracket").classList.toggle("hidden", which !== "bracket");
  if (which === "bracket") requestAnimationFrame(drawWires);
}

function edChanged(){
  edThirdMap = validatePicks(edPicks);
  edBracket.picks = edPicks;
  renderEditor();
  $("#ed-save").textContent = "saving…";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const { error } = await sb.from("brackets")
      .update({ picks: edPicks, updated_at: new Date().toISOString() })
      .eq("id", edBracket.id);
    $("#ed-save").textContent = error ? "offline!" : "saved";
  }, 600);
}

function renderEditor(){
  const done = l => groupDone(edPicks, l);
  $("#dots").innerHTML = LETTERS.map(l =>
    `<button class="dot ${done(l) ? "done" : ""}" data-g="${l}">${l}</button>`).join("");

  $("#groups").innerHTML = LETTERS.map(l => {
    const ord = edPicks.order[l];
    const rows = GROUPS[l].map((_, i) => {
      const id = l + i, t = teamById(id), pos = ord.indexOf(id);
      let badge, cls = "";
      if (pos === 0) badge = `<span class="pos p1">1st</span>`;
      else if (pos === 1) badge = `<span class="pos p2">2nd</span>`;
      else if (pos === 2) badge = `<span class="pos p3">3rd</span>`;
      else if (ord.length >= 3){ badge = `<span class="pos out">out</span>`; cls = "eliminated"; }
      else badge = `<span class="pos">·</span>`;
      return `<div class="trow ${cls}" data-id="${id}">${badge}${patch(t)}</div>`;
    }).join("");
    return `<div class="gcard" id="group-${l}">
      <div class="ghead"><h2>Group ${l}</h2><span class="hint">${done(l) ? "locked in" : "tap in finishing order"}</span></div>
      ${rows}</div>`;
  }).join("");

  const panel = $("#thirds-panel");
  if (!LETTERS.every(done)){
    const left = LETTERS.filter(l => !done(l)).length;
    panel.innerHTML = `<h3>Best Third-Placed Teams</h3>
      <p class="locked-msg">Finish all twelve groups first — ${left} to go.</p>`;
  } else {
    const chips = LETTERS.map(l => {
      const t = teamById(edPicks.order[l][2]);
      return `<button class="third-chip ${edPicks.thirds.includes(l) ? "picked" : ""}" data-third="${l}">${patch(t)}</button>`;
    }).join("");
    panel.innerHTML = `<h3>Best Third-Placed Teams</h3>
      <p>Pick the <b>8 of 12</b> that advance — <b>${edPicks.thirds.length}/8</b> chosen</p>
      <div class="third-grid">${chips}</div>`;
  }
  renderEdBracket();
}

function edSlot(m, t, side){
  if (!t) return `<div class="slot tbd">${esc(slotLabel(m, side))}</div>`;
  const w = edPicks.win[m];
  const cls = w ? (w === t.id ? "winner" : "loser") : "";
  return `<div class="slot ${cls}" data-m="${m}" data-t="${t.id}">${patch(t)}</div>`;
}
function edMatch(m, label){
  const [a,b] = pickedTeams(m, edPicks, edThirdMap);
  return `<div class="match" id="m-${m}">
    <div class="mnum">${label || "Match " + m}</div>${edSlot(m,a,0)}${edSlot(m,b,1)}</div>`;
}

function renderEdBracket(){
  let html = "";
  for (const [title, ms] of BRACKET_ROUNDS){
    html += `<div class="round"><div class="round-title">${title}</div>` + ms.map(m => edMatch(m)).join("") + `</div>`;
  }
  html += `<div class="round final-col">
    <div class="round-title">The Final</div>${edMatch(104, "Final · July 19 · MetLife")}
    <div class="third-matchbox"><div class="round-title">Bronze Final</div>${edMatch(103, "Third Place")}</div></div>`;
  $("#bracket").innerHTML = `<svg id="wires"></svg>` + html;

  const champ = $("#champ");
  if (edPicks.win[104]){
    const t = teamById(edPicks.win[104]);
    champ.className = "champ show";
    champ.innerHTML = `<span class="star">★</span><div class="lab">World Champions 2026</div>
      <h2>${esc(t.name)}</h2><div style="margin-top:10px">${patch(t, "big ring")}</div>`;
  } else { champ.className = "champ"; champ.innerHTML = ""; }
  requestAnimationFrame(drawWires);
}

function drawWires(){
  const svg = $("#wires"), wrap = $("#bracket");
  if (!svg || !wrap || $("#ed-bracket").classList.contains("hidden")) return;
  const base = wrap.getBoundingClientRect();
  svg.setAttribute("width", wrap.scrollWidth);
  svg.setAttribute("height", wrap.scrollHeight);
  let paths = "";
  for (const [to, feeders] of Object.entries(KO)){
    for (const from of feeders){
      const eF = document.getElementById("m-" + from), eT = document.getElementById("m-" + to);
      if (!eF || !eT) continue;
      const r1 = eF.getBoundingClientRect(), r2 = eT.getBoundingClientRect();
      const x1 = r1.right - base.left, y1 = r1.top + r1.height/2 - base.top;
      const x2 = r2.left - base.left,  y2 = r2.top + r2.height/2 - base.top;
      const mid = (x1 + x2) / 2;
      const live = !!edPicks.win[from];
      paths += `<path d="M${x1} ${y1} H${mid} V${y2} H${x2}" fill="none"
        stroke="${live ? "rgba(201,162,39,.8)" : "rgba(201,162,39,.18)"}"
        stroke-width="${live ? 2 : 1.4}" ${live ? "" : 'stroke-dasharray="4 5"'}/>`;
    }
  }
  svg.innerHTML = paths;
}

/* fills whatever is still unpicked.
   smart=false → pure randomizer (every outcome is a coin flip)
   smart=true  → data-driven: FIFA rank + WC pedigree + live tournament form */
function edAutofill(smart){
  const shuffle = a => a.sort(() => Math.random() - .5);
  const formMap = smart ? computeForm(cache.matches) : null;
  const rating = id => strengthOf(id, formMap);
  // small jitter so repeated smart fills aren't identical, but upsets stay rare
  const jittered = id => rating(id) + (Math.random() * 8 - 4);

  for (const l of LETTERS){
    if (!groupDone(edPicks, l)){
      let left = GROUPS[l].map((_,i) => l+i).filter(id => !edPicks.order[l].includes(id));
      left = smart ? left.sort((a,b) => jittered(b) - jittered(a)) : shuffle(left);
      while (edPicks.order[l].length < 3) edPicks.order[l].push(left.shift());
    }
  }
  edThirdMap = validatePicks(edPicks);
  let pool = LETTERS.filter(l => !edPicks.thirds.includes(l));
  pool = smart
    ? pool.sort((a,b) => jittered(edPicks.order[b][2]) - jittered(edPicks.order[a][2]))
    : shuffle(pool);
  while (edPicks.thirds.length < 8) edPicks.thirds.push(pool.shift());
  edThirdMap = validatePicks(edPicks);

  const decide = (a, b) => {
    if (!smart) return Math.random() < .5 ? a.id : b.id;
    return Math.random() < winProb(rating(a.id), rating(b.id)) ? a.id : b.id;
  };
  for (const m of [...MATCH_ORDER.filter(m => m !== 103), 103]){
    if (edPicks.win[m]) continue;
    const [a,b] = pickedTeams(m, edPicks, edThirdMap);
    if (a && b) edPicks.win[m] = decide(a, b);
  }
  edChanged();
}

/* ════════════════════ events ════════════════════ */
function wireStaticEvents(){
  /* auth */
  $("#auth-swap").addEventListener("click", () => {
    signupMode = !signupMode;
    $("#auth-username").classList.toggle("hidden", !signupMode);
    $("#auth-go").textContent = signupMode ? "Create Account" : "Sign In";
    $("#auth-blurb").textContent = signupMode
      ? "Pick a display name — it goes on your brackets."
      : "Sign in to build brackets and battle your friends.";
    $("#auth-swap").innerHTML = signupMode
      ? `Already have an account? <a>Sign in</a>` : `New here? <a>Create an account</a>`;
    $("#auth-err").textContent = "";
  });
  $("#auth-go").addEventListener("click", doAuth);
  $("#auth-pass").addEventListener("keydown", e => { if (e.key === "Enter") doAuth(); });
  $("#signout").addEventListener("click", () => sb.auth.signOut());

  /* nav */
  $$(".bottomnav button").forEach(b => b.addEventListener("click", () => switchView(b.dataset.nav)));

  /* watch-in-Brave modal */
  $("#linkbox").textContent = CONFIG.WATCH_URL;
  $("#watch").addEventListener("click", () => $("#watch-overlay").classList.add("show"));
  $("#copy-link").addEventListener("click", async e => {
    try{ await navigator.clipboard.writeText(CONFIG.WATCH_URL); }
    catch(_){
      const ta = document.createElement("textarea");
      ta.value = CONFIG.WATCH_URL; document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); ta.remove();
    }
    e.target.textContent = "Copied! Now paste it in Brave";
    setTimeout(() => e.target.textContent = "Copy Link", 2600);
  });

  /* editor chrome */
  $("#ed-back").addEventListener("click", closeEditor);
  $$("[data-edtab]").forEach(b => b.addEventListener("click", () => edTab(b.dataset.edtab)));
  $("#ed-fill-smart").addEventListener("click", () => edAutofill(true));
  $("#ed-fill-random").addEventListener("click", () => edAutofill(false));
  $("#ed-clear").addEventListener("click", () => {
    if (!confirm("Clear every pick in this bracket?")) return;
    edPicks = emptyPicks();
    edChanged();
  });
  window.addEventListener("resize", drawWires);

  /* delegated clicks (views + editor are re-rendered HTML) */
  document.addEventListener("click", onDelegatedClick);
}

async function doAuth(){
  const email = $("#auth-email").value.trim(), pass = $("#auth-pass").value;
  const err = $("#auth-err");
  err.textContent = "";
  if (!email || !pass){ err.textContent = "Email and password, please."; return; }
  if (signupMode){
    const username = $("#auth-username").value.trim();
    if (username.length < 2){ err.textContent = "Pick a display name (2+ characters)."; return; }
    const { data, error } = await sb.auth.signUp({ email, password: pass, options: { data: { username } } });
    if (error){ err.textContent = error.message; return; }
    if (!data.session) err.textContent = "Check your email to confirm your account, then sign in.";
  } else {
    const { error } = await sb.auth.signInWithPassword({ email, password: pass });
    if (error) err.textContent = error.message;
  }
}

async function onDelegatedClick(e){
  const t = e.target;

  /* modal close + open */
  const closer = t.closest("[data-close]");
  if (closer){ $("#" + closer.dataset.close).classList.remove("show"); return; }
  const opener = t.closest("[data-open-modal]");
  if (opener){ $("#" + opener.dataset.openModal).classList.add("show"); return; }
  if (t.classList.contains("overlay")){ t.classList.remove("show"); return; }

  /* favorites (before open-bracket so the star doesn't open the editor) */
  const fav = t.closest("[data-fav]");
  if (fav){
    e.stopPropagation();
    const b = cache.brackets.find(x => x.id === fav.dataset.fav);
    if (b){
      b.favorite = !b.favorite;
      fav.classList.toggle("on", b.favorite);
      await sb.from("brackets").update({ favorite: b.favorite }).eq("id", b.id);
      if (currentView === "desk") renderDesk();
    }
    return;
  }
  const del = t.closest("[data-del]");
  if (del){
    e.stopPropagation();
    const b = cache.brackets.find(x => x.id === del.dataset.del);
    if (b && confirm(`Delete "${b.name}"? This can't be undone.`)){
      await sb.from("brackets").delete().eq("id", b.id);
      cache.brackets = cache.brackets.filter(x => x.id !== b.id);
      render();
    }
    return;
  }

  /* navigation shortcuts */
  const goto = t.closest("[data-goto]");
  if (goto){ switchView(goto.dataset.goto); return; }
  const ob = t.closest("[data-open-bracket]");
  if (ob){ openEditor(ob.dataset.openBracket); return; }
  const ol = t.closest("[data-open-league]");
  if (ol){ currentLeagueId = ol.dataset.openLeague; currentView = "leagues"; render(); return; }
  if (t.closest("#league-back")){ currentLeagueId = null; render(); return; }
  if (t.closest("#new-bracket")){ createBracket(); return; }

  /* desk filter chips */
  const fc = t.closest("[data-filter]");
  if (fc){ deskFilter = fc.dataset.filter; renderDesk(); return; }

  /* leaderboard row expand */
  const lbr = t.closest("[data-toggle-row]");
  if (lbr){ lbr.classList.toggle("open"); return; }

  /* copy invite code */
  const cc = t.closest("[data-copy-code]");
  if (cc){
    try{ await navigator.clipboard.writeText(cc.dataset.copyCode); }catch(_){}
    cc.textContent = "Copied!";
    setTimeout(() => render(), 1400);
    return;
  }

  /* league create / join */
  if (t.closest("#nl-create")){
    const name = $("#nl-name").value.trim();
    if (name.length < 2) return;
    const { error } = await sb.from("leagues")
      .insert({ name, owner_id: me.id, is_private: $("#nl-private").checked });
    if (error){ alert(error.message); return; }
    await loadLeagues(); render();
    return;
  }
  if (t.closest("#jl-join")){
    const code = $("#jl-code").value.trim();
    if (!code) return;
    const { error } = await sb.rpc("join_league", { code });
    if (error){ alert(error.message); return; }
    await loadLeagues(); render();
    return;
  }

  /* picks-page bracket selector handled via change event below */

  /* ---- editor interactions ---- */
  if (!edBracket) return;
  const dot = t.closest(".dot");
  if (dot){ document.getElementById("group-" + dot.dataset.g)?.scrollIntoView({ block:"center" }); return; }
  const trow = t.closest(".trow");
  if (trow){
    const id = trow.dataset.id, l = id[0], ord = edPicks.order[l], i = ord.indexOf(id);
    if (i >= 0) ord.splice(i, 1);
    else if (ord.length < 3) ord.push(id);
    edChanged(); return;
  }
  const chip = t.closest(".third-chip");
  if (chip){
    const l = chip.dataset.third, i = edPicks.thirds.indexOf(l);
    if (i >= 0) edPicks.thirds.splice(i, 1);
    else if (edPicks.thirds.length < 8) edPicks.thirds.push(l);
    edChanged(); return;
  }
  const slot = t.closest(".slot[data-m]");
  if (slot){
    const m = +slot.dataset.m, id = slot.dataset.t;
    if (edPicks.win[m] === id) delete edPicks.win[m]; else edPicks.win[m] = id;
    edChanged(); return;
  }
}

document.addEventListener("change", e => {
  if (e.target.id === "pick-bracket"){
    localStorage.setItem(SELECTED_KEY, e.target.value);
    renderPicks();
  }
});
