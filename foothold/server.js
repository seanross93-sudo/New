import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { NOTE_CATEGORIES, UserError, openStore, today } from "./db.js";
import { chat, explain, visible } from "./agent.js";

const here = dirname(fileURLToPath(import.meta.url));
const STATIC = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/style.css": ["style.css", "text/css"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};

// frame-src 'self' also stops a mini-app from navigating its frame to another site.
const PAGE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
// Mini-apps are model-written code: opaque origin, no network, no access to this server's API.
const APP_CSP = "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

const APP_SHELL = `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{color-scheme:light;--bg:#fff;--panel:#eef2f5;--ink:#17222d;--muted:#566573;--line:#d3dbe2;--accent:#1f55c4;--on-accent:#fff}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#18212b;--panel:#222e3a;--ink:#e8eef3;--muted:#9fb0bf;--line:#364655;--accent:#8db2ff;--on-accent:#0d1826}}
*{box-sizing:border-box}body{margin:0;padding:20px;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
button,input,select,textarea{font:inherit;color:inherit;border:1px solid var(--line);border-radius:8px;padding:8px 12px;background:var(--bg)}
button{cursor:pointer;background:var(--accent);color:var(--on-accent);border-color:transparent}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style><script>
window.foothold=(()=>{let n=0;const w=new Map();
addEventListener("message",e=>{if(e.source!==parent||!w.has(e.data?.id))return;const[ok,no]=w.get(e.data.id);w.delete(e.data.id);e.data.error?no(new Error(e.data.error)):ok(e.data.value)});
const call=(op,key,value)=>new Promise((ok,no)=>{const id=++n;w.set(id,[ok,no]);parent.postMessage({foothold:1,id,op,key,value},"*")});
return Object.freeze({get:k=>call("get",k),set:(k,v)=>call("set",k,v)})})();
</script></head><body>`;

async function readJson(req) {
  let size = 0;
  const parts = [];
  for await (const c of req) {
    if ((size += c.length) > 2_000_000) throw new UserError("Request too large");
    parts.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString() || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch { /* reported below */ }
  throw new UserError("Expected a JSON object");
}

export function createServer({ store, getClient = () => new Anthropic() }) {
  let busy = false;

  const state = () => {
    const day = today();
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const end = new Date(monday);
    end.setDate(end.getDate() + 27);
    return {
      today: day, weekStart: today(monday), goals: store.goals(), missed: store.missed(day),
      steps: store.steps(today(monday), today(end)), notes: store.notes(), categories: NOTE_CATEGORIES,
      apps: store.apps(), chat: visible(store.messages(store.currentChat())), busy,
    };
  };

  const routes = [
    ["GET", /^\/api\/state$/, () => state()],
    ["GET", /^\/api\/export$/, () => store.exportAll()],
    ["POST", /^\/api\/goals$/, (_, b) => store.createGoal(b)],
    ["PATCH", /^\/api\/goals\/(\d+)$/, ([id], b) => store.updateGoal(id, b)],
    ["DELETE", /^\/api\/goals\/(\d+)$/, ([id]) => store.deleteGoal(id)],
    ["GET", /^\/api\/goals\/(\d+)\/steps$/, ([id]) => store.goalSteps(id)],
    ["POST", /^\/api\/steps$/, (_, b) => store.addSteps(b.goal_id ?? null, [b])],
    ["PATCH", /^\/api\/steps$/, (_, b) => {
      if (!Array.isArray(b.changes)) throw new UserError("changes must be a list");
      store.updateSteps(b.changes);
    }],
    ["POST", /^\/api\/notes$/, (_, b) => ({ id: store.saveNote(b) })],
    ["DELETE", /^\/api\/notes\/(\d+)$/, ([id]) => store.deleteNote(id)],
    ["GET", /^\/api\/apps\/(\d+)\/versions$/, ([id]) => store.appVersions(id)],
    ["POST", /^\/api\/apps\/(\d+)\/restore$/, ([id], b) => store.restoreApp(id, b.version)],
    ["DELETE", /^\/api\/apps\/(\d+)$/, ([id]) => store.deleteApp(id)],
    ["GET", /^\/api\/apps\/(\d+)\/data$/, ([id]) => store.appData(id)],
    ["PUT", /^\/api\/apps\/(\d+)\/data$/, ([id], b) => store.setAppData(id, b.key, b.value)],
    ["POST", /^\/api\/chat\/new$/, () => {
      if (busy) throw new UserError("Wait for the current reply to finish first.");
      return { id: store.newChat() };
    }],
  ];

  async function handleChat(req, res) {
    const { text } = await readJson(req);
    if (typeof text !== "string" || !text.trim()) throw new UserError("Type a message first");
    if (busy) throw new UserError("Still working on your last message.");
    busy = true;
    res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    const emit = (e) => { if (!res.destroyed) res.write(JSON.stringify(e) + "\n"); };
    let error;
    try {
      // If the browser goes away the turn still finishes and is saved.
      await chat({ store, client: getClient(), chatId: store.currentChat(), userText: text.trim().slice(0, 50_000), emit });
    } catch (e) {
      error = explain(e);
    } finally {
      busy = false;
    }
    emit(error ? { type: "error", message: error } : { type: "done" });
    res.end();
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
      res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body ?? { ok: true }));
    };
    try {
      // Other websites must not reach this server: check Host (DNS rebinding) and Origin (cross-site requests).
      const port = server.address().port;
      const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
      if (!hosts.includes(req.headers.host)) return send(403, { error: "Forbidden" });
      const origin = req.headers.origin;
      if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) return send(403, { error: "Forbidden" });
      const { pathname } = new URL(req.url, "http://localhost");

      if (req.method === "GET" && Object.hasOwn(STATIC, pathname)) {
        const [file, type] = STATIC[pathname];
        return send(200, await readFile(join(here, "public", file)), { "Content-Type": `${type}; charset=utf-8`, "Content-Security-Policy": PAGE_CSP, "Referrer-Policy": "no-referrer" });
      }
      const appPage = req.method === "GET" && pathname.match(/^\/run\/(\d+)$/);
      if (appPage) return send(200, APP_SHELL + store.app(Number(appPage[1])).html, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": APP_CSP });

      if (req.method !== "GET" && !req.headers["content-type"]?.startsWith("application/json")) return send(415, { error: "Expected JSON" });
      if (req.method === "POST" && pathname === "/api/chat") return await handleChat(req, res);
      for (const [method, re, fn] of routes) {
        const m = req.method === method && pathname.match(re);
        if (m) return send(200, await fn(m.slice(1).map(Number), method === "GET" ? {} : await readJson(req)));
      }
      send(404, { error: "Not found" });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      if (res.headersSent) return res.end();
      send(e instanceof UserError ? 400 : 500, { error: e instanceof UserError ? e.message : "Something went wrong. Details are in the terminal." });
    }
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile(join(here, ".env")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (process.env.ANTHROPIC_API_KEY === "") delete process.env.ANTHROPIC_API_KEY;
  const port = Number(process.env.PORT) || 4310;
  const store = openStore(process.env.FOOTHOLD_DB || join(here, "data", "foothold.db"));
  const server = createServer({ store });
  server.on("error", (e) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${port} is in use. Is Foothold already running? Otherwise set PORT in .env.` : e);
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => console.log(`Foothold is running at http://localhost:${port}`));
}
