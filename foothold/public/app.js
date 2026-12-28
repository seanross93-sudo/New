const $ = (s) => document.querySelector(s);
const VIEWS = [["home", "Assistant"], ["goals", "Goals"], ["apps", "Apps"], ["you", "You"]];
const TOOL_TEXT = {
  create_goal: "Made a goal", update_goal: "Updated a goal", add_steps: "Added steps", update_steps: "Changed the plan",
  list_steps: "Looked at your steps", save_note: "Wrote in your notebook", delete_note: "Removed a note",
  read_app: "Opened the app's code", build_app: "Built an app",
};
let S; // latest server state
let view = "home";
let chatId = null; // null means the latest chat
let day = null; // selected date on the home screen
let openApp = null;
let sending = false;

/** Element builder. Strings always become text nodes, so stored text can't inject markup. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}

async function api(method, path, body) {
  let r;
  try {
    r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  } catch {
    throw new Error("Foothold isn't running. Start it again with npm start.");
  }
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}
let toastTimer;
function toast(t) {
  $("#toast").textContent = t;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("#toast").textContent = ""), 5000);
}
/** Run a change, then refresh. Errors are shown, and it reports whether it worked. */
async function act(fn) {
  try {
    await fn();
    await refresh();
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}
async function refresh() {
  S = await api("GET", chatId ? `/api/state/${chatId}` : "/api/state");
  document.documentElement.dataset.theme = S.settings.theme;
  render();
}

const asDate = (iso) => new Date(`${iso}T12:00:00`);
const fmt = (iso) => asDate(iso).toLocaleDateString("en-GB");
const addDays = (iso, n) => {
  const d = asDate(iso);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dayName = (iso) => iso === S.today ? "Today" : iso === addDays(S.today, 1) ? "Tomorrow" : asDate(iso).toLocaleDateString("en-GB", { weekday: "long" });
const goalOf = (s) => S.goals.find((g) => g.id === s.goal_id);
const patch = (id, p) => act(() => api("PATCH", "/api/steps", { changes: [{ id, ...p }] }));

function tick(s) {
  const b = h("button", {
    class: "tick", role: "checkbox", "aria-checked": String(!!s.done_at), "aria-label": s.title,
    "data-focus": `step-${s.id}`, onclick: () => patch(s.id, { done: !s.done_at }),
  });
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5"/><path d="m7.5 12.3 3 3 6-6.3"/></svg>';
  return b;
}
function stepRow(s, showDate) {
  const meta = [showDate && fmt(s.date), goalOf(s)?.title, s.minutes && `${s.minutes} min`].filter(Boolean).join(", ");
  return h("li", { class: `item${s.done_at ? " done" : ""}` }, tick(s),
    h("div", {}, h("div", { class: "title" }, s.title), meta && h("div", { class: "muted" }, meta)),
    h("button", { class: "more", "aria-label": `Edit ${s.title}`, onclick: () => editStep(s) }, "Edit"));
}
const appRow = (a) => h("button", { class: "item app", onclick: () => { openApp = a.id; go("apps"); } },
  h("span", { class: "icon", "aria-hidden": "true" }, a.icon), h("span", {}, h("b", {}, a.title), h("span", { class: "muted" }, a.description)),
  h("span", { class: "chev", "aria-hidden": "true" }, "›"));

/** One dialog for every form. fields: [name, label, type, value, options?] */
function formDialog(title, fields, onSave, onDelete) {
  const field = ([name, label, type, value, options]) => {
    const props = { name, id: `f-${name}`, value: value ?? "" };
    const input = type === "select"
      ? h("select", { name, id: `f-${name}` }, options.map(([v, t]) => h("option", { value: v, selected: v === value }, t)))
      : type === "textarea" ? h("textarea", { ...props, rows: 3 })
      : h("input", { ...props, type, ...(type === "number" && { min: 1, max: 1440 }) });
    return h("div", {}, h("label", { for: `f-${name}` }, label), input);
  };
  const d = h("dialog", { "aria-labelledby": "dlg", onclose: () => d.remove() },
    h("h2", { id: "dlg" }, title),
    h("form", {
      class: "fields",
      onsubmit: async (e) => {
        e.preventDefault();
        if (await onSave(Object.fromEntries(new FormData(e.target)))) d.close();
      },
    }, fields.map(field), h("div", { class: "row" },
      h("button", {}, "Save"), h("button", { type: "button", class: "plain", onclick: () => d.close() }, "Cancel"),
      onDelete && h("button", { type: "button", class: "quiet danger", onclick: async () => { if (await onDelete()) d.close(); } }, "Delete"))));
  document.body.append(d);
  d.showModal();
}
function confirmDialog(title, detail, label, fn) {
  const d = h("dialog", { "aria-labelledby": "dlg", onclose: () => d.remove() }, h("h2", { id: "dlg" }, title),
    h("p", {}, detail), h("p", {}, "\u00a0"), h("div", { class: "row" },
      h("button", { onclick: async () => { if (await fn()) d.close(); } }, label),
      h("button", { class: "plain", onclick: () => d.close() }, "Cancel")));
  document.body.append(d);
  d.showModal();
}
const mins = (v) => (v ? Number(v) : null);
const goalOptions = () => [["", "No goal"], ...S.goals.map((g) => [String(g.id), g.title])];
const blockOptions = () => S.blocks.map((b) => [b, cap(b)]);
const editStep = (s) => formDialog("Edit step", [
  ["title", "Step", "text", s.title], ["date", "Date", "date", s.date], ["block", "Time of day", "select", s.block, blockOptions()],
  ["minutes", "Minutes", "number", s.minutes], ["goal_id", "Goal", "select", String(s.goal_id ?? ""), goalOptions()],
], (v) => patch(s.id, { ...v, minutes: mins(v.minutes), goal_id: v.goal_id ? Number(v.goal_id) : null }),
() => patch(s.id, { delete: true }));
const addStep = (block) => formDialog(`Add to ${dayName(day).toLowerCase() === "today" ? "today" : dayName(day)}`, [
  ["title", "Step", "text"], ["block", "Time of day", "select", block, blockOptions()],
  ["minutes", "Minutes (optional)", "number"], ["goal_id", "Goal", "select", "", goalOptions()],
], (v) => act(() => api("POST", "/api/steps", { ...v, date: day, minutes: mins(v.minutes), goal_id: v.goal_id ? Number(v.goal_id) : null })));

function editGoal(g) {
  formDialog(g ? "Edit goal" : "New goal", [
    ["title", "Goal", "text", g?.title], ["why", "Why it matters", "textarea", g?.why], ["target_date", "Target date (optional)", "date", g?.target_date],
    ...(g ? [["status", "Status", "select", g.status, [["active", "Active"], ["paused", "Paused"], ["done", "Done"]]]] : []),
  ], (v) => act(() => g ? api("PATCH", `/api/goals/${g.id}`, v) : api("POST", "/api/goals", v)),
  g && (() => {
    confirmDialog(`Delete “${g.title}”?`, `This also deletes its ${g.total} steps. It can't be undone.`, "Delete goal", () => act(() => api("DELETE", `/api/goals/${g.id}`)));
    return true;
  }));
}
const editNote = (n) => formDialog(n ? "Edit note" : "New note", [
  ["text", "Note", "textarea", n?.text],
  ["category", "Category", "select", n?.category ?? "other", S.categories.map((c) => [c, cap(c)])],
], (v) => act(() => api("POST", "/api/notes", { ...v, ...(n && { id: n.id }) })), n && (() => act(() => api("DELETE", `/api/notes/${n.id}`))));
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const pages = {
  home() {
    day ??= S.today;
    const steps = S.steps.filter((s) => s.date === day);
    const done = steps.filter((s) => s.done_at).length;
    const hour = new Date().getHours();
    const hello = `Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}`;
    // Show whichever week the selected day is in.
    const start = addDays(S.weekStart, 7 * Math.floor(Math.round((asDate(day) - asDate(S.weekStart)) / 864e5) / 7));
    const shift = (n) => () => { day = addDays(day, n); render(); };
    const long = asDate(day).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    return [
      h("div", { class: "head" }, h("div", {},
        day === S.today ? h("h1", {}, hello, S.settings.name && [", ", h("b", {}, S.settings.name)]) : h("h1", {}, dayName(day)),
        h("p", {}, long + (steps.length ? `, ${done} of ${steps.length} done` : ""))),
      day !== S.today && h("button", { class: "plain", onclick: () => { day = S.today; render(); } }, "Back to today")),
      h("div", { class: "week" },
        h("button", { class: "turn", "aria-label": "Previous week", disabled: start <= S.weekStart, onclick: shift(-7) }, "‹"),
        h("div", { class: "days7" }, Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => {
          const left = S.steps.filter((s) => s.date === d && !s.done_at).length;
          return h("button", { "aria-pressed": String(d === day), "data-focus": `day-${d}`, "aria-label": `${dayName(d)} ${fmt(d)}, ${left} left`, onclick: () => { day = d; render(); } },
            h("small", {}, asDate(d).toLocaleDateString("en-GB", { weekday: "short" })), h("b", {}, String(asDate(d).getDate())), h("i", { class: left ? "has" : "" }));
        })),
        h("button", { class: "turn", "aria-label": "Next week", disabled: start >= addDays(S.weekStart, 21), onclick: shift(7) }, "›")),
      day === S.today && S.missed.length > 0 && h("div", { class: "nudge" },
        h("p", {}, S.missed.length === 1 ? `“${S.missed[0].title}” is still open from ${fmt(S.missed[0].date)}. Want to find it a better day?` : `${S.missed.length} steps are still open from earlier. Want me to find them better days?`),
        h("div", { class: "row" },
          h("button", { onclick: () => ask("I've missed some steps. Please rework my plan so it's realistic from today, and don't pile it all onto one day.") }, "Rework my plan"),
          h("button", { class: "ghost", onclick: () => act(() => api("PATCH", "/api/steps", { changes: S.missed.map((s) => ({ id: s.id, date: S.today })) })) }, "Move to today"))),
      !steps.length && h("div", { class: "card" }, h("p", { class: "empty" }, "Nothing planned yet. Tell your assistant what you want to work on, and it will appear here as steps."),
        starters()),
      steps.length > 0 && S.blocks.filter((b) => steps.some((s) => s.block === b)).map((b) => [
        h("h2", { class: "eyebrow" }, cap(b), h("button", { class: "quiet", "aria-label": `Add a step to ${b}`, onclick: () => addStep(b) }, "Add")),
        h("ul", {}, steps.filter((s) => s.block === b).map((s) => stepRow(s))),
      ]),
      h("div", { class: "row" }, h("button", { class: "plain", onclick: () => addStep("anytime") }, "Add a step"),
        steps.length > 0 && h("button", { class: "quiet", onclick: () => ask("Help me plan this week.") }, "Help me plan this week")),
      S.apps.length > 0 && [h("h2", { class: "eyebrow" }, "Built for you"), S.apps.slice(0, 3).map(appRow)],
    ];
  },
  goals() {
    return [
      h("div", { class: "head" }, h("h1", {}, "Goals"), h("div", { class: "row" },
        h("button", { onclick: () => ask("I'd like to work on a new goal: ", false) }, "Plan one with the assistant"),
        h("button", { class: "plain", onclick: () => editGoal() }, "Add by hand"))),
      S.goals.length ? S.goals.map((g) => {
        const list = h("div", {});
        return h("section", { class: "card" },
          h("div", { class: "row between" }, h("h2", {}, g.title), h("button", { class: "more", "aria-label": `Edit ${g.title}`, onclick: () => editGoal(g) }, "Edit")),
          g.why && h("p", {}, g.why),
          h("progress", { max: Math.max(g.total, 1), value: g.done, "aria-label": `${g.title} progress` }),
          h("p", { class: "muted" }, [`${g.done} of ${g.total} steps done`, g.target_date && `aiming for ${fmt(g.target_date)}`, g.status !== "active" && g.status].filter(Boolean).join(", ")),
          h("details", {
            ontoggle: async (e) => {
              if (!e.target.open) return;
              try { list.replaceChildren(h("ul", {}, (await api("GET", `/api/goals/${g.id}/steps`)).map((s) => stepRow(s, true)))); } catch (err) { toast(err.message); }
            },
          }, h("summary", {}, "All steps"), list));
      }) : h("p", { class: "card empty" }, "No goals yet. Say what you'd like to change and the assistant will break it into small dated steps."),
    ];
  },
  you() {
    return [
      h("div", { class: "head" }, h("h1", {}, "You")),
      h("section", { class: "card" }, h("form", {
        class: "fields",
        onsubmit: (e) => { e.preventDefault(); act(() => api("PATCH", "/api/settings", Object.fromEntries(new FormData(e.target)))); },
      },
      h("div", {}, h("label", { for: "name" }, "What should we call you?"), h("input", { id: "name", name: "name", maxlength: 60, value: S.settings.name })),
      h("div", {}, h("label", { for: "theme" }, "Colours"), h("select", { id: "theme", name: "theme" }, S.themes.map((t) => h("option", { value: t, selected: t === S.settings.theme }, cap(t))))),
      h("div", {}, h("button", {}, "Save")))),
      h("h2", { class: "eyebrow" }, "Notebook", h("button", { class: "quiet", onclick: () => editNote() }, "Add note")),
      S.notes.length ? S.categories.filter((c) => S.notes.some((n) => n.category === c)).map((c) =>
        h("section", { class: "card" }, h("h2", {}, cap(c)), S.notes.filter((n) => n.category === c).map((n) =>
          h("div", { class: "note" }, h("p", {}, n.text), h("button", { class: "more", "aria-label": `Edit note: ${n.text}`, onclick: () => editNote(n) }, "Edit")))))
        : h("p", { class: "card empty" }, "Everything your assistant remembers about you will be listed here. You can edit or delete any of it."),
      h("p", { class: "muted" }, h("a", { href: "/api/export", download: "foothold-backup.json" }, "Download a backup")),
    ];
  },
  apps() {
    const a = S.apps.find((x) => x.id === openApp);
    if (a) return [
      h("div", { class: "head" }, h("div", {}, h("button", { class: "quiet", onclick: () => { openApp = null; render(); } }, "All apps"), h("h1", {}, `${a.icon} ${a.title}`)),
        h("div", { class: "row" },
          h("button", { onclick: () => ask(`Change my “${a.title}” app: `, false) }, "Change it"),
          h("button", { class: "plain", onclick: () => versions(a) }, "Versions"),
          h("button", { class: "quiet danger", onclick: () => confirmDialog(`Delete “${a.title}”?`, "This deletes the app and everything saved in it. It can't be undone.", "Delete app", () => act(() => api("DELETE", `/api/apps/${a.id}`))) }, "Delete"))),
      appFrame(a),
    ];
    return [
      h("div", { class: "head" }, h("div", {}, h("h1", {}, "Apps built for you"), h("p", {}, "Small tools built for you. They run sealed off, with no internet access.")),
        h("button", { onclick: () => ask("Build me an app that ", false) }, "Build an app")),
      S.apps.length ? S.apps.map(appRow)
        : h("p", { class: "card empty" }, "No apps yet. Try asking for a dinner planner, a monthly budget or a workout log."),
    ];
  },
};
async function versions(a) {
  let list;
  try { list = await api("GET", `/api/apps/${a.id}/versions`); } catch (e) { return toast(e.message); }
  formDialog("App versions", [["version", "Go back to", "select", String(a.version),
    list.map((v) => [String(v.version), `Version ${v.version}, ${new Date(v.created_at).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}`])]],
  (v) => Number(v.version) === a.version ? true : act(() => api("POST", `/api/apps/${a.id}/restore`, { version: Number(v.version) })));
}

/* Mini-apps: keep the live frame across re-renders so half-typed entries survive. */
let frame = null;
const frameKey = (a) => `${a.id}:${a.version}:${S.settings.theme}`;
function appFrame(a) {
  const key = frameKey(a);
  if (frame?.dataset.key !== key || !frame.isConnected)
    frame = h("iframe", { class: "frame", sandbox: "allow-scripts allow-forms", src: `/run/${a.id}`, title: a.title, "data-key": key, "data-app": a.id });
  return frame;
}
addEventListener("message", async (e) => {
  // The app id comes from our own frame, never from the message, so apps can't read each other's data.
  if (!frame || e.source !== frame.contentWindow || e.data?.foothold !== 1) return;
  const { id, op, key, value } = e.data;
  const { app } = frame.dataset;
  const reply = (m) => e.source.postMessage({ id, ...m }, "*");
  try {
    if (op === "get") {
      const data = await api("GET", `/api/apps/${app}/data`);
      reply({ value: Object.hasOwn(data, key) ? data[key] : null });
    } else if (op === "set") {
      await api("PUT", `/api/apps/${app}/data`, { key, value });
      reply({ value: true });
    }
  } catch (err) {
    reply({ error: err.message });
    toast(`The app couldn't save: ${err.message}`);
  }
});

function go(v) {
  document.body.classList.toggle("chatting", v === "chat");
  const moved = v !== "chat" && v !== view;
  if (v !== "chat") view = v;
  render();
  if (moved) $("#main").scrollTop = 0;
  if (v === "chat") $("#msg").focus();
}
function starters() {
  return h("div", { class: "starters" }, ["Help me get fitter without a gym", "Build me a dinner planner for the week", "I've got too much on. Help me sort it out"]
    .map((t) => h("button", { class: "plain", onclick: () => ask(t) }, t)));
}
function chatHistory() {
  const d = h("dialog", { "aria-labelledby": "dlg", onclose: () => d.remove() }, h("h2", { id: "dlg" }, "Your chats"),
    S.chats.length ? S.chats.map((c) => h("button", { class: "item", onclick: () => { d.close(); chatId = c.id; act(async () => go("chat")); } },
      h("span", {}, c.title), h("span", { class: "muted" }, new Date(c.created_at).toLocaleDateString("en-GB")))) : h("p", { class: "empty" }, "No chats yet."),
    h("div", { class: "row" }, h("button", { onclick: () => { d.close(); newChat(); } }, "New chat"), h("button", { class: "plain", onclick: () => d.close() }, "Close")));
  document.body.append(d);
  d.showModal();
}
const newChat = () => act(async () => { chatId = (await api("POST", "/api/chat/new")).id; go("chat"); });
function render() {
  const chatting = document.body.classList.contains("chatting");
  $("#top").replaceChildren(
    chatting ? h("button", { class: "quiet", onclick: () => go(view) }, "‹ Back") : h("div", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), h("span", {}, "Foot", h("b", {}, "hold"))),
    h("div", { class: "row" },
      !chatting && S.daysShownUp > 0 && h("span", { class: "days", title: "Days you showed up" }, `${S.daysShownUp} ${S.daysShownUp === 1 ? "day" : "days"}`),
      h("button", { class: "quiet", disabled: sending, onclick: chatHistory }, "Chats"),
      chatting && h("button", { class: "quiet", disabled: sending, onclick: newChat }, "New chat")));
  $("#composer").hidden = !chatting && view !== "home";
  $("#nav").replaceChildren(...VIEWS.map(([v, t]) => h("button", {
    "data-focus": `nav-${v}`, "aria-current": view === v ? "page" : null, onclick: () => { if (v === "apps" && view === "apps" && !chatting) openApp = null; go(v); },
  }, t)));
  const main = $("#main");
  const showingLiveApp = view === "apps" && frame?.isConnected && S.apps.some((a) => a.id === openApp && frame.dataset.key === frameKey(a));
  if (!showingLiveApp) { // moving an iframe in the DOM would reload it
    const focus = document.activeElement?.dataset?.focus;
    main.replaceChildren(...pages[view]().flat(9).filter(Boolean));
    if (focus) document.querySelector(`[data-focus="${focus}"]`)?.focus();
  }
  if (!sending) renderLog();
}

