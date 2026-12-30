// Zakulisowa czesc posrednika, uruchamiana przez workflow "Posrednik ocen" (Node 22, bez bibliotek):
//   node lista.mjs baza   sprawdza prawo do D1, zaklada baze i dopisuje ja do wrangler.toml
//   node lista.mjs lista  odswieza starzejace sie oceny wprost w Wargaming i robi publiczne/oceny.bin
// Plik (little endian): "BAO1", uint32 dzien listy, uint32 liczba graczy, potem posortowane po koncie wpisy po 12 bajtow:
//   uint32 konto, uint16 WN8, uint16 WNX (65535: brak oceny), uint16 bitwy, uint16 dzien oceny. Dni od 1970-01-01.
import fs from "node:fs";
import { rate, today, SAVE } from "./oceny.js";

const NAME = "battle-assistant";
const REFRESH = 10; // oceny starsze niz tyle dni odswieza noc, zanim po 14 dniach mod zapytalby o nie posrednika
const IDLE = 60; // kto tyle dni nie gral, wypada z bazy
const NIGHT = 40000; // kont na noc: plan darmowy D1 pozwala na 100 000 zapisow dziennie
const BUDGET = 10 * 60e3;
const MOST = 400000; // graczy w pliku, czyli najwyzej 4,8 MB (mod przyjmuje do 8 MB)
const PAGE = 20000;

const say = (text) => {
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
    const text = fs.readFileSync("wrangler.toml", "utf8");
    if (!text.includes("[[d1_databases]]")) fs.appendFileSync("wrangler.toml", `\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${NAME}"\ndatabase_id = "${id}"\n`);
    say("Baza D1 gotowa.");
}

export function pack(rows, day) {
    rows = rows.filter((r) => r.battles > 0);
    if (rows.length > MOST) rows = rows.sort((a, b) => b.day - a.day).slice(0, MOST);
    rows.sort((a, b) => a.id - b.id);
    const out = Buffer.alloc(12 + 12 * rows.length);
    out.write("BAO1", 0, "latin1");
    out.writeUInt32LE(day, 4);
    out.writeUInt32LE(rows.length, 8);
    const score = (v) => (v === null || v === undefined ? 65535 : Math.max(0, Math.min(65534, Math.round(v))));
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

/** Zmienia rows (Map id -> wpis) i baze. Nieudana porcja zostaje na nastepna noc. */
export async function refresh(query, rows, env, chunk = 50) {
    const end = Date.now() + BUDGET, day = today();
    const old = [...rows.values()].filter((r) => day - r.day >= REFRESH).sort((a, b) => a.day - b.day).slice(0, NIGHT);
    let next = 0, failed = 0, done = 0, gone = 0;
    const work = async () => {
        while (next < old.length && Date.now() < end && failed < 20) {
            const ids = old.slice(next, (next += chunk)).map((r) => String(r.id));
            try {
                const fresh = await rate(env, ids), saved = [], lost = [];
                for (const id of ids) {
                    const r = fresh[id];
                    if (!r || day - r[5] / 86400 > IDLE) lost.push(+id);
                    else saved.push([+id, ...r.slice(0, 4)]);
                }
                if (saved.length) await query(SAVE, [JSON.stringify(saved)]);
                if (lost.length) await query("DELETE FROM ratings WHERE id IN (SELECT value FROM json_each(?1))", [JSON.stringify(lost)]);
                for (const [id, wn8, wnx, battles, at] of saved) rows.set(id, { id, wn8, wnx, battles, day: at });
                for (const id of lost) rows.delete(id);
                done += saved.length;
                gone += lost.length;
            } catch (e) {
                failed++;
                console.log("Porcja pominieta:", e.name === "TimeoutError" ? "timeout" : e.message);
            }
        }
    };
    await Promise.all([work(), work(), work()]);
    return { old: old.length, done, gone, failed };
}

export async function list() {
    const id = await find();
    const query = async (sql, params = []) => (await api(`/${id}/query`, { sql, params }))[0].results;
    const rows = new Map();
    for (let last = 0, page; ; last = page.at(-1).id) {
        page = await query("SELECT id, wn8, wnx, battles, day FROM ratings WHERE id > ?1 ORDER BY id LIMIT ?2", [last, PAGE]);
        for (const r of page) rows.set(r.id, r);
        if (page.length < PAGE) break;
    }
    const r = await refresh(query, rows, { WG_APP_ID: process.env.WG_APP_ID });
    fs.mkdirSync("publiczne", { recursive: true });
    const file = pack([...rows.values()], today());
    fs.writeFileSync("publiczne/oceny.bin", file);
    say(`Lista ocen: ${(file.length - 12) / 12} graczy, ${(file.length / 1e6).toFixed(1)} MB. Odswiezonych ${r.done} z ${r.old}, usunietych ${r.gone}, nieudanych porcji ${r.failed}.`);
}

const command = { baza: base, lista: list }[process.argv[2]];
if (command && process.argv[1]?.endsWith("lista.mjs")) await command();
