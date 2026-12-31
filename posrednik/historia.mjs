// Oceny z ostatnich ok. 1000 bitew (recent). Osobny krok workflow: node historia.mjs. Gdy sie nie uda, zwykle oceny dzialaja dalej.
// Wargaming podaje tylko sumy z calego konta, wiec zapisujemy stan konta co jakis czas i liczymy ocene z roznicy dwoch stanow.
// Stan to sumy konta i liczba bitew na kazdym czolgu, a nie gotowe wartosci oczekiwane: tabela WNX zmienia sie codziennie
// i roznica policzona z dwoch roznych tabel bylaby falszywa. Osobna baza D1, bez nickow. Stany starsze niz AGE dni i niepotrzebne sa kasowane.
// Wynik: publiczne/recent.bin, uklad jak oceny.bin (lista.mjs), tylko "BAR1" na poczatku, a bitwy to te, z ktorych policzono ocene.
import fs from "node:fs";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { ASSIST, STATS, account, ask, info, loadTables, today, wn8, wnx } from "./oceny.js";
import { PAGE, database, each, pack, parts, querier, say } from "./lista.mjs";

const NAME = "battle-assistant-historia";
export const WINDOW = 1000; // tylu ostatnich bitew ma dotyczyc ocena
export const LEAST = 200; // z mniejszej liczby oceny nie podajemy
const STEP = 100; // co tyle bitew nowy stan
const CHECK = 7; // co tyle dni zagladamy do konta
const AGE = 365;
const NIGHT = 20000; // kont na noc, kazde to jeden zapis: razem z ocenami i klanami miesci sie w 100 000 zapisow dziennie
const FULL = 400e6; // baza w planie darmowym ma najwyzej 500 MB: powyzej tego nie dodajemy nowych graczy
const BUDGET = 4 * 60e3;
const where = (name, work) => work.catch((e) => { throw new Error(`${name}: ${e.name === "TimeoutError" ? "timeout" : e.message}`); });
const SUMS = ["battles", ...Object.values(STATS), ...ASSIST];

/** Stan: [dzien, sumy wedlug SUMS, czolgi jako [numer, bitwy, numer, bitwy, ...] posortowane po numerze]. */
export const state = (day, stats, tanks) => [day, SUMS.map((k) => stats[k] || 0),
    tanks.filter((t) => t.statistics.battles > 0).sort((a, b) => a.tank_id - b.tank_id).flatMap((t) => [t.tank_id, t.statistics.battles])];

export const squeeze = (states) => deflateRawSync(JSON.stringify(states), { level: 9 }).toString("base64");
export const unsqueeze = (text) => JSON.parse(inflateRawSync(Buffer.from(text, "base64")).toString());

/** Ocena z bitew miedzy dwoma stanami: [wn8, wnx, bitwy]. */
export function between(old, now, [exp, expWnx]) {
    const stats = Object.fromEntries(SUMS.map((k, i) => [k, now[1][i] - old[1][i]]));
    const before = new Map(), tanks = [];
    for (let i = 0; i < old[2].length; i += 2) before.set(old[2][i], old[2][i + 1]);
    for (let i = 0; i < now[2].length; i += 2) {
        const battles = now[2][i + 1] - (before.get(now[2][i]) || 0);
        if (battles > 0) tanks.push({ tank_id: now[2][i], statistics: { battles } });
    }
    return [account(stats, tanks, exp, wn8), account(stats, tanks, expWnx, wnx), stats.battles];
}

/** Doklada obecny stan i liczy ocene. Zwraca [stany do zapisania, wn8, wnx, bitwy], bitwy 0: jeszcze za malo. */
export function advance(states, now, tables) {
    const played = (s) => now[1][0] - s[1][0];
    // konto z mniejsza suma niz wczesniej (poprawka po stronie Wargaming) zaczyna od nowa
    if (states.some((s) => s[1].some((v, i) => v > now[1][i]))) states = [];
    states = states.filter((s) => now[0] - s[0] <= AGE);
    const enough = states.findLastIndex((s) => played(s) >= WINDOW);
    if (enough > 0) states = states.slice(enough);
    const result = states.length && played(states[0]) >= LEAST ? between(states[0], now, tables) : [null, null, 0];
    if (!states.length || played(states.at(-1)) >= STEP) states = [...states, now];
    return [states, ...result];
}

