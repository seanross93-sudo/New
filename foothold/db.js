import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export class UserError extends Error {}

export const NOTE_CATEGORIES = ["people", "life now", "preferences", "patterns", "other"];
export const BLOCKS = ["morning", "afternoon", "evening", "anytime"];
export const THEMES = ["cream", "harbour", "dark"];
const GOAL_STATUSES = ["active", "paused", "done"];
const KEEP_VERSIONS = 20;

/** Local calendar date as yyyy-mm-dd. Not toISOString(), which is UTC. */
export function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const text = (v, name, max = 2000) => {
  if (typeof v !== "string" || !v.trim()) throw new UserError(`${name} is required`);
  if (v.length > max) throw new UserError(`${name} is too long (max ${max} characters)`);
  return v.trim();
};
const optText = (v, name, max) => (v == null || v === "" ? "" : text(v, name, max));
const date = (v, name) => {
  const ok = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const d = ok && new Date(`${v}T00:00:00Z`);
  if (!d || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== v)
    throw new UserError(`${name} must be a real date in yyyy-mm-dd form`);
  return v;
};
const optDate = (v, name) => (v == null || v === "" ? null : date(v, name));
const oneOf = (v, list, name) => {
  if (!list.includes(v)) throw new UserError(`${name} must be one of: ${list.join(", ")}`);
  return v;
};
const minutes = (v) => {
  if (v == null || v === "") return null;
  if (!Number.isInteger(v) || v < 1 || v > 1440) throw new UserError("minutes must be 1 to 1440");
  return v;
};