/* ---------- chat ---------- */
/** Small Markdown subset: paragraphs, bullet lists and bold. */
function rich(text) {
  const inline = (t) => t.split(/\*\*(.+?)\*\*/g).map((p, i) => (i % 2 ? h("strong", {}, p) : p));
  return text.split(/\n{2,}/).filter((t) => t.trim()).flatMap((para) => {
    const out = [];
    for (const line of para.split("\n")) {
      const li = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
      if (li) {
        if (out.at(-1)?.tagName !== "UL") out.push(h("ul"));
        out.at(-1).append(h("li", {}, inline(li[1])));
      } else out.push(h("p", {}, inline(line.replace(/^#+\s*/, ""))));
    }
    return out;
  });
}
function bubble(m) {
  if (m.role === "user") return h("div", { class: "user" }, m.text);
  const tools = [...new Set(m.tools.map((t) => TOOL_TEXT[t] ?? t))].join(", ");
  return h("div", { class: "assistant" }, tools && h("p", { class: "tools" }, tools), rich(m.text));
}
function scrollLog() { $("#log").scrollTop = $("#log").scrollHeight; }
function renderLog() {
  $("#log").replaceChildren(...(S.chat.length ? S.chat.map(bubble) : [h("div", {}, h("h1", {}, "What do you want to be different?"), starters())]));
  scrollLog();
}
function ask(text, sendNow = true) {
  go("chat");
  if (sendNow) return send(text);
  $("#msg").value = text;
  $("#msg").focus();
}
async function send(text) {
  if (sending || !text.trim()) return;
  sending = true;
  $("#send").disabled = true;
  chatId = S.chatId; // stay in this chat for the whole reply
  go("chat");
  if (!S.chat.length) $("#log").replaceChildren();
  const reply = { role: "assistant", text: "", tools: [] };
  const mine = bubble({ role: "user", text });
  const status = h("p", { class: "tools" }, "Thinking…");
  let live = h("div", { class: "assistant" });
  $("#log").append(mine, live, status);
  scrollLog();
  let round = ""; // text from the current round, dropped if the round restarts
  let error = "The connection dropped. Your message may still have been handled.";
  const draw = () => {
    const near = $("#log").scrollHeight - $("#log").scrollTop - $("#log").clientHeight < 80;
    const next = bubble({ ...reply, text: reply.text + round });
    live.replaceWith(next);
    live = next;
    if (near) scrollLog();
  };
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, chat_id: chatId }) });
    if (!r.ok) throw new Error((await r.json()).error);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const e of lines.map((l) => JSON.parse(l))) {
        if (e.type === "text") round += e.text;
        if (e.type === "block" && (round || reply.text)) round += "\n\n";
        if (e.type === "restart") round = "";
        if (e.type === "tool") status.textContent = e.name === "build_app" ? "Writing the app. This can take a minute or two…" : "Working on it…";
        if (e.type === "changed") { reply.text += round; round = ""; status.textContent = "Thinking…"; await refresh(); }
        if (e.type === "error") error = e.message;
        if (e.type === "done") error = null;
        draw();
      }
    }
  } catch (e) {
    error = e instanceof TypeError ? "Foothold isn't running. Start it again with npm start." : e.message;
  }
  status.remove();
  sending = false;
  $("#send").disabled = false;
  await refresh().catch(() => {});
  if (error) {
    $("#log").append(h("p", { class: "error", role: "alert" }, error));
    if (!$("#msg").value) $("#msg").value = text; // nothing typed is lost
    scrollLog();
  }
}
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  if (sending) return;
  const t = $("#msg").value;
  $("#msg").value = "";
  send(t);
});
$("#msg").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#composer").requestSubmit(); }
});
// Pick up the new date after midnight or sleep.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || sending || document.querySelector("dialog")) return;
  const was = S?.today;
  refresh().then(() => { if (day === was) { day = S.today; render(); } }).catch(() => {});
});
refresh().catch((e) => $("#main").replaceChildren(h("p", { class: "card" }, e.message)));
