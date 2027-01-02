// Zakulisowa czesc posrednika, uruchamiana przez workflow "Posrednik ocen" (Node 22, bez bibliotek):
//   node lista.mjs baza   sprawdza prawo do D1, zaklada baze i dopisuje ja do wrangler.toml
//   node lista.mjs lista  odswieza starzejace sie oceny wprost w Wargaming, liczy srednie klanow i robi publiczne/oceny.bin oraz publiczne/klany.bin
// Plik (little endian): "BAO1", uint32 dzien listy, uint32 liczba graczy, potem posortowane po koncie wpisy po 12 bajtow:
//   uint32 konto, uint16 WN8, uint16 WNX (65535: brak oceny), uint16 bitwy, uint16 dzien oceny. Dni od 1970-01-01.
// Srednie klanow: "BAK1", uint32 dzien, uint32 liczba klanow, potem posortowane po tagu wpisy po 10 bajtow:
//   5 bajtow tag (dopelniony zerami), uint8 ilu graczy znamy, uint16 sredni WN8, uint16 sredni WNX (65535: brak). To szacunek z probki, a nie z calego klanu.
//   Ten krok zna tylko klany, z ktorych mamy dosc ocenionych graczy. Reszte doklada osobny krok: node klany.mjs.
import fs from "node:fs";
import { ask, rate, today, SAVE } from "./oceny.js";

const NAME = "battle-assistant";
const REFRESH = 10; // oceny starsze niz tyle dni odswieza noc, zanim po 14 dniach mod zapytalby o nie posrednika
const IDLE = 60; // kto tyle dni nie gral, wypada z bazy
const NIGHT = 40000; // kont na noc: plan darmowy D1 pozwala na 100 000 zapisow dziennie
const BUDGET = 10 * 60e3;
const MOST = 400000; // graczy w pliku, czyli najwyzej 4,8 MB (mod przyjmuje do 8 MB)
export const PAGE = 20000;
const SAMPLE = 15; // tylu ocenionych graczy klanu wystarcza do sredniej
const LEAST = 8; // z mniejszej liczby sredniej nie podajemy
const AGAIN = 30; // po tylu dniach wolno dobrac do klanu kolejnych graczy
const EXTRA = 10000; // graczy z klanow na noc, ponad NIGHT: razem miesci sie w 100 000 zapisow
const CLAN_BUDGET = 6 * 60e3;
const PACE = 600; // ms na porcje w kazdym z trzech watkow, czyli najwyzej 10 zapytan na sekunde: ten sam klucz sluzy w tym czasie graczom

export const say = (text) => {
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text.replace("::error::", "") + "\n\n");
};

async function api(path, body) {
    const answer = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/d1/database${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(60e3),
    });
    const data = await answer.json().catch(() => ({}));
    if (answer.ok && data.success) return data.result;
    const error = new Error(`Cloudflare D1: HTTP ${answer.status} ${(data.errors || []).map((e) => `${e.code} ${e.message}`).join("; ")}`);
    error.denied = answer.status === 401 || answer.status === 403;
    throw error;
}

const find = async () => (await api(`?name=${NAME}`)).find((d) => d.name === NAME)?.uuid;

/** Baza o tej nazwie, z create zakladana, gdy jej nie ma. Pole file_size to zajete miejsce. */
export async function database(name, create) {
    const one = (await api(`?name=${name}`)).find((d) => d.name === name) || (create && (await api("", { name, primary_location_hint: "weur" })));
    return api(`/${one.uuid}`);
}

export const querier = (id) => async (sql, params = []) => (await api(`/${id}/query`, { sql, params }))[0].results;

export async function base() {
    let id;
    try {
        id = (await find()) || (await api("", { name: NAME, primary_location_hint: "weur" })).uuid;
    } catch (e) {
        if (!e.denied) throw e;
        say("::error::Token Cloudflare nie ma prawa do bazy D1. Wejdz na https://dash.cloudflare.com/profile/api-tokens, przy tokenie wybierz Edit, dodaj wiersz Account / D1 / Edit, zapisz (Continue to summary, Update token) i uruchom ten workflow jeszcze raz. Sekretu na GitHubie nie zmieniaj. Dotychczasowy posrednik dziala dalej bez zmian.");
        process.exitCode = 1;
        return;
    }
    await api(`/${id}/query`, { sql: "CREATE TABLE IF NOT EXISTS ratings (id INTEGER PRIMARY KEY, wn8 INTEGER, wnx INTEGER, battles INTEGER NOT NULL, day INTEGER NOT NULL)" });
    await api(`/${id}/query`, { sql: "CREATE TABLE IF NOT EXISTS clans (id INTEGER PRIMARY KEY, day INTEGER NOT NULL)" }); // klany spotkane w bitwach i dzien, w ktorym dobierano ich graczy (0: jeszcze nie)
    await api(`/${id}/query`, { sql: "CREATE TABLE IF NOT EXISTS squads (key TEXT NOT NULL, place INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (key, place)) WITHOUT ROWID" }); // kto w plutonie ma moda, na 5 minut (worker.js)
    await api(`/${id}/query`, { sql: "DELETE FROM squads WHERE time < unixepoch() - 300" });
    const text = fs.readFileSync("wrangler.toml", "utf8");
    if (!text.includes("[[d1_databases]]")) fs.appendFileSync("wrangler.toml", `\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${NAME}"\ndatabase_id = "${id}"\n`);
    say("Baza D1 gotowa.");
}

