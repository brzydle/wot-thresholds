const B = "https://api.worldoftanks.eu/wot/";
const get = async (m, p) => { const t = Date.now(); const q = new URLSearchParams({ application_id: process.env.WG_APP_ID, ...p }); const a = await (await fetch(`${B}${m}/?${q}`, { signal: AbortSignal.timeout(20000) })).json(); return { ms: Date.now() - t, meta: a.meta, error: a.error && { m: a.error.message, f: a.error.field }, data: a.data }; };
const F = "clan_id,tag,members_count,created_at";
for (const p of [{}, { order_by: "-members_count" }, { order_by: "members_count" }, { page_no: 200 }, { page_no: 1000 }, { page_no: 3000 }, { search: "DEILI" }]) {
  const r = await get("clans/list", { limit: 100, fields: F, ...p });
  console.log(JSON.stringify(p), r.ms, JSON.stringify(r.meta), JSON.stringify(r.error), r.data && r.data.length, r.data && JSON.stringify(r.data.slice(0, 3)), r.data && r.data.filter((c) => c.members_count >= 15).length);
}
for (const n of [5, 50, 300, 700, 1200]) { const r = await get("clans/list", { limit: 100, fields: F, page_no: n }); console.log(n, r.ms, r.data?.length, [8, 15, 30, 60].map((k) => r.data?.filter((c) => c.members_count >= k).length).join("/")); }
const g = await get("globalmap/info", {}).catch((e) => e.message); console.log(JSON.stringify(g).slice(0, 200));
const t = await get("clanratings/types", {}); console.log(JSON.stringify(t).slice(0, 700));
const d = await get("clanratings/top", { rank_field: "efficiency", limit: 1000 }); console.log("top", d.ms, JSON.stringify(d.meta), JSON.stringify(d.error), d.data?.length, JSON.stringify(d.data?.[0])?.slice(0, 900));
