// Usuniecie z baz kont z listy, ktora Wargaming przysyla posiadaczom klucza API (prosba graczy o skasowanie danych).
// Repo i logi sa publiczne, wiec lista przychodzi zaszyfrowana, a w logu sa tylko liczby:
//   node usun.mjs klucz         robi pare kluczy: prywatny zostaje w bazie D1, publiczny trafia do logu
//   node szyfruj.mjs <klucz> <accounts.csv>   u siebie: daje tekst dla pola "lista"
//   LISTA=... node usun.mjs licz      liczy trafienia, niczego nie zmienia
//   LISTA=... node usun.mjs kasuj     kasuje te konta z obu baz, liczy jeszcze raz i kasuje klucz prywatny
import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { ask } from "../posrednik/oceny.js";
import { database, each, parts, querier, say } from "../posrednik/lista.mjs";

const SITE = "https://battle-assistant.stats4wot.workers.dev";
const INFO = "wot-thresholds usun";

/** Lista: base64 z [klucz publiczny nadawcy 44 | iv 12 | podpis 16 | deflate z roznic miedzy kolejnymi numerami]. */
export function open(text, secret) {
    const raw = Buffer.from(text, "base64"), other = raw.subarray(0, 44);
    const shared = diffieHellman({ privateKey: createPrivateKey({ key: Buffer.from(secret, "base64"), format: "der", type: "pkcs8" }), publicKey: createPublicKey({ key: other, format: "der", type: "spki" }) });
    const cipher = createDecipheriv("aes-256-gcm", Buffer.from(hkdfSync("sha256", shared, other, INFO, 32)), raw.subarray(44, 56));
    cipher.setAuthTag(raw.subarray(56, 72));
    let last = 0;
    const ids = inflateRawSync(Buffer.concat([cipher.update(raw.subarray(72)), cipher.final()])).toString().split(",").map((v) => (last += Number(v)));
    if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error("zla lista");
    return [...new Set(ids)];
}

const IN = "id IN (SELECT value FROM json_each(?1))";

export async function count(query, table, ids, only = "") {
    let n = 0;
    for (const part of parts(ids, 5000)) n += (await query(`SELECT count(*) AS n FROM ${table} WHERE ${only}${IN}`, [JSON.stringify(part)]))[0].n;
    return n;
}

export async function remove(query, table, ids) {
    for (const part of parts(ids, 5000)) await query(`DELETE FROM ${table} WHERE ${IN}`, [JSON.stringify(part)]);
}

async function published(name, ids) {
    const answer = await fetch(`${SITE}/${name}`, { cache: "no-store" });
    const raw = Buffer.from(await answer.arrayBuffer()), known = new Set(ids);
    if (!answer.ok || !/^BA[OR]1/.test(raw.toString("latin1", 0, 4))) throw new Error(`brak listy ${name}`);
    let n = 0;
    for (let at = 12; at < raw.length; at += 12) if (known.has(raw.readUInt32LE(at))) n++;
    return n;
}

async function main(command) {
    const ratings = querier((await database("battle-assistant")).uuid), history = querier((await database("battle-assistant-historia")).uuid);
    if (command === "klucz") {
        const { publicKey, privateKey } = generateKeyPairSync("x25519");
        await ratings("CREATE TABLE IF NOT EXISTS klucz (id INTEGER PRIMARY KEY, secret TEXT NOT NULL)");
        await ratings("INSERT OR REPLACE INTO klucz (id, secret) VALUES (1, ?1)", [privateKey.export({ format: "der", type: "pkcs8" }).toString("base64")]);
        return say(`Klucz publiczny: ${publicKey.export({ format: "der", type: "spki" }).toString("base64")}`);
    }
    const ids = open(process.env.LISTA || "", (await ratings("SELECT secret FROM klucz WHERE id = 1"))[0].secret);
    const report = async (when) => {
        const both = [await count(ratings, "ratings", ids), await count(history, "history", ids)];
        say(`${when}: z ${ids.length} kont z listy jest w bazie ocen ${both[0]} (z ocena ${await count(ratings, "ratings", ids, "battles > 0 AND ")}), w historii ${both[1]}, na liscie oceny.bin ${await published("oceny.bin", ids)}, na recent.bin ${await published("recent.bin", ids)}.`);
        return both[0] + both[1];
    };
    await report("Teraz");
    if (command === "licz") {
        // czy Wargaming oddaje dla skasowanych kont puste wpisy: na tym opiera sie nocne sprzatanie
        const eu = ids.filter((id) => id >= 5e8 && id < 1e9), seen = { puste: 0, istnieja: 0, pominiete: 0 };
        const failed = await each(parts(eu, 100), Date.now() + 5 * 60e3, async (part) => {
            const answer = await ask({ WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, "account/info", { account_id: part }, ["account_id"]);
            for (const id of part) seen[!(id in answer) ? "pominiete" : answer[id] ? "istnieja" : "puste"]++;
        }, "Wargaming");
        return say(`Wargaming o kontach EU z listy (${eu.length}): ${JSON.stringify(seen)}, nieudanych porcji ${failed}.`);
    }
    await remove(ratings, "ratings", ids);
    await remove(history, "history", ids);
    if (await report("Po skasowaniu")) throw new Error("czesc kont zostala w bazie");
    await ratings("DROP TABLE klucz");
    say("Klucz prywatny skasowany. Jesli cos bylo na listach, uruchom teraz workflow Posrednik ocen.");
}

if (process.argv[1]?.endsWith("usun.mjs")) await main(process.argv[2]);