const score = (v) => (v === null || v === undefined ? 65535 : Math.max(0, Math.min(65534, Math.round(v))));

export function pack(rows, day, magic = "BAO1") {
    rows = rows.filter((r) => r.battles > 0);
    if (rows.length > MOST) rows = rows.sort((a, b) => b.day - a.day).slice(0, MOST);
    rows.sort((a, b) => a.id - b.id);
    const out = Buffer.alloc(12 + 12 * rows.length);
    out.write(magic, 0, "latin1");
    out.writeUInt32LE(day, 4);
    out.writeUInt32LE(rows.length, 8);
    rows.forEach((r, i) => {
        const at = 12 + 12 * i;
        out.writeUInt32LE(r.id, at);
        out.writeUInt16LE(score(r.wn8), at + 4);
        out.writeUInt16LE(score(r.wnx), at + 6);
        out.writeUInt16LE(Math.min(65535, r.battles), at + 8);
        out.writeUInt16LE(r.day, at + 10);
    });
    return out;
}

/** Ocenia konta i zapisuje je w bazie i w rows. Kto dawno nie gral, wypada. */
async function store(query, rows, env, ids) {
    const day = today(), fresh = await rate(env, ids.map(String)), saved = [], lost = [];
    if (ids.length >= 10 && ids.every((id) => !fresh[id])) throw new Error("Wargaming nie zna zadnego konta z porcji"); // raczej awaria niz skasowane konta
    for (const id of ids) {
        const r = fresh[id];
        if (r === undefined) continue;
        if (!r || day - r[5] / 86400 > IDLE) lost.push(id);
        else saved.push([id, ...r.slice(0, 4)]);
    }
    if (saved.length) await query(SAVE, [JSON.stringify(saved)]);
    const known = lost.filter((id) => rows.has(id));
    if (known.length) await query("DELETE FROM ratings WHERE id IN (SELECT value FROM json_each(?1))", [JSON.stringify(known)]);
    for (const [id, wn8, wnx, battles, at] of saved) rows.set(id, { id, wn8, wnx, battles, day: at });
    for (const id of known) rows.delete(id);
    return [saved.length, lost.length];
}

/** Zmienia rows (Map id -> wpis) i baze. Nieudana porcja zostaje na nastepna noc. */
export async function refresh(query, rows, env, chunk = 50) {
    const end = Date.now() + BUDGET, day = today();
    const old = [...rows.values()].filter((r) => day - r.day >= REFRESH).sort((a, b) => a.day - b.day).slice(0, NIGHT);
    let next = 0, failed = 0, done = 0, gone = 0;
    const work = async () => {
        while (next < old.length && Date.now() < end && failed < 20) {
            const ids = old.slice(next, (next += chunk)).map((r) => r.id);
            try {
                const [saved, lost] = await store(query, rows, env, ids);
                done += saved;
                gone += lost;
            } catch (e) {
                failed++;
                console.log("Porcja pominieta:", e.name === "TimeoutError" ? "timeout" : e.message);
            }
        }
    };
    await Promise.all([work(), work(), work()]);
    return { old: old.length, done, gone, failed };
}

export const parts = (all, size) => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

/** Porcje po kolei w trzech watkach, do konca czasu. Zwraca liczbe porcji, ktore sie nie udaly albo nie zdazyly. */
export async function each(all, end, work, name = "Klany") {
    let next = 0, failed = 0;
    const run = async () => {
        while (next < all.length) {
            const part = all[next++];
            if (Date.now() >= end || failed >= 20) {
                failed++;
                continue;
            }
            const pause = new Promise((done) => setTimeout(done, PACE));
            await work(part).catch((e) => (failed++, console.log(`${name}, porcja pominieta:`, e.name === "TimeoutError" ? "timeout" : e.message)));
            await pause;
        }
    };
    await Promise.all([run(), run(), run()]);
    return failed;
}

/**
 * Srednie klanow, ktorych gracze byli w bitwach. Najpierw licza sie gracze juz ocenieni, a gdy jest ich mniej niz SAMPLE, dobieramy losowych.
 * Klan nowego gracza sprawdzamy w noc po jego ocenie, a potem przy kazdym odswiezeniu, wiec zmiana klanu tez sie znajdzie.
 */
