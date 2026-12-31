import fs from "node:fs";
import { ask, today } from "./oceny.js";
import { PAGE, database, parts, querier } from "./lista.mjs";
import { directory, pacer } from "./klany.mjs";
const env = { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, turn = pacer(170);
const get = async (w) => { for (let i = 0; i < 3; i++) try { return await turn(w); } catch (e) { console.log("blad", e.message); } return null; };
const raw = async (m, p) => { const r = await (await fetch(`https://api.worldoftanks.eu/wot/${m}/?${new URLSearchParams({ application_id: env.WG_APP_ID, ...p })}`)).json(); console.log("==", m, JSON.stringify(r.error || r.data).slice(0, 2600)); };
const D = "500265310";
await raw("clanratings/clans", { clan_id: D });
await raw("globalmap/claninfo", { clan_id: D });
await raw("stronghold/claninfo", { clan_id: D });
await raw("clanratings/dates", { limit: 3 });
await raw("globalmap/seasons", { limit: 3 });
await raw("globalmap/events", { limit: 3 });
await raw("clans/glossary", {});
const query = querier((await database("battle-assistant")).uuid), means = [];
for (let last = 0, p; ; last = p.at(-1).id) { p = await query("SELECT id, tag, known, wn8, wnx, day FROM means WHERE id > ?1 ORDER BY id LIMIT ?2", [last, PAGE]); means.push(...p); if (p.length < PAGE) break; }
console.log("means", means.length);
const ids = means.map((m) => m.id), out = {}, F = ["efficiency", "fb_elo_rating_10", "fb_elo_rating_8", "fb_elo_rating_6", "gm_elo_rating_10", "gm_elo_rating_8", "gm_elo_rating_6", "rating_fort", "wins_ratio_avg", "global_rating_weighted_avg", "battles_count_avg_daily", "v10l_avg"];
const add = (k, a) => { for (const id in a || {}) (out[id] ||= {})[k] = a[id]; };
await Promise.all(parts(ids, 100).map(async (p) => {
  add("r", await get(() => ask(env, "clanratings/clans", { clan_id: p }, [...F.map((f) => f + ".value"), "exclude_reasons"])));
  add("g", await get(() => ask(env, "globalmap/claninfo", { clan_id: p }, ["ratings", "statistics"])));
  add("s", await get(() => ask(env, "stronghold/claninfo", { clan_id: p }, [])));
}));
fs.writeFileSync("dane.json", JSON.stringify({ means, out }));
