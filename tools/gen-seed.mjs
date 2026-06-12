// Generates the matches seed and appends it to ../supabase-schema.sql
// Group-stage fixtures per the published 2026 schedule (Al Jazeera, June 11 2026).
// TZ offsets for June 2026: ET=-4 (EDT), PT=-7 (PDT), CDT=-5, CST=-6 (Mexico, no DST).
import { appendFileSync } from "node:fs";

const TZ = { ET: -4, PT: -7, CDT: -5, CST: -6 };

// [date, "h:mmam/pm", tz, homeCode, awayCode, group]
const FIXTURES = [
  ["2026-06-11","1pm","CST","mx","za","A"], ["2026-06-11","8pm","CST","kr","cz","A"],
  ["2026-06-12","3pm","ET","ca","ba","B"],  ["2026-06-12","6pm","PT","us","py","D"],
  ["2026-06-13","12pm","PT","qa","ch","B"], ["2026-06-13","6pm","ET","br","ma","C"],
  ["2026-06-13","9pm","ET","ht","gb-sct","C"], ["2026-06-13","6pm","PT","au","tr","D"],
  ["2026-06-14","12pm","CDT","de","cw","E"], ["2026-06-14","3pm","CDT","nl","jp","F"],
  ["2026-06-14","7pm","ET","ci","ec","E"],  ["2026-06-14","8pm","CST","se","tn","F"],
  ["2026-06-15","12pm","ET","es","cv","H"], ["2026-06-15","12pm","PT","be","eg","G"],
  ["2026-06-15","6pm","ET","sa","uy","H"],  ["2026-06-15","6pm","PT","ir","nz","G"],
  ["2026-06-16","3pm","ET","fr","sn","I"],  ["2026-06-16","6pm","ET","iq","no","I"],
  ["2026-06-16","8pm","CDT","ar","dz","J"], ["2026-06-16","9pm","PT","at","jo","J"],
  ["2026-06-17","12pm","CDT","pt","cd","K"],["2026-06-17","3pm","CDT","gb-eng","hr","L"],
  ["2026-06-17","7pm","ET","gh","pa","L"],  ["2026-06-17","8pm","CST","uz","co","K"],
  ["2026-06-18","12pm","ET","cz","za","A"], ["2026-06-18","12pm","PT","ch","ba","B"],
  ["2026-06-18","3pm","PT","ca","qa","B"],  ["2026-06-18","7pm","CST","mx","kr","A"],
  ["2026-06-19","6pm","ET","gb-sct","ma","C"], ["2026-06-19","12pm","PT","us","au","D"],
  ["2026-06-19","8:30pm","ET","br","ht","C"], ["2026-06-19","9pm","PT","tr","py","D"],
  ["2026-06-20","12pm","CDT","nl","se","F"], ["2026-06-20","4pm","ET","de","ci","E"],
  ["2026-06-20","7pm","CDT","ec","cw","E"], ["2026-06-20","10pm","CST","tn","jp","F"],
  ["2026-06-21","12pm","ET","es","sa","H"], ["2026-06-21","12pm","PT","be","ir","G"],
  ["2026-06-21","6pm","ET","uy","cv","H"],  ["2026-06-21","6pm","PT","nz","eg","G"],
  ["2026-06-22","12pm","CDT","ar","at","J"],["2026-06-22","5pm","ET","fr","iq","I"],
  ["2026-06-22","8pm","ET","no","sn","I"],  ["2026-06-22","8pm","PT","jo","dz","J"],
  ["2026-06-23","12pm","CDT","pt","uz","K"],["2026-06-23","4pm","ET","gb-eng","gh","L"],
  ["2026-06-23","7pm","ET","pa","hr","L"],  ["2026-06-23","8pm","CST","co","cd","K"],
  ["2026-06-24","12pm","PT","ch","ca","B"], ["2026-06-24","12pm","PT","ba","qa","B"],
  ["2026-06-24","6pm","ET","gb-sct","br","C"], ["2026-06-24","6pm","ET","ma","ht","C"],
  ["2026-06-24","7pm","CST","cz","mx","A"], ["2026-06-24","7pm","CST","za","kr","A"],
  ["2026-06-25","4pm","ET","ec","de","E"],  ["2026-06-25","4pm","ET","cw","ci","E"],
  ["2026-06-25","6pm","CDT","jp","se","F"], ["2026-06-25","6pm","CDT","tn","nl","F"],
  ["2026-06-25","7pm","PT","tr","us","D"],  ["2026-06-25","7pm","PT","py","au","D"],
  ["2026-06-26","3pm","ET","no","fr","I"],  ["2026-06-26","3pm","ET","sn","iq","I"],
  ["2026-06-26","7pm","CDT","cv","sa","H"], ["2026-06-26","6pm","CST","uy","es","H"],
  ["2026-06-26","8pm","PT","eg","ir","G"],  ["2026-06-26","8pm","PT","nz","be","G"],
  ["2026-06-27","5pm","ET","pa","gb-eng","L"], ["2026-06-27","5pm","ET","hr","gh","L"],
  ["2026-06-27","7:30pm","ET","co","pt","K"], ["2026-06-27","7:30pm","ET","cd","uz","K"],
  ["2026-06-27","9pm","CDT","dz","at","J"], ["2026-06-27","9pm","CDT","jo","ar","J"],
];

