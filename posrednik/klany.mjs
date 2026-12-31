// Srednie klanow, takze tych, ktorych jeszcze nikt nie spotkal w bitwie. Osobny krok workflow: node klany.mjs. Gdy sie nie uda, zostaje klany.bin z lista.mjs.
// Najpierw katalog wszystkich wiekszych klanow z ich aktywnoscia, potem od najczesciej grajacych probka aktywnych graczy i jej srednia.
// W bazie (tabela means) jest tylko wynik klanu, bez graczy: zapisow jest tyle, ile klanow, a lista ocen i historia nie rosna. Po GONE dniach wpis znika.
// Wynik: publiczne/klany.bin, uklad opisuje lista.mjs.
import fs from "node:fs";
import { ASSIST, STATS, account, info, loadTables, today, ask, wn8, wnx } from "./oceny.js";
import { PAGE, database, packClans, parts, querier, say } from "./lista.mjs";

const SMALL = 10; // mniejszych klanow nie szukamy
const LEAST = 8; // tak jak w lista.mjs i w opisie w modzie
const SAMPLE = 15;
const TRIED = 30; // tylu losowych czlonkow sprawdzamy najpierw, a gdy aktywnych jest za malo, takze pozostalych
const MOST = 20000; // klanow z katalogu: graja w nich ok. 85% bitew wszystkich klanow (31.12.2026)
const IDLE = 60;
const AGAIN = 30; // po tylu dniach srednia liczymy od nowa
const GONE = 60;
const PACE = 125; // ms miedzy zapytaniami, czyli 8 na sekunde: ten sam klucz sluzy w tym czasie graczom
const MINUTES = 9; // node klany.mjs 25: jednorazowo dluzej
const PAGES = 700;
const GROUP = 25; // klanow w porcji

/** Wspolny odstep wszystkich zapytan do Wargaming. */
export function pacer(pace) {
    let next = 0;
    return async (work) => {
        const now = Date.now();
        next = Math.max(now, next + pace);
        if (next > now) await new Promise((done) => setTimeout(done, next - now));
        return work();
    };
}

/** Do trzech prob, a potem null. */
const patient = (turn, errors) => async (work) => {
    for (let i = 0; i < 3; i++) {
        try {
            return await turn(work);
        } catch (e) {
            const name = e.name === "TimeoutError" ? "timeout" : e.message;
            errors.set(name, (errors.get(name) || 0) + 1);
            await new Promise((done) => setTimeout(done, 500 * (i + 1)));
        }
    }
    return null;
};

async function pool(all, size, end, work) {
    let next = 0;
    const run = async () => {
        while (next < all.length && Date.now() < end) await work(all[next++]);
    };
    await Promise.all(Array.from({ length: size }, run));
    return Math.min(next, all.length);
}

/** [{id, tag, weight}], od klanow, ktorych gracze graja najwiecej bitew dziennie. */
export async function directory(env, get, end) {
    const found = new Map(), result = [];
    let last = PAGES;
    await pool(Array.from({ length: PAGES }, (_, i) => i + 1), 8, end, async (page) => {
        if (page > last) return;
        const rows = Object.values((await get(() => ask(env, "clans/list", { page_no: [page], limit: [100] }, ["clan_id", "tag", "members_count"]))) || {});
        if (rows.length && rows.every((r) => r.members_count < SMALL)) last = Math.min(last, page); // katalog idzie od najwiekszych
        for (const r of rows) if (r.members_count >= SMALL && /^[\w-]{2,5}$/.test(r.tag)) found.set(r.clan_id, r);
    });
    await pool(parts([...found.values()], 100), 8, end, async (part) => {
        const ratings = await get(() => ask(env, "clanratings/clans", { clan_id: part.map((r) => r.clan_id) }, ["battles_count_avg_daily.value"]));
        for (const r of part) result.push({ id: r.clan_id, tag: r.tag, weight: r.members_count * (ratings?.[r.clan_id]?.battles_count_avg_daily?.value || 0) });
    });
    return result.sort((a, b) => b.weight - a.weight);
}

const shuffled = (all) => all.map((v) => [Math.random(), v]).sort((a, b) => a[0] - b[0]).map((v) => v[1]);
const mean = (all) => (all.length < LEAST ? null : Math.round(all.reduce((a, b) => a + b, 0) / all.length));

