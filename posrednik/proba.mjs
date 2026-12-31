import fs from "node:fs";
import { ask, today } from "./oceny.js";
import { PAGE, database, parts, querier } from "./lista.mjs";
import { directory, pacer } from "./klany.mjs";
const env = { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, turn = pacer(170);
const get = async (w) => { for (let i = 0; i < 3; i++) try { return await turn(w); } catch (e) { console.log("blad", e.message); } return null; };
const raw = async (m, p) => { const r = await (await fetch(`https://api.worldoftanks.eu/wot/${m}/?${new URLSearchParams({ application_id: env.WG_APP_ID, ...p })}`)).json(); console.log("==", m, JSON.stringify(r.error || r.data).slice(0, 2600)); };
const query = querier((await database("battle-assistant")).uuid), means = [];
for (let last = 0, p; ; last = p.at(-1).id) { p = await query("SELECT id, tag, known, wn8, wnx, day FROM means WHERE id > ?1 ORDER BY id LIMIT ?2", [last, PAGE]); means.push(...p); if (p.length < PAGE) break; }
console.log("means", means.length);
const out = {}, F = ["efficiency", "fb_elo_rating", "fb_elo_rating_10", "fb_elo_rating_8", "fb_elo_rating_6", "gm_elo_rating", "gm_elo_rating_10", "gm_elo_rating_8", "gm_elo_rating_6", "rating_fort", "wins_ratio_avg", "global_rating_weighted_avg", "battles_count_avg_daily", "v10l_avg"];
await Promise.all(parts(means.map((m) => m.id), 100).map(async (p) => {
  const a = await get(() => ask(env, "clanratings/clans", { clan_id: p }, F.flatMap((f) => [f + ".value", f + ".rank"])));
  for (const id in a || {}) out[id] = F.map((f) => [a[id]?.[f]?.value ?? null, a[id]?.[f]?.rank ?? null]);
}));
const named = new Set("D3D CSATA DEILI 1821 PT_C BO-VA D0-IT FAME P_BR".split(" "));
const elo = means.filter((m) => named.has(m.tag) || (out[m.id] && [2, 3, 6, 7].some((i) => out[m.id][i][1]))).sort((x, y) => named.has(y.tag) - named.has(x.tag) || (out[x.id][0][1] ?? 1e9) - (out[y.id][0][1] ?? 1e9));
console.log("z ELO", elo.length);
const map = {};
await Promise.all(parts(elo.slice(0, 1200).map((m) => m.id), 10).map(async (p) => {
  const g = await get(() => ask(env, "globalmap/claninfo", { clan_id: p }, ["statistics"]));
  const s = await get(() => ask(env, "stronghold/claninfo", { clan_id: p }, ["skirmish_statistics", "stronghold_level", "battles_for_strongholds_statistics"]));
  for (const id of p) { const q = g?.[id]?.statistics, k = s?.[id]?.skirmish_statistics; map[id] = [q?.battles, q?.wins, q?.captures, q?.provinces_count, s?.[id]?.stronghold_level, k?.total_10_in_28d, k?.win_10_in_28d, k?.total_8_in_28d, k?.win_8_in_28d, k?.total_10, k?.win_10]; }
}));
const { deflateRawSync } = await import("node:zlib");
const text = deflateRawSync(JSON.stringify({ F, means: means.map((m) => [m.id, m.tag, m.known, m.wn8, m.wnx]), out, map }), { level: 9 }).toString("base64");
for (let i = 0; i < text.length; i += 4000) console.log("DANE " + text.slice(i, i + 4000));