function toUTC(date, time, tz) {
  const m = time.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/);
  let h = +m[1] % 12 + (m[3] === "pm" ? 12 : 0);
  const min = +(m[2] || 0);
  const d = new Date(Date.UTC(...date.split("-").map(Number).map((v, i) => i === 1 ? v - 1 : v), h, min));
  d.setUTCHours(d.getUTCHours() - TZ[tz]); // local = UTC + offset  =>  UTC = local - offset
  return d.toISOString().replace(".000Z", "Z");
}

// knockout template (matches app data.js)
const R32 = {
  73:["r A","r B"], 74:["w E","t ABCDF"], 75:["w F","r C"], 76:["w C","r F"],
  77:["w I","t CDFGH"], 78:["r E","r I"], 79:["w A","t CEFHI"], 80:["w L","t EHIJK"],
  81:["w D","t BEFIJ"], 82:["w G","t AEHIJ"], 83:["r K","r L"], 84:["w H","r J"],
  85:["w B","t EFGIJ"], 86:["w J","r H"], 87:["w K","t DEIJL"], 88:["r D","r G"],
};
const KO = {
  89:[74,77],90:[73,75],91:[76,78],92:[79,80],93:[83,84],94:[81,82],95:[86,88],96:[85,87],
  97:[89,90],98:[93,94],99:[91,92],100:[95,96],101:[97,98],102:[99,100],104:[101,102],
};
const sideLabel = s => {
  const [k, ref] = s.split(" ");
  return k === "w" ? `Winner Group ${ref}` : k === "r" ? `Runner-up Group ${ref}` : `3rd Place ${ref.split("").join("/")}`;
};
// placeholder knockout dates per the official calendar (kick-off times TBC → 20:00Z)
const KO_DATE = {
  73:"06-28",74:"06-28",75:"06-28",76:"06-29",77:"06-29",78:"06-29",79:"06-30",80:"06-30",
  81:"06-30",82:"07-01",83:"07-01",84:"07-01",85:"07-02",86:"07-02",87:"07-03",88:"07-03",
  89:"07-04",90:"07-04",91:"07-05",92:"07-05",93:"07-06",94:"07-06",95:"07-07",96:"07-07",
  97:"07-09",98:"07-09",99:"07-10",100:"07-11",101:"07-14",102:"07-15",103:"07-18",104:"07-19",
};
const KO_STAGE = n => n <= 88 ? "r32" : n <= 96 ? "r16" : n <= 100 ? "qf" : n <= 102 ? "sf" : n === 103 ? "third" : "final";

let rows = FIXTURES.map(([d, t, tz, h, a, g], i) =>
  `(${i + 1},'group','${g}',null,'${h}','${a}','${toUTC(d, t, tz)}')`);

for (let n = 73; n <= 104; n++) {
  const label = n === 103 ? "Loser SF1 vs Loser SF2"
    : R32[n] ? `${sideLabel(R32[n][0])} vs ${sideLabel(R32[n][1])}`
    : `Winner ${KO[n][0]} vs Winner ${KO[n][1]}`;
  rows.push(`(${n},'${KO_STAGE(n)}',null,'${label.replace(/'/g, "''")}',null,null,'2026-${KO_DATE[n]}T20:00:00Z')`);
}

const sql = `
insert into public.matches (match_no, stage, grp, label, home, away, kickoff) values
${rows.join(",\n")};
`;
appendFileSync(new URL("../supabase-schema.sql", import.meta.url), sql);
console.log(`Appended ${rows.length} match rows to supabase-schema.sql`);
