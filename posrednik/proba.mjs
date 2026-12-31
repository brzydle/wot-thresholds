import { DatabaseSync } from "node:sqlite";
import { fill, directory, pacer } from "./klany.mjs";
import { loadTables } from "./oceny.js";
const db = new DatabaseSync(":memory:");
const query = async (sql, p = []) => db.prepare(sql).all(...p);
const t = Date.now();
const r = await fill(query, { WG_APP_ID: process.env.WG_APP_ID, WAIT: 20000 }, await loadTables(), [], { budget: 240e3 });
console.log("czas", Date.now() - t, "katalog", r.directory.length, "sprawdzone", r.checked, "ze srednia", r.rows.length, "do zrobienia", r.due, [...r.errors]);
const w = r.directory, sum = w.reduce((a, c) => a + c.weight, 0);
for (const n of [100, 1000, 2000, 5000, 8000, 12000, 20000, 30000]) console.log(n, w[n]?.weight, (w.slice(0, n).reduce((a, c) => a + c.weight, 0) / sum).toFixed(3));
for (const tag of "CSATA 1821 M-PH -TNP- PIND R_D_C DEILI PZKAM OTVMA UEC NERON".split(" ")) { const i = w.findIndex((c) => c.tag === tag); console.log(tag, i, w[i]?.weight, JSON.stringify(r.rows.find((c) => c.tag === tag))); }
const got = db.prepare("SELECT id, known, wnx FROM means").all(); console.log("probka<8:", got.filter((g) => g.known < 8).length, "z", got.length);
