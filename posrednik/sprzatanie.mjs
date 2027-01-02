// Usuwa z obu baz konta skasowane w Wargaming. Osobny krok workflow przed lista ocen: node sprzatanie.mjs. Gdy sie nie uda, reszta nocy dziala dalej.
// Dla skasowanego konta Wargaming oddaje jawny pusty wpis ("123": null). Blad, brak wpisu i dziwna odpowiedz nic nie kasuja:
//   1. kazde konto z baz jest sprawdzane co noc (przy bardzo duzej bazie po kawalku, kolejnej nocy nastepny),
//   2. puste sprawdzamy drugi raz, razem z kontami, ktore przed chwila istnialy: gdy ktores z nich tez znika, to awaria i porcja przepada,
//   3. gdy pustych jest podejrzanie duzo, nie kasujemy niczego i zostaje ostrzezenie.
// W logu sa tylko liczby, bez numerow kont.
import { ask, today } from "./oceny.js";
import { PAGE, database, each, parts, querier, say } from "./lista.mjs";

const SIZE = 100; // kont w zapytaniu, wiecej Wargaming nie przyjmuje
const CONTROL = 20; // z tego istniejacych kont w drugim sprawdzeniu
const NIGHT = 80000; // kont na noc, ok. 3 minuty
const BUDGET = 4 * 60e3;
const WAIT = 20e3; // przerwa przed drugim sprawdzeniem
const LEAST = 100; // tyle skasowanych kont naraz zawsze wolno usunac,
const PART = 0.02; // a przy wiekszej bazie taka czesc sprawdzonych

const look = (env, ids) => ask(env, "account/info", { account_id: ids }, ["account_id"]);

/** Konta skasowane w Wargaming. Zwraca {gone, checked, failed, alarm}, przy alarm gone jest puste. */
export async function deleted(env, ids, { wait = WAIT, budget = BUDGET } = {}) {
    const end = Date.now() + budget, alive = [], empty = [], gone = [];
    let failed = await each(parts(ids, SIZE), end, async (part) => {
        const answer = await look(env, part);
        for (const id of part) if (id in answer) (answer[id] ? alive : empty).push(id);
    }, "Sprzatanie");
    const checked = alive.length + empty.length;
    if (!empty.length) return { gone, checked, failed, alarm: "" };
    if (empty.length > Math.max(LEAST, checked * PART)) return { gone, checked, failed, alarm: `pustych jest ${empty.length} z ${checked}` };
    if (alive.length < CONTROL) return { gone, checked, failed, alarm: "za malo istniejacych kont do porownania" };
    await new Promise((done) => setTimeout(done, wait));
    failed += await each(parts(empty, SIZE - CONTROL), end + wait, async (part) => {
        const from = Math.floor(Math.random() * (alive.length - CONTROL + 1)), control = alive.slice(from, from + CONTROL);
        const answer = await look(env, [...part, ...control]);
        if (!control.every((id) => answer[id])) throw new Error("znikaja tez istniejace konta");
        for (const id of part) if (answer[id] === null) gone.push(id);
    }, "Sprzatanie");
    return { gone, checked, failed, alarm: "" };
}

/** Kawalek na te noc. */
export function tonight(ids, day, most = NIGHT) {
    const all = parts(ids, most);
    return all.length ? all[day % all.length] : [];
}

async function numbers(query, table) {
    const ids = [];
    for (let last = 0, page; ; last = page.at(-1).id) {
        page = await query(`SELECT id FROM ${table} WHERE id > ?1 ORDER BY id LIMIT ?2`, [last, PAGE]);
        for (const r of page) ids.push(r.id);
        if (page.length < PAGE) return ids;
    }
}

/** bases: [[zapytanie, tabela], ...] */
export async function clean(bases, env, options) {
    const all = new Set();
    for (const [query, table] of bases) for (const id of await numbers(query, table)) all.add(id);
    const r = await deleted(env, tonight([...all].sort((a, b) => a - b), today()), options);
    for (const [query, table] of bases) for (const part of parts(r.gone, 5000)) await query(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?1))`, [JSON.stringify(part)]);
    return { ...r, all: all.size };
}

export async function main() {
    const history = querier((await database("battle-assistant-historia", true)).uuid);
    await history("CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, day INTEGER NOT NULL, wn8 INTEGER, wnx INTEGER, battles INTEGER NOT NULL, states TEXT NOT NULL)");
    const r = await clean([[querier((await database("battle-assistant")).uuid), "ratings"], [history, "history"]], { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 });
    say(`Sprzatanie: sprawdzonych ${r.checked} z ${r.all} kont, skasowanych w Wargaming i usunietych ${r.gone.length}, nieudanych porcji ${r.failed}.`);
    if (r.alarm) say(`::warning::Sprzatanie niczego nie usunelo: ${r.alarm}.`);
}

if (process.argv[1]?.endsWith("sprzatanie.mjs")) await main();
