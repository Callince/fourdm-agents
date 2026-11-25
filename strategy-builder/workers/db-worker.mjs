// The embedded database, on its own thread.
//
// PGlite runs each statement to completion without yielding. Inside the web server's thread that meant one slow
// query — a scan of a few million rows, a vacuum, the replay after a restart — stopped every page from answering,
// and the health watchdog then killed the server in the middle of a build. Here the database has a thread to
// itself: the server thread only sends a statement and waits for the rows, and stays free to answer meanwhile.
//
// Protocol (every message carries `id`, every reply echoes it with {ok, rows} or {ok:false, error}):
//   query  {sql, params}                 one statement outside a transaction
//   exec   {sql}                         a script
//   begin  {tx, setup:[[sql, params]]}   open a transaction, run the setup statements in it
//   tquery {tx, sql, params}             a statement inside that transaction
//   end    {tx, commit}                  commit or roll back; answered once that has happened
import { parentPort, workerData } from "node:worker_threads";
import { PGlite } from "@electric-sql/pglite";

const plain = (e) => {
  const o = { message: String(e?.message ?? e) };
  for (const k of ["code", "detail", "hint", "constraint", "table", "column", "severity", "position", "routine"]) if (e && typeof e[k] === "string") o[k] = e[k];
  return o;
};
const ROLLBACK = Symbol("rollback");

let db;
try {
  db = await PGlite.create(workerData.dir);
  await db.exec(workerData.schema);
  parentPort.postMessage({ ready: true });
} catch (e) {
  parentPort.postMessage({ ready: false, error: plain(e) });
  process.exit(1);
}

const txs = new Map();
const reply = (id, p) => parentPort.postMessage({ id, ...p });

parentPort.on("message", async (m) => {
  const { id, op } = m;
  try {
    if (op === "query") return reply(id, { ok: true, rows: (await db.query(m.sql, m.params)).rows });
    if (op === "exec") {
      await db.exec(m.sql);
      return reply(id, { ok: true, rows: [] });
    }
    if (op === "begin") {
      let began = false;
      const rec = { t: null, finish: null, endId: null };
      db.transaction(async (t) => {
        for (const [sql, params] of m.setup ?? []) await t.query(sql, params);
        rec.t = t;
        const done = new Promise((res, rej) => (rec.finish = { res, rej }));
        txs.set(m.tx, rec);
        began = true;
        reply(id, { ok: true, rows: [] });
        await done;
      }).then(
        () => { txs.delete(m.tx); if (rec.endId != null) reply(rec.endId, { ok: true, rows: [] }); },
        (e) => {
          txs.delete(m.tx);
          if (!began) return reply(id, { ok: false, error: plain(e) });
          if (rec.endId != null) reply(rec.endId, e === ROLLBACK ? { ok: true, rows: [] } : { ok: false, error: plain(e) });
        },
      );
      return;
    }
    const rec = txs.get(m.tx);
    if (op === "tquery") {
      if (!rec) return reply(id, { ok: false, error: { message: "The transaction is no longer open." } });
      return reply(id, { ok: true, rows: (await rec.t.query(m.sql, m.params)).rows });
    }
    if (op === "end") {
      if (!rec) return reply(id, { ok: true, rows: [] });
      rec.endId = id;
      if (m.commit) rec.finish.res();
      else rec.finish.rej(ROLLBACK);
      return;
    }
    reply(id, { ok: false, error: { message: `unknown operation ${op}` } });
  } catch (e) {
    reply(id, { ok: false, error: plain(e) });
  }
});
