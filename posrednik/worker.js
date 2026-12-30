// Posrednik ocen dla moda Battle Assistant (Cloudflare Workers, plan darmowy).
// GET /ratings?v=2&ids=1,2 -> {"1": [wn8, wnx, bitwy, dzien oceny]}, ocena moze byc null. Brak konta w odpowiedzi: zapytaj jeszcze raz.
// Bez v=2 (mod do 0.2.5): {"1": [wn8, bitwy, nick]}, nick jest pusty, gdy ocena pochodzi z bazy.
// Kolejnosc: pamiec procesu, baza D1, na koncu Wargaming. Baza jest dodatkiem: bez niej wszystko dziala, tylko czesciej pyta Wargaming.
// Klucz Wargaming jest tylko w sekrecie WG_APP_ID. W bazie sa numer konta, oceny, liczba bitew i dzien, bez nickow.
// Gotowa lista /oceny.bin (lista.mjs) to plik statyczny: jej pobranie nie uruchamia tego programu i nie liczy sie do limitu.
import { DAYS, SAVE, rate, today } from "./oceny.js";

const MOST = 30; // kont w zapytaniu, jak PART w players.py
const FRESH = 15; // tyle nowych kont naraz: plan darmowy daje 10 ms procesora na zapytanie
const KEEP = 20000;
const kept = new Map(); // id -> [wn8, wnx, bitwy, dzien, nick]: w pamieci, znika razem z procesem

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** Baza nie moze zabrac ocen: po jej limicie dziennym albo awarii pytamy Wargaming. */
async function remembered(env, ids) {
    if (!env.DB || !ids.length) return [];
    try {
        return (await env.DB.prepare(`SELECT id, wn8, wnx, battles, day FROM ratings WHERE id IN (${ids.map(() => "?")})`).bind(...ids.map(Number)).all()).results;
    } catch (e) {
        console.log("Baza, odczyt:", e.message);
        return [];
    }
}

async function remember(env, rows) {
    if (!env.DB || !rows.length) return;
    try {
        await env.DB.prepare(SAVE).bind(JSON.stringify(rows)).run();
    } catch (e) {
        console.log("Baza, zapis:", e.message);
    }
}

export default {
    async fetch(request, env, context) {
        const url = new URL(request.url);
        if (request.method !== "GET" || url.pathname !== "/ratings") return reply({ error: "not found" }, 404);
        // 503, a nie 429: 429 daje samo Cloudflare po wyczerpaniu limitu dziennego i mod robi wtedy dluga przerwe
        if (env.LIMIT && !(await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") || "" })).success) return reply({ error: "too many requests" }, 503);
        const text = url.searchParams.get("ids") || "";
        if (!text) return reply({}); // przycisk "Sprawdz" w modzie
        if (!/^\d{9}(,\d{9})*$/.test(text)) return reply({ error: "bad ids" }, 400);
        const ids = [...new Set(text.split(","))];
        if (ids.length > MOST || ids.some((i) => i < "500000000")) return reply({ error: "bad ids" }, 400); // konta EU
        const now = today(), result = {}, old = {};
        const isFresh = (row) => row && now - row[3] < DAYS;
        const keep = (id, row) => (kept.delete(id), kept.set(id, row), (result[id] = row));
        for (const id of ids) if (isFresh(kept.get(id))) result[id] = kept.get(id);
        for (const r of await remembered(env, ids.filter((id) => !result[id]))) {
            const row = [r.wn8, r.wnx, r.battles, r.day, ""];
            if (isFresh(row)) keep(String(r.id), row);
            else old[r.id] = row;
        }
        // Najpierw konta, o ktorych nic nie wiadomo. Te ponad FRESH dostana stara ocene albo mod zapyta o nie za chwile.
        const missing = ids.filter((id) => !result[id]).sort((a, b) => (a in old) - (b in old));
        const asked = missing.slice(0, FRESH);
        if (asked.length) {
            try {
                const fresh = await rate(env, asked);
                for (const id of asked) keep(id, fresh[id] ? fresh[id].slice(0, 5) : [null, null, 0, now, ""]);
                const saved = remember(env, asked.map((id) => [+id, ...result[id].slice(0, 4)]));
                if (context) context.waitUntil(saved);
                else await saved;
            } catch (e) {
                console.log("Wargaming:", e.name === "TimeoutError" ? "timeout" : e.message); // bez adresu: jest w nim klucz
                if (!Object.keys(result).length && !Object.keys(old).length) return reply({ error: "service unavailable" }, 503);
            }
        }
        for (const id of missing) if (!result[id] && old[id]) result[id] = old[id]; // stara ocena jest lepsza niz zadna
        for (const id of kept.keys()) if (kept.size > KEEP) kept.delete(id); else break; // najstarsze pierwsze
        const pack = url.searchParams.get("v") === "2" ? (r) => r.slice(0, 4) : (r) => [r[0], r[2], r[4]];
        return reply(Object.fromEntries(Object.entries(result).map(([id, r]) => [id, pack(r)])));
    },
};
