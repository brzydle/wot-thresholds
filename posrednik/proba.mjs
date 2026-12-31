import { ask, today, info } from "./oceny.js";
import { database, querier } from "./lista.mjs";
const env = { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, query = querier((await database("battle-assistant")).uuid);
for (const tag of ["-TNP-", "PZKAM", "OTVMA", "UEC", "CSATA"]) {
  const c = Object.values(await ask(env, "clans/list", { search: [tag], limit: [100] }, ["clan_id", "tag", "members_count"])).find((r) => r.tag === tag);
  if (!c) { console.log("KLAN", tag, "brak w wyszukiwarce"); continue; }
  const m = (await ask(env, "clans/info", { clan_id: [c.clan_id] }, ["members.account_id"]))[c.clan_id];
  const ids = Object.values(m.members).map((x) => x.account_id), a = await info(env, ids, []), all = Object.values(a).filter(Boolean);
  const r = (await ask(env, "clanratings/clans", { clan_id: [c.clan_id] }, ["battles_count_avg_daily.value"]))[c.clan_id];
  console.log("KLAN", JSON.stringify(c), "aktywni 60 dni i 100 bitew:", all.filter((x) => x.statistics.all.battles >= 100 && today() - x.last_battle_time / 86400 <= 60).length, JSON.stringify(r), "means", JSON.stringify(await query("SELECT tag, known, wnx FROM means WHERE id = ?1", [c.clan_id])), "met", JSON.stringify(await query("SELECT day FROM clans WHERE id = ?1", [c.clan_id])));
}
for (const k of [0, 5, 6, 7]) console.log("KLAN means known", k, JSON.stringify(await query("SELECT count(*) n FROM means WHERE known = ?1", [k])));