/** [[id, tag, ilu graczy, wn8, wnx, dzien]], bez klanow, ktorych nie udalo sie sprawdzic. */
export async function measure(env, get, clans, [exp, expWnx]) {
    const day = today(), names = [...Object.values(STATS), ...ASSIST];
    const members = await get(() => ask(env, "clans/info", { clan_id: clans.map((c) => c.id) }, ["tag", "is_clan_disbanded", "members.account_id"]));
    if (!members) return [];
    const chosen = new Map(clans.map((c) => [c.id, shuffled(Object.values(members[c.id]?.members || {}).map((m) => m.account_id))]));
    const collect = async (ids, work) => {
        const answers = await Promise.all(parts(ids, 100).map((part) => get(() => work(part))));
        return answers.includes(null) ? null : Object.assign({}, ...answers);
    };
    const look = (all) => collect(all.flat(), (part) => info(env, part, names));
    const accounts = await look([...chosen.values()].map((all) => all.slice(0, TRIED)));
    if (!accounts) return [];
    const isActive = (id) => accounts[id]?.statistics?.all?.battles >= 100 && day - accounts[id].last_battle_time / 86400 <= IDLE;
    const more = await look([...chosen.values()].filter((all) => all.length > TRIED && all.filter(isActive).length < LEAST).map((all) => all.slice(TRIED)));
    if (!more) return [];
    Object.assign(accounts, more);
    for (const [id, all] of chosen) {
        const active = all.filter(isActive);
        chosen.set(id, active.length < LEAST ? [] : active.slice(0, SAMPLE));
    }
    const tanks = await collect([...chosen.values()].flat(), (part) => ask(env, "account/tanks", { account_id: part }, ["tank_id", "statistics.battles"]));
    if (!tanks) return [];
    return clans.map((c) => {
        const ids = chosen.get(c.id), scores = (table, formula) => mean(ids.map((id) => account(accounts[id].statistics.all, tanks[id] || [], table, formula)).filter((v) => v !== null));
        return [c.id, members[c.id]?.tag || c.tag, ids.length, scores(exp, wn8), scores(expWnx, wnx), day];
    });
}

/** met: numery klanow spotkanych w bitwach, one maja pierwszenstwo. */
export async function fill(query, env, tables, met, { pace = PACE, budget = MINUTES * 60e3 } = {}) {
    const day = today(), end = Date.now() + budget, errors = new Map(), get = patient(pacer(pace), errors);
    await query("CREATE TABLE IF NOT EXISTS means (id INTEGER PRIMARY KEY, tag TEXT NOT NULL, known INTEGER NOT NULL, wn8 INTEGER, wnx INTEGER, day INTEGER NOT NULL)");
    await query("DELETE FROM means WHERE day < ?1", [day - GONE]);
    const known = new Map();
    for (let last = 0, page; ; last = page.at(-1).id) {
        page = await query("SELECT id, tag, known, wn8, wnx, day FROM means WHERE id > ?1 ORDER BY id LIMIT ?2", [last, PAGE]);
        for (const r of page) known.set(r.id, r);
        if (page.length < PAGE) break;
    }
    const all = await directory(env, get, end), listed = new Set(all.map((c) => c.id));
    const isDue = (c) => !known.has(c.id) || day - known.get(c.id).day >= AGAIN;
    const first = new Set(met), rest = met.filter((id) => !listed.has(id)).map((id) => ({ id, tag: "", weight: 0 }));
    const due = [...all.filter((c) => first.has(c.id)), ...rest, ...all.slice(0, MOST).filter((c) => !first.has(c.id) && c.weight > 0)].filter(isDue);
    let checked = 0;
    await pool(parts(due, GROUP), 4, end, async (part) => {
        const rows = (await measure(env, get, part, tables)).filter((r) => r[1]);
        if (!rows.length) return;
        await query("INSERT OR REPLACE INTO means (id, tag, known, wn8, wnx, day) SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5 FROM json_each(?1)", [JSON.stringify(rows)]);
        for (const [id, tag, count, one, two, at] of rows) known.set(id, { id, tag, known: count, wn8: one, wnx: two, day: at });
        checked += rows.length;
    });
    return { rows: [...known.values()].filter((r) => r.wn8 !== null || r.wnx !== null), directory: all, due: due.length, checked, errors };
}

/** Klany z pliku, ktory zrobila lista.mjs. */
export function unpackClans(raw) {
    const none = (v) => (v === 65535 ? null : v);
    return Array.from({ length: raw.readUInt32LE(8) }, (_, i) => 12 + 10 * i).map((at) => ({ tag: raw.toString("latin1", at, at + 5).replace(/\0+$/, ""), known: raw[at + 5], wn8: none(raw.readUInt16LE(at + 6)), wnx: none(raw.readUInt16LE(at + 8)) }));
}

export async function main() {
    const query = querier((await database("battle-assistant")).uuid), path = "publiczne/klany.bin";
    const met = (await query("SELECT id FROM clans")).map((r) => r.id);
    const r = await fill(query, { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, await loadTables(), met, { budget: (+process.argv[2] || MINUTES) * 60e3 });
    const old = fs.existsSync(path) ? unpackClans(fs.readFileSync(path)) : [];
    const file = packClans([...old, ...r.rows], today()); // przy tym samym tagu wygrywa ostatni
    fs.mkdirSync("publiczne", { recursive: true });
    fs.writeFileSync(path, file);
    say(`Klany: na liscie ${(file.length - 12) / 10}, wczesniej ${old.length}. Katalog ${r.directory.length}, sprawdzonych teraz ${r.checked} z ${r.due}. Bledy: ${[...r.errors].map(([k, v]) => `${k} ${v}`).join(", ") || "brak"}.`);
}

if (process.argv[1]?.endsWith("klany.mjs")) await main();