export async function clans(query, rows, env, extra = EXTRA) {
    const day = today(), end = Date.now() + CLAN_BUDGET;
    const tried = new Map((await query("SELECT id, day FROM clans", [])).map((r) => [r.id, r.day]));
    const before = new Set(tried.keys());
    const recent = [...rows.values()].filter((r) => day - r.day <= 1).map((r) => r.id);
    let failed = await each(parts(recent, 50), end, async (ids) => {
        for (const one of Object.values(await ask(env, "clans/accountinfo", { account_id: ids }, ["clan.clan_id"]))) {
            const id = one && one.clan && one.clan.clan_id;
            if (id && !tried.has(id)) tried.set(id, 0);
        }
    });
    const found = [], closed = [];
    failed += await each(parts([...tried.keys()], 50), end, async (ids) => {
        const answer = await ask(env, "clans/info", { clan_id: ids }, ["tag", "is_clan_disbanded", "members.account_id"]);
        for (const id of ids) {
            const one = answer[id];
            if (one && !one.is_clan_disbanded && /^[\w-]{2,5}$/.test(one.tag)) found.push({ id, tag: one.tag, members: Object.values(one.members || {}).map((m) => m.account_id) });
            else if (id in answer) closed.push(id);
        }
    });
    const rated = (clan) => clan.members.map((id) => rows.get(id)).filter((r) => r && r.battles >= 100);
    const more = new Set(), asked = [];
    for (const clan of found) {
        const need = SAMPLE - rated(clan).length;
        if (need <= 0 || day - tried.get(clan.id) < AGAIN || more.size >= extra) continue;
        const others = clan.members.filter((id) => !rows.has(id));
        for (let i = 0; i < others.length && i < need * 2; i++) { // co drugi zwykle juz nie gra
            const other = i + Math.floor(Math.random() * (others.length - i));
            [others[i], others[other]] = [others[other], others[i]];
            more.add(others[i]);
        }
        asked.push(clan.id);
    }
    const missed = await each(parts([...more], 50), end, (ids) => store(query, rows, env, ids));
    // gdy cos sie nie udalo, dobieranie powtorzy sie nastepnej nocy
    const marks = [...tried.keys()].filter((id) => !closed.includes(id) && (!before.has(id) || asked.includes(id))).map((id) => [id, asked.includes(id) && !missed ? day : tried.get(id)]);
    for (const part of parts(marks, 5000)) await query("INSERT OR REPLACE INTO clans (id, day) SELECT value->>0, value->>1 FROM json_each(?1)", [JSON.stringify(part)]);
    if (closed.length) await query("DELETE FROM clans WHERE id IN (SELECT value FROM json_each(?1))", [JSON.stringify(closed)]);
    const mean = (all) => (all.length < LEAST ? null : all.reduce((a, b) => a + b, 0) / all.length);
    const result = found.map((clan) => {
        const all = rated(clan), scores = (name) => mean(all.map((r) => r[name]).filter((v) => v !== null));
        return { tag: clan.tag, known: all.length, wn8: scores("wn8"), wnx: scores("wnx") };
    }).filter((c) => c.wn8 !== null || c.wnx !== null);
    return { result, seen: found.length, added: more.size, failed: failed + missed };
}

export function packClans(all, day) {
    const list = [...new Map(all.map((c) => [c.tag, c])).values()].sort((a, b) => (a.tag < b.tag ? -1 : 1));
    const out = Buffer.alloc(12 + 10 * list.length);
    out.write("BAK1", 0, "latin1");
    out.writeUInt32LE(day, 4);
    out.writeUInt32LE(list.length, 8);
    list.forEach((c, i) => {
        const at = 12 + 10 * i;
        out.write(c.tag, at, "latin1");
        out.writeUInt8(Math.min(255, c.known), at + 5);
        out.writeUInt16LE(score(c.wn8), at + 6);
        out.writeUInt16LE(score(c.wnx), at + 8);
    });
    return out;
}

export async function list() {
    const id = await find();
    const query = querier(id);
    const rows = new Map();
    for (let last = 0, page; ; last = page.at(-1).id) {
        page = await query("SELECT id, wn8, wnx, battles, day FROM ratings WHERE id > ?1 ORDER BY id LIMIT ?2", [last, PAGE]);
        for (const r of page) rows.set(r.id, r);
        if (page.length < PAGE) break;
    }
    const env = { WG_APP_ID: process.env.WG_APP_ID };
    const r = await refresh(query, rows, env);
    fs.mkdirSync("publiczne", { recursive: true });
    try { // bez srednich klanow oceny graczy maja dzialac dalej, a mody zachowuja ostatni plik
        const c = await clans(query, rows, env, 0); // brakujacych graczy nie dobieramy: srednie pozostalych klanow liczy klany.mjs bez dopisywania ich do bazy
        fs.writeFileSync("publiczne/klany.bin", packClans(c.result, today()));
        say(`Klany: srednia ma ${c.result.length} z ${c.seen}, dobranych graczy ${c.added}, nieudanych porcji ${c.failed}.`);
    } catch (e) {
        say(`::warning::Srednie klanow nie powstaly: ${e.message}`);
    }
    const file = pack([...rows.values()], today());
    fs.writeFileSync("publiczne/oceny.bin", file);
    say(`Lista ocen: ${(file.length - 12) / 12} graczy, ${(file.length / 1e6).toFixed(1)} MB. Odswiezonych ${r.done} z ${r.old}, usunietych ${r.gone}, nieudanych porcji ${r.failed}.`);
}

const command = { baza: base, lista: list }[process.argv[2]];
if (command && process.argv[1]?.endsWith("lista.mjs")) await command();
