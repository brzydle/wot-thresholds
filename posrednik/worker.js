// Posrednik ocen dla moda Battle Assistant (Cloudflare Workers, plan darmowy).
// GET /ratings?ids=1,2 -> {"1": [wn8 albo null, bitwy, nick]}, a z &wnx=1 -> {"1": [wn8, bitwy, nick, wnx albo null]}. Klucz Wargaming jest tylko w sekrecie WG_APP_ID.
// To nie jest ogolny posrednik do API: oddaje wylacznie gotowa ocene kont z EU i nic nie zapisuje na stale.
const API = "https://api.worldoftanks.eu/wot/";
const TABLE = "https://static.modxvm.com/wn8-data-exp/json/wg/wn8exp.json";
const TABLE_WNX = "https://api.tomato.gg/api/wnx/wnx-expected-values.json";
const PART = 10; // jak PART w players.py
const DAY = 24 * 3600e3;
const KEEP = 20000;
const STATS = { dmg: "damage_dealt", frags: "frags", spotted: "spotted", defence: "dropped_capture_points", wins: "wins" };

const kept = new Map(); // id -> [ocena, czas]: w pamieci, znika razem z procesem
const tables = {}; // adres -> [tabela, czas]
// Asysta: wykrycie, gasienice i ogluszenie, sumy z calego konta (bez bitew sprzed 8.8), tak samo jak w modzie Sesja.
const ASSIST = ["radio_assisted_damage", "track_assisted_damage", "stun_assisted_damage"];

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

// Wzor z tomato.gg/wnx (Implementation), ten sam co w modzie Sesja.
export function wnx(got, exp) {
    const r = (got.dmg + 0.67 * got.assist) / (exp.dmg + 0.67 * exp.assist);
    const dmg = Math.max(0, Math.min(r - 0.22, (r - 0.22) / 0.78));
    const frag = Math.min(dmg + 0.4, over(got.frags / exp.frags, 0.12));
    const spot = exp.spotted ? Math.min(dmg + 0.2, over(got.spotted / exp.spotted, 0.38)) : 0;
    const raw = 750 * dmg + 200 * frag + 50 * spot;
    return raw * (raw / 1000) ** 0.45 * 1.65;
}

/** Srednie oczekiwane konta albo null, gdy tabela nie zna wiekszosci bitew. */
function average(tanks, expected) {
    const exp = {};
    let covered = 0, total = 0;
    for (const t of tanks) {
        const battles = t.statistics.battles, row = expected.get(t.tank_id);
        total += battles;
        if (!row) continue;
        covered += battles;
        for (const k in row) exp[k] = (exp[k] || 0) + battles * row[k];
    }
    if (!covered || covered * 2 < total) return null;
    for (const k in exp) exp[k] /= covered;
    return exp;
}

export function account(stats, tanks, expected, formula) {
    const exp = expected && average(tanks, expected);
    if (!exp) return null;
    const got = {};
    for (const k in STATS) got[k] = (stats[STATS[k]] || 0) / stats.battles;
    got.assist = ASSIST.reduce((sum, k) => sum + (stats[k] || 0), 0) / stats.battles;
    return Math.round(formula(got, exp) * 10) / 10;
}

const rowWn8 = (r) => [+r.IDNum, { dmg: +r.expDamage, frags: +r.expFrag, spotted: +r.expSpot, defence: +r.expDef, wins: +r.expWinRate / 100 }];
const rowWnx = (r) => [+r.tank_id, { dmg: +r.expected_damage, frags: +r.expected_frags, spotted: +r.expected_spots, assist: +r.expected_assistance }];

async function expected(address, row) {
    const old = tables[address];
    if (old && Date.now() - old[1] < DAY) return old[0];
    try {
        const rows = (await (await fetch(address, { cf: { cacheTtl: 43200, cacheEverything: true }, signal: AbortSignal.timeout(6000) })).json()).data;
        const found = new Map(rows.map(row).filter(([id, v]) => id && v.dmg > 0 && v.frags > 0 && Object.values(v).every(Number.isFinite)));
        if (found.size < 300) throw new Error("za mala tabela");
        tables[address] = [found, Date.now()];
        return found;
    } catch (e) {
        if (!old) throw e; // jest starsza: lepsza taka niz zadna
        return old[0];
    }
}

async function ask(env, method, ids, fields) {
    const query = new URLSearchParams({ application_id: env.WG_APP_ID, account_id: ids.join(","), fields: fields.join(",") });
    const answer = await (await fetch(`${API}${method}/?${query}`, { signal: AbortSignal.timeout(6000) })).json();
    if (answer.status !== "ok") throw new Error(answer.error && answer.error.message);
    return answer.data || {};
}

const info = (env, ids, names) => ask(env, "account/info", ids, ["nickname", "statistics.all.battles", ...names.map((v) => "statistics.all." + v)]);

async function rate(env, ids) {
    const all = await Promise.all([
        expected(TABLE, rowWn8),
        expected(TABLE_WNX, rowWnx).catch(() => null), // bez niej WN8 dziala dalej
        info(env, ids, [...Object.values(STATS), ...ASSIST]).catch(() => info(env, ids, Object.values(STATS))), // WN8 nie zalezy od pol asysty
        ask(env, "account/tanks", ids, ["tank_id", "statistics.battles"]),
    ]);
    const [exp, expWnx, accounts, tanks] = all;
    const result = {};
    for (const id of ids) {
        const one = accounts[id], stats = one && one.statistics && one.statistics.all;
        const rated = (table, formula) => (stats && stats.battles ? account(stats, tanks[id] || [], table, formula) : null);
        result[id] = one ? [rated(exp, wn8), stats?.battles || 0, one.nickname || "", stats && ASSIST[0] in stats ? rated(expWnx, wnx) : null] : [null, 0, "", null];
    }
    return [result, Boolean(expWnx)];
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
                const [fresh, whole] = await rate(env, missing);
                for (const id in fresh) kept.delete(id), (result[id] = fresh[id]), whole && kept.set(id, [fresh[id], now]);
                for (const id of kept.keys()) if (kept.size > KEEP) kept.delete(id); else break; // najstarsze pierwsze
            } catch (e) {
                console.log("Wargaming:", e.name === "TimeoutError" ? "timeout" : e.message); // bez adresu: jest w nim klucz
                return reply({ error: "service unavailable" }, 503);
            }
        }
        if (url.searchParams.get("wnx") !== "1") for (const id in result) result[id] = result[id].slice(0, 3); // mod do 0.2.2 zna tylko trzy pola
        return reply(result);
    },
};