export function openStore(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL, why TEXT NOT NULL DEFAULT '',
      target_date TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS steps (
      id INTEGER PRIMARY KEY, goal_id INTEGER REFERENCES goals(id) ON DELETE CASCADE,
      title TEXT NOT NULL, date TEXT NOT NULL, minutes INTEGER, done_at TEXT);
    CREATE INDEX IF NOT EXISTS steps_date ON steps(date);
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY, category TEXT NOT NULL, text TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS apps (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS app_versions (
      app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, html TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (app_id, version));
    CREATE TABLE IF NOT EXISTS app_data (
      app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (app_id, key));
    CREATE TABLE IF NOT EXISTS chats (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Columns added after the first release. Existing rows keep their data.
  const addColumn = (table, name, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };
  addColumn("steps", "block", "TEXT NOT NULL DEFAULT 'anytime'");
  addColumn("chats", "prompt_hash", "TEXT");

  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const now = () => new Date().toISOString();
  const must = (table, id, label) => {
    const row = Number.isInteger(id) && get(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) throw new UserError(`No ${label} with id ${id}`);
    return row;
  };
  const tx = (fn) => {
    db.exec("BEGIN");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };

  const insertStep = (goalId, s) => {
    if (goalId != null) must("goals", goalId, "goal");
    const r = run("INSERT INTO steps (goal_id, title, date, minutes, block) VALUES (?, ?, ?, ?, ?)",
      goalId ?? null, text(s.title, "Step title", 300), date(s.date, "Step date"), minutes(s.minutes),
      oneOf(s.block ?? "anytime", BLOCKS, "Time of day"));
    return Number(r.lastInsertRowid);
  };
  const patchStep = (id, p) => {
    const s = must("steps", id, "step");
    if (p.goal_id != null) must("goals", p.goal_id, "goal");
    run("UPDATE steps SET title = ?, date = ?, minutes = ?, done_at = ?, goal_id = ?, block = ? WHERE id = ?",
      p.title === undefined ? s.title : text(p.title, "Step title", 300),
      p.date === undefined ? s.date : date(p.date, "Step date"),
      p.minutes === undefined ? s.minutes : minutes(p.minutes),
      p.done === undefined ? s.done_at : p.done ? s.done_at ?? now() : null,
      p.goal_id === undefined ? s.goal_id : p.goal_id,
      p.block === undefined ? s.block : oneOf(p.block, BLOCKS, "Time of day"), id);
  };

  const store = {
    close: () => db.close(),

    goals: () => all(`SELECT g.*, COUNT(s.id) AS total, COUNT(s.done_at) AS done
      FROM goals g LEFT JOIN steps s ON s.goal_id = g.id GROUP BY g.id ORDER BY g.id`),
    createGoal: (g) => tx(() => {
      const id = Number(run("INSERT INTO goals (title, why, target_date, created_at) VALUES (?, ?, ?, ?)",
        text(g.title, "Goal title", 200), optText(g.why, "Why", 1000),
        optDate(g.target_date, "Target date"), now()).lastInsertRowid);
      const stepIds = (g.steps ?? []).map((s) => insertStep(id, s));
      return { id, stepIds };
    }),
    updateGoal: (id, p) => {
      const g = must("goals", id, "goal");
      run("UPDATE goals SET title = ?, why = ?, target_date = ?, status = ? WHERE id = ?",
        p.title === undefined ? g.title : text(p.title, "Goal title", 200),
        p.why === undefined ? g.why : optText(p.why, "Why", 1000),
        p.target_date === undefined ? g.target_date : optDate(p.target_date, "Target date"),
        p.status === undefined ? g.status : oneOf(p.status, GOAL_STATUSES, "Status"), id);
    },
    deleteGoal: (id) => { must("goals", id, "goal"); run("DELETE FROM goals WHERE id = ?", id); },

    steps: (from, to) => all("SELECT * FROM steps WHERE date BETWEEN ? AND ? ORDER BY date, id",
      date(from, "From"), date(to, "To")),
    goalSteps: (id) => all("SELECT * FROM steps WHERE goal_id = ? ORDER BY date, id", id),
    // Unfinished steps from earlier days. Paused and finished goals do not nag.
    missed: (day) => all(`SELECT s.* FROM steps s LEFT JOIN goals g ON g.id = s.goal_id
      WHERE s.date < ? AND s.done_at IS NULL AND (g.id IS NULL OR g.status = 'active')
      ORDER BY s.date, s.id`, day),
    addSteps: (goalId, steps) => tx(() => steps.map((s) => insertStep(goalId, s))),
    updateSteps: (patches) => tx(() => patches.forEach((p) =>
      p.delete ? store.deleteStep(p.id) : patchStep(p.id, p))),
    deleteStep: (id) => { must("steps", id, "step"); run("DELETE FROM steps WHERE id = ?", id); },

    /** How many different days the user has finished something. */
    daysShownUp: () => new Set(all("SELECT done_at FROM steps WHERE done_at IS NOT NULL").map((r) => today(new Date(r.done_at)))).size,

    settings: () => ({ name: "", theme: "cream", ...Object.fromEntries(all("SELECT key, value FROM settings").map((r) => [r.key, r.value])) }),
    saveSettings: (p) => tx(() => {
      const put = (k, v) => run("INSERT INTO settings VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value", k, v);
      if (p.name !== undefined) put("name", optText(p.name, "Name", 60));
      if (p.theme !== undefined) put("theme", oneOf(p.theme, THEMES, "Theme"));
    }),

    notes: () => all("SELECT * FROM notes ORDER BY category, id"),
    saveNote: ({ id, category, text: body }) => {
      const cat = oneOf(category, NOTE_CATEGORIES, "Category");
      const t = text(body, "Note", 2000);
      if (id != null) {
        must("notes", id, "note");
        run("UPDATE notes SET category = ?, text = ?, updated_at = ? WHERE id = ?", cat, t, now(), id);
        return id;
      }
      return Number(run("INSERT INTO notes (category, text, updated_at) VALUES (?, ?, ?)", cat, t, now()).lastInsertRowid);
    },
    deleteNote: (id) => { must("notes", id, "note"); run("DELETE FROM notes WHERE id = ?", id); },

    apps: () => all("SELECT * FROM apps ORDER BY updated_at DESC, id DESC"),
    app: (id) => {
      const a = must("apps", id, "app");
      return { ...a, html: get("SELECT html FROM app_versions WHERE app_id = ? AND version = ?", id, a.version).html };
    },
    appVersions: (id) => {
      must("apps", id, "app");
      return all("SELECT version, created_at FROM app_versions WHERE app_id = ? ORDER BY version DESC", id);
    },
    saveApp: ({ id, title, icon, description, html }) => tx(() => {
      const body = text(html, "App code", 400_000);
      const t = text(title, "App title", 80);
      const i = optText(icon, "Icon", 16);
      const d = optText(description, "Description", 300);
      let version = 1;
      if (id != null) {
        must("apps", id, "app");
        version = get("SELECT MAX(version) AS v FROM app_versions WHERE app_id = ?", id).v + 1;
        run("UPDATE apps SET title = ?, icon = ?, description = ?, version = ?, updated_at = ? WHERE id = ?", t, i, d, version, now(), id);
      } else {
        id = Number(run("INSERT INTO apps (title, icon, description, version, updated_at) VALUES (?, ?, ?, 1, ?)", t, i, d, now()).lastInsertRowid);
      }
      run("INSERT INTO app_versions (app_id, version, html, created_at) VALUES (?, ?, ?, ?)", id, version, body, now());
      run("DELETE FROM app_versions WHERE app_id = ? AND version <= ?", id, version - KEEP_VERSIONS);
      return { id, version };
    }),
    restoreApp: (id, version) => {
      const a = must("apps", id, "app");
      const v = get("SELECT html FROM app_versions WHERE app_id = ? AND version = ?", id, version);
      if (!v) throw new UserError(`No version ${version} of that app`);
      return store.saveApp({ ...a, html: v.html }); // a restore is a new version, so it can be undone
    },
    deleteApp: (id) => { must("apps", id, "app"); run("DELETE FROM apps WHERE id = ?", id); },
    appData: (id) => {
      must("apps", id, "app");
      return Object.fromEntries(all("SELECT key, value FROM app_data WHERE app_id = ?", id).map((r) => [r.key, JSON.parse(r.value)]));
    },
    setAppData: (id, key, value) => {
      must("apps", id, "app");
      const k = text(key, "Key", 200);
      if (value == null) return void run("DELETE FROM app_data WHERE app_id = ? AND key = ?", id, k);
      const v = JSON.stringify(value);
      if (v.length > 1_000_000) throw new UserError("That value is too large to save (max 1 MB)");
      run("INSERT INTO app_data VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value", id, k, v);
    },

    currentChat: () => get("SELECT id FROM chats ORDER BY id DESC LIMIT 1")?.id ?? store.newChat(),
    newChat: () => Number(run("INSERT INTO chats (created_at) VALUES (?)", now()).lastInsertRowid),
    chat: (id) => must("chats", id, "chat").id,
    chats: () => all(`SELECT c.id, c.created_at, (SELECT content FROM messages m WHERE m.chat_id = c.id ORDER BY m.id LIMIT 1) AS first
      FROM chats c ORDER BY c.id DESC`).filter((c) => c.first)
      .map(({ first, ...c }) => ({ ...c, title: JSON.parse(first)[1]?.text.slice(0, 80) ?? "Chat" })),
    /**
     * Thinking blocks are only valid under the exact prompt that produced them.
     * After an update changes the prompt, drop them once so old chats still work.
     */
    alignChat: (id, hash) => tx(() => {
      if (must("chats", id, "chat").prompt_hash === hash) return;
      for (const m of all("SELECT id, content FROM messages WHERE chat_id = ? AND role = 'assistant'", id)) {
        const kept = JSON.parse(m.content).filter((b) => !["thinking", "redacted_thinking"].includes(b.type));
        if (kept.length) run("UPDATE messages SET content = ? WHERE id = ?", JSON.stringify(kept), m.id);
        else run("DELETE FROM messages WHERE id = ?", m.id);
      }
      run("UPDATE chats SET prompt_hash = ? WHERE id = ?", hash, id);
    }),
    messages: (chatId) => all("SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id", chatId)
      .map((m) => ({ role: m.role, content: JSON.parse(m.content) })),
    appendMessages: (chatId, msgs) => tx(() => msgs.forEach((m) =>
      run("INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)", chatId, m.role, JSON.stringify(m.content)))),

    exportAll: () => Object.fromEntries(
      ["settings", "goals", "steps", "notes", "apps", "app_versions", "app_data", "chats", "messages"]
        .map((t) => [t, all(`SELECT * FROM ${t}`)])),
  };
  return store;
}
