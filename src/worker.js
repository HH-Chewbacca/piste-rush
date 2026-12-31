// Piste Rush: static game plus a small daily leaderboard API.
import { DurableObject } from "cloudflare:workers";

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const today = () => new Date().toISOString().slice(0, 10); // UTC day
const clampRun = (v) => Math.min(50, Math.max(1, Math.floor(Number(v)) || 1));
const clean = (n) => String(n || "").replace(/[^\p{L}\p{N} _.\-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16);

// One Durable Object holds every board: key "<day>:<run>" (daily) and "all:<run>" (all-time) -> [{name, score}] sorted high to low.
const upsert = (list, name, score) => {
  const lower = name.toLowerCase(), i = list.findIndex((e) => e.name.toLowerCase() === lower);
  if (i < 0) list.push({ name, score }); else if (score > list[i].score) list[i] = { name, score };
  list.sort((a, c) => c.score - a.score);
  if (list.length > 100) list.length = 100;
  return list;
};
export class Board extends DurableObject {
  // all-time board for a run; the first time it is needed it is seeded from the daily boards still on file
  async allTime(run) {
    let list = await this.ctx.storage.get(`all:${run}`);
    if (!list) {
      list = [];
      for (const [k, v] of await this.ctx.storage.list()) if (/^\d{4}-\d\d-\d\d:/.test(k) && k.slice(11) === String(run)) for (const e of v) upsert(list, e.name, e.score);
      await this.ctx.storage.put(`all:${run}`, list);
    }
    return list;
  }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname !== "/api/scores") return json({ error: "not found" }, 404);
    const day = today();
    if (req.method === "GET") {
      const run = clampRun(url.searchParams.get("run"));
      const list = (await this.ctx.storage.get(`${day}:${run}`)) || [];
      return json({ day, run, scores: list.slice(0, 10), allTime: (await this.allTime(run)).slice(0, 10) });
    }
    if (req.method === "POST") {
      let b;
      try { b = await req.json(); } catch { return json({ error: "bad request" }, 400); }
      const name = clean(b.name), run = clampRun(b.run), score = Math.round(Number(b.score));
      if (!name || !Number.isFinite(score) || score < 0 || score > 30000) return json({ error: "bad score" }, 400);
      const key = `${day}:${run}`, lower = name.toLowerCase();
      const all = upsert(await this.allTime(run), name, score);
      await this.ctx.storage.put(`all:${run}`, all);
      const list = upsert((await this.ctx.storage.get(key)) || [], name, score);
      await this.ctx.storage.put(key, list);
      // once a day, drop boards more than three days old
      if ((await this.ctx.storage.get("pruned")) !== day) {
        const cutoff = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
        for (const k of (await this.ctx.storage.list()).keys()) if (/^\d{4}-\d\d-\d\d:/.test(k) && k.slice(0, 10) < cutoff) await this.ctx.storage.delete(k);
        await this.ctx.storage.put("pruned", day);
      }
      const rank = list.findIndex((e) => e.name.toLowerCase() === lower) + 1;
      const allRank = all.findIndex((e) => e.name.toLowerCase() === lower) + 1;
      return json({ day, run, scores: list.slice(0, 10), rank, best: rank ? list[rank - 1].score : score, allTime: all.slice(0, 10), allRank });
    }
    return json({ error: "method not allowed" }, 405);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) return env.BOARD.get(env.BOARD.idFromName("global")).fetch(req);
    return env.ASSETS.fetch(req);
  },
};