/** known: Map id -> {id, day, wn8, wnx, battles}, players: numery kont z bazy ocen. */
export async function collect(query, known, players, env, tables, room = true) {
    const day = today(), current = new Set(players);
    const gone = [...known.keys()].filter((id) => !current.has(id)); // dawno nie grali, wiec wypadli tez z ocen
    for (const part of parts(gone, 5000)) await query("DELETE FROM history WHERE id IN (SELECT value FROM json_each(?1))", [JSON.stringify(part)]);
    for (const id of gone) known.delete(id);
    const fresh = room ? players.filter((id) => !known.has(id)) : [];
    const old = [...known.values()].filter((r) => day - r.day >= CHECK).sort((a, b) => a.day - b.day).map((r) => r.id);
    let saved = 0;
    const failed = await each(parts([...fresh, ...old].slice(0, NIGHT), 50), Date.now() + BUDGET, async (ids) => {
        const [accounts, tanks, stored] = await Promise.all([
            where("konta", info(env, ids, [...Object.values(STATS), ...ASSIST])),
            where("czolgi", ask(env, "account/tanks", { account_id: ids }, ["tank_id", "statistics.battles"])),
            where("baza", query("SELECT id, states FROM history WHERE id IN (SELECT value FROM json_each(?1))", [JSON.stringify(ids)])),
        ]);
        const before = new Map(stored.map((r) => [r.id, r.states])), rows = [];
        for (const id of ids) {
            const stats = accounts[id]?.statistics?.all;
            if (!stats?.battles || !tanks[id]?.length) continue;
            const [states, ...score] = advance(before.has(id) ? unsqueeze(before.get(id)) : [], state(day, stats, tanks[id]), tables);
            rows.push([id, day, ...score, squeeze(states)]);
        }
        if (rows.length) await query("INSERT OR REPLACE INTO history (id, day, wn8, wnx, battles, states) SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5 FROM json_each(?1)", [JSON.stringify(rows)]);
        for (const [id, at, one, two, battles] of rows) known.set(id, { id, day: at, wn8: one, wnx: two, battles });
        saved += rows.length;
    }, "Historia");
    return { fresh: fresh.length, old: old.length, saved, failed, gone: gone.length };
}

async function all(query, sql) {
    const rows = [];
    for (let last = 0, page; ; last = page.at(-1).id) {
        page = await query(`${sql} WHERE id > ?1 ORDER BY id LIMIT ?2`, [last, PAGE]);
        for (const r of page) rows.push(r);
        if (page.length < PAGE) return rows;
    }
}

export async function main() {
    const ratings = await database("battle-assistant"), base = await database(NAME, true);
    const query = querier(base.uuid);
    await query("CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, day INTEGER NOT NULL, wn8 INTEGER, wnx INTEGER, battles INTEGER NOT NULL, states TEXT NOT NULL)");
    const known = new Map((await all(query, "SELECT id, day, wn8, wnx, battles FROM history")).map((r) => [r.id, r]));
    fs.mkdirSync("publiczne", { recursive: true });
    const write = () => fs.writeFileSync("publiczne/recent.bin", pack([...known.values()], today(), "BAR1"));
    write(); // takze gdy dalej cos sie nie uda
    const players = (await all(querier(ratings.uuid), "SELECT id FROM ratings")).map((r) => r.id);
    const size = base.file_size || 0;
    const r = await collect(query, known, players, { WG_APP_ID: process.env.WG_APP_ID, WAIT: 25000 }, await loadTables(), size < FULL);
    write();
    const ready = [...known.values()].filter((v) => v.battles > 0).length;
    say(`Recent: historia ${known.size} graczy, ocene ma juz ${ready}. Zapisanych ${r.saved} (nowych bylo ${r.fresh}, do sprawdzenia ${r.old}), usunietych ${r.gone}, nieudanych porcji ${r.failed}. Baza przed zapisem ${(size / 1e6).toFixed(1)} MB z 500.`);
    if (size >= FULL) say("::warning::Baza historii jest prawie pelna, nowi gracze nie sa dodawani.");
}

if (process.argv[1]?.endsWith("historia.mjs")) await main();
