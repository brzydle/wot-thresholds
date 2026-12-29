// Posrednik ocen dla moda Battle Assistant (Cloudflare Workers, plan darmowy).
// GET /ratings?ids=1,2 -> {"1": [wn8 albo null, bitwy, nick]}. Klucz Wargaming jest tylko w sekrecie WG_APP_ID.
// To nie jest ogolny posrednik do API: oddaje wylacznie gotowa ocene kont z EU i nic nie zapisuje na stale.
const API = "https://api.worldoftanks.eu/wot/";
const TABLE = "https://static.modxvm.com/wn8-data-exp/json/wg/wn8exp.json";
const PART = 10; // jak PART w players.py
const DAY = 24 * 3600e3;
const KEEP = 20000;
const STATS = { dmg: "damage_dealt", frags: "frags", spotted: "spotted", defence: "dropped_capture_points", wins: "wins" };

const kept = new Map(); // id -> [ocena, czas]: w pamieci, znika razem z procesem
let table = null, tableAt = 0;

const over = (value, floor) => Math.max(0, (value - floor) / (1 - floor));

export function wn8(got, exp) {
    const r = {};
    for (const k in STATS) r[k] = exp[k] ? got[k] / exp[k] : 0;
    const dmg = over(r.dmg, 0.22);
    const frag = Math.min(dmg + 0.2, over(r.frags, 0.12));
    const spot = Math.min(dmg + 0.1, over(r.spotted, 0.38));
    const defence = Math.min(dmg + 0.1, over(r.defence, 0.1));
    const win = over(r.wins, 0.71);
    return 980 * dmg + 210 * dmg * frag + 155 * frag * spot + 75 * defence * frag + 145 * Math.min(1.8, win);
}

export function account(stats, tanks, expected) {
    const exp = { dmg: 0, frags: 0, spotted: 0, defence: 0, wins: 0 };
    let covered = 0, total = 0;
    for (const t of tanks) {
        const battles = t.statistics.battles, row = expected.get(t.tank_id);
        total += battles;
        if (!row) continue;
        covered += battles;
        for (const k in exp) exp[k] += battles * row[k];
    }
    if (!covered || covered * 2 < total) return null; // tabela nie zna wiekszosci bitew
    const got = {};
    for (const k in exp) exp[k] /= covered, got[k] = (stats[STATS[k]] || 0) / stats.battles;
    return Math.round(wn8(got, exp) * 10) / 10;
}

async function expected() {
    if (table && Date.now() - tableAt < DAY) return table;
    try {
        const rows = (await (await fetch(TABLE, { cf: { cacheTtl: 43200, cacheEverything: true }, signal: AbortSignal.timeout(6000) })).json()).data;
        const found = new Map(rows.map((r) => [+r.IDNum, { dmg: +r.expDamage, frags: +r.expFrag, spotted: +r.expSpot, defence: +r.expDef, wins: +r.expWinRate / 100 }]));
        if (found.size < 300) throw new Error("za mala tabela");
        table = found;
        tableAt = Date.now();
    } catch (e) {
        if (!table) throw e; // jest starsza: lepsza taka niz zadna
    }
    return table;
}

async function ask(env, method, ids, fields) {
    const query = new URLSearchParams({ application_id: env.WG_APP_ID, account_id: ids.join(","), fields: fields.join(",") });
    const answer = await (await fetch(`${API}${method}/?${query}`, { signal: AbortSignal.timeout(6000) })).json();
    if (answer.status !== "ok") throw new Error(answer.error && answer.error.message);
    return answer.data || {};
}

async function rate(env, ids) {
    const all = await Promise.all([
        expected(),
        ask(env, "account/info", ids, ["nickname", "statistics.all.battles", ...Object.values(STATS).map((v) => "statistics.all." + v)]),
        ask(env, "account/tanks", ids, ["tank_id", "statistics.battles"]),
    ]);
    const [exp, info, tanks] = all;
    const result = {};
    for (const id of ids) {
        const one = info[id], stats = one && one.statistics && one.statistics.all;
        result[id] = one ? [stats && stats.battles ? account(stats, tanks[id] || [], exp) : null, (stats && stats.battles) || 0, one.nickname || ""] : [null, 0, ""];
    }
    return result;
}

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (request.method !== "GET" || url.pathname !== "/ratings") return reply({ error: "not found" }, 404);
        if (env.LIMIT && !(await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "" })).success) return reply({ error: "too many requests" }, 429);
        const text = url.searchParams.get("ids") || "";
        if (!text) return reply({}); // przycisk "Sprawdz" w modzie
        if (!/^\d{9}(,\d{9})*$/.test(text)) return reply({ error: "bad ids" }, 400);
        const ids = [...new Set(text.split(","))];
        if (ids.length > PART || ids.some((i) => i < "500000000")) return reply({ error: "bad ids" }, 400); // konta EU
        const now = Date.now(), result = {}, missing = [];
        for (const id of ids) {
            const old = kept.get(id);
            if (old && now - old[1] < DAY) result[id] = old[0];
            else missing.push(id);
        }
        if (missing.length) {
            try {
                const fresh = await rate(env, missing);
                for (const id in fresh) kept.delete(id), kept.set(id, [(result[id] = fresh[id]), now]);
                for (const id of kept.keys()) if (kept.size > KEEP) kept.delete(id); else break; // najstarsze pierwsze
            } catch (e) {
                console.log("Wargaming:", e.name === "TimeoutError" ? "timeout" : e.message); // bez adresu: jest w nim klucz
                return reply({ error: "service unavailable" }, 503);
            }
        }
        return reply(result);
    },
};
