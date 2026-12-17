/* Todo board. Static front end; data lives in PocketBase at api.todo.ggglni.xyz. */
(() => {
  "use strict";

  const LOCAL = ["127.0.0.1", "localhost"].includes(location.hostname);
  const API = LOCAL ? location.origin : "https://api.todo.ggglni.xyz";
  const pb = new PocketBase(API);
  pb.autoCancellation(false);

  const $ = (id) => document.getElementById(id);
  const COLUMNS = [
    { key: "todo", name: "To start" },
    { key: "doing", name: "In progress" },
    { key: "done", name: "Done" },
  ];
  const PALETTE = ["#1f7a4d", "#d4631b", "#d81b55", "#1257e6", "#6c2bb3", "#0f7c86", "#9a5b13", "#6b7a12", "#b4237a", "#4a5878"];

  const state = {
    tasks: new Map(),     // id -> task
    updates: new Map(),   // id -> task_update
    group: pref("group", "status"),
    showDone: pref("showDone", "1") === "1",
    show: pref("show", "all"),   // all | personal | hercle
    label: "",
    search: "",
    openId: null,
  };

  // ---------- helpers ----------

  function pref(k, d) { try { return localStorage.getItem("todo." + k) ?? d; } catch { return d; } }
  function setPref(k, v) { try { localStorage.setItem("todo." + k, v); } catch { /* ignore */ } }

  function el(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "style") n.style.cssText = v;
      else if (k === "dataset") Object.assign(n.dataset, v);
      else if (k in n) n[k] = v;
      else n.setAttribute(k, v);
    }
    for (const c of kids) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
    return n;
  }

  const boardOf = (t) => (t.board === "hercle" ? "hercle" : "personal");
  const statusOf = (t) => { const p = t.progress || 0; return p >= 100 ? "done" : p > 0 ? "doing" : "todo"; };
  const day = (v) => (v ? String(v).slice(0, 10) : "");
  const toPb = (d) => (d ? d + " 00:00:00.000Z" : "");
  function today() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const dayDiff = (a, b) => Math.round((new Date(a + "T00:00:00") - new Date(b + "T00:00:00")) / 86400000);
  function fmtDay(d, forceYear = false) {
    const dt = new Date(d + "T00:00:00");
    const withYear = forceYear || d.slice(0, 4) !== today().slice(0, 4);
    return dt.toLocaleDateString("en-GB", withYear ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });
  }
  // Colours are handed out in the order labels first appeared (oldest task first), so a new
  // label takes the next free colour and never shifts the existing ones. The first labels keep
  // the colours they had when colours were still assigned alphabetically.
  const LEGACY_COLORS = [5, 4, 6, 0, 1, 2, 3];
  let labelColors = new Map();
  function labelColor(label) {
    if (!label) return "#56627a";
    return labelColors.get(label.trim().toLowerCase()) || "#56627a";
  }
  function errMsg(err) {
    if (err?.status === 0) return "Can't reach the server.";
    const data = err?.response?.data;
    const first = data && typeof data === "object" && Object.entries(data)[0];
    if (first) return `${first[0]}: ${first[1]?.message || "invalid"}`;
    return err?.response?.message || err?.message || "Something went wrong.";
  }
  function authFailed(err) {
    if (err?.status === 401) { pb.authStore.clear(); return true; }
    return false;
  }

  function updatesFor(taskId) {
    return [...state.updates.values()]
      .filter((u) => u.task === taskId)
      .sort((a, b) => (day(b.date) + b.created).localeCompare(day(a.date) + a.created));
  }

  // ---------- data ----------

  async function loadAll() {
    setSync("Loading…");
    try {
      const [tasks, updates] = await Promise.all([
        pb.collection("tasks").getFullList({ sort: "-updated" }),
        pb.collection("task_updates").getFullList({ sort: "-date" }),
      ]);
      state.tasks = new Map(tasks.map((t) => [t.id, t]));
      state.updates = new Map(updates.map((u) => [u.id, u]));
      setSync("Synced");
      render();
      if (state.openId) fillDrawer(true);
    } catch (err) {
      if (!authFailed(err)) setSync(errMsg(err), true);
    }
  }

  // Save responses and live events can arrive out of order; keep only the newest copy
  // of each record and never bring back one that was deleted.
  const deleted = new Set();
  function put(map, rec) {
    if (deleted.has(rec.id)) return false;
    const cur = map.get(rec.id);
    if (cur && cur.updated > rec.updated) return false;
    map.set(rec.id, rec);
    return true;
  }
  function drop(map, id) { deleted.add(id); map.delete(id); }

  const unsubs = [];
  async function subscribe() {
    if (unsubs.length) return;
    try {
      unsubs.push(await pb.collection("tasks").subscribe("*", (e) => {
        if (e.action === "delete") drop(state.tasks, e.record.id);
        else if (!put(state.tasks, e.record)) return;
        render();
        if (e.record.id === state.openId) {
          if (e.action === "delete") closeDrawer(); else fillDrawer(false);
        }
      }));
      unsubs.push(await pb.collection("task_updates").subscribe("*", (e) => {
        if (e.action === "delete") drop(state.updates, e.record.id);
        else if (!put(state.updates, e.record)) return;
        render();
        if (e.record.task === state.openId) renderUpdates();
      }));
      pb.realtime.onDisconnect = () => setSync("Offline – reconnecting…", true);
      unsubs.push(await pb.realtime.subscribe("PB_CONNECT", () => setSync("Synced")));
    } catch {
      setSync("Live updates unavailable", true);
    }
  }
  async function unsubscribeAll() {
    while (unsubs.length) { try { await unsubs.pop()(); } catch { /* ignore */ } }
  }

  function setSync(msg, bad = false) {
    $("sync").textContent = msg;
    $("sync").classList.toggle("off", bad);
  }

  async function saveTask(id, data) {
    setDrawerStatus("Saving…");
    try {
      const rec = await pb.collection("tasks").update(id, data);
      put(state.tasks, rec);
      render();
      setDrawerStatus("Saved");
      return rec;
    } catch (err) {
      if (!authFailed(err)) setDrawerStatus(errMsg(err), true);
      throw err;
    }
  }

  // ---------- board ----------

  function visibleTasks() {
    const q = state.search.trim().toLowerCase();
    return [...state.tasks.values()].filter((t) => {
      if (!state.showDone && statusOf(t) === "done") return false;
      if (state.show !== "all" && boardOf(t) !== state.show) return false;
      if (state.label && (t.label || "").trim().toLowerCase() !== state.label) return false;
      if (!q) return true;
      const hay = [t.title, t.label, t.next, t.notes, ...updatesFor(t.id).map((u) => u.body)].join(" ").toLowerCase();
      return q.split(/\s+/).every((w) => hay.includes(w));
    });
  }

  const STATUS_RANK = { doing: 0, todo: 1, done: 2 };
  function byDue(a, b) {
    const da = day(a.due) || "9999", db = day(b.due) || "9999";
    if (da !== db) return da < db ? -1 : 1;
    return a.updated < b.updated ? 1 : -1;
  }

  function render() {
    renderLabelOptions();
    const tasks = visibleTasks();
    const board = $("board");
    let columns;

    if (state.group === "status") {
      columns = COLUMNS
        .filter((c) => state.showDone || c.key !== "done")
        .map((c) => {
          const list = tasks.filter((t) => statusOf(t) === c.key);
          list.sort(c.key === "done" ? (a, b) => (a.updated < b.updated ? 1 : -1) : byDue);
          return { name: c.name, list };
        });
    } else {
      const groups = new Map();
      for (const t of tasks) {
        const key = (t.label || "").trim();
        const norm = key.toLowerCase();
        if (!groups.has(norm)) groups.set(norm, { name: key || "No label", list: [] });
        groups.get(norm).list.push(t);
      }
      columns = [...groups.entries()]
        .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
        .map(([, g]) => {
          g.list.sort((a, b) => (STATUS_RANK[statusOf(a)] - STATUS_RANK[statusOf(b)]) || byDue(a, b));
          return g;
        });
      if (!columns.length) columns = [{ name: "No tasks", list: [] }];
    }

    board.replaceChildren(...columns.map((c) => el("section", { class: "column" },
      el("div", { class: "column-head" }, el("h2", {}, c.name), el("span", { class: "n" }, c.list.length)),
      c.list.length ? el("div", { class: "cards" }, ...c.list.map(card)) : el("div", { class: "column-empty" }, "Nothing here"))));
  }

  function renderLabelOptions() {
    const labels = new Map();
    for (const t of state.tasks.values()) {
      const l = (t.label || "").trim();
      if (l && !labels.has(l.toLowerCase())) labels.set(l.toLowerCase(), l);
    }
    const sorted = [...labels.entries()].sort(([a], [b]) => a.localeCompare(b));
    const firstSeen = new Map();
    for (const t of state.tasks.values()) {
      const k = (t.label || "").trim().toLowerCase();
      if (k && (!firstSeen.has(k) || t.created < firstSeen.get(k))) firstSeen.set(k, t.created);
    }
    const byAge = [...firstSeen.keys()].sort((a, b) => firstSeen.get(a).localeCompare(firstSeen.get(b)) || a.localeCompare(b));
    const order = [...LEGACY_COLORS, ...PALETTE.keys()].filter((i, n, a) => a.indexOf(i) === n);
    labelColors = new Map(byAge.map((k, i) => [k, PALETTE[order[i % order.length]]]));
    const sel = $("label-filter");
    const cur = state.label;
    sel.replaceChildren(el("option", { value: "" }, "All labels"), ...sorted.map(([k, v]) => el("option", { value: k }, v)));
    if (cur && !labels.has(cur)) state.label = "";
    sel.value = state.label;
    $("label-options").replaceChildren(...sorted.map(([, v]) => el("option", { value: v })));
  }

  function dueText(t) {
    const d = day(t.due);
    if (!d) return { text: "No deadline", overdue: false };
    if (statusOf(t) === "done") return { text: "Due " + fmtDay(d), overdue: false };
    const diff = dayDiff(d, today());
    if (diff > 0) return { text: `${fmtDay(d, true)} · ${diff}d left`, overdue: false };
    if (diff === 0) return { text: `${fmtDay(d)} · due today`, overdue: true };
    return { text: `${fmtDay(d)} · ${-diff}d overdue`, overdue: true };
  }

  function card(t) {
    const color = labelColor(t.label);
    const p = Math.max(0, Math.min(100, t.progress || 0));
    const due = dueText(t);
    const last = updatesFor(t.id)[0];
    const hercle = boardOf(t) === "hercle";
    const node = el("article", { class: "card" + (hercle ? " hercle" : ""), tabIndex: 0, role: "button", style: `--c:${color}`, "aria-label": `Open ${t.title} (${hercle ? "Hercle" : "Personal"})` },
      t.label ? el("span", { class: "chip" }, t.label) : null,
      el("div", { class: "card-title" }, t.title),
      el("div", { class: "card-due" + (due.overdue ? " overdue" : "") }, due.text),
      el("div", { class: "bar-row" }, el("div", { class: "bar" }, el("span", { style: `width:${p}%` })), el("span", { class: "pct" }, p + "%")),
      t.next && statusOf(t) !== "done" ? el("div", { class: "card-next" }, el("b", {}, "Next: "), t.next) : null,
      last ? el("div", { class: "card-last" }, `${fmtDay(day(last.date))}: ${last.body}`) : null);
    node.addEventListener("click", () => openDrawer(t.id));
    node.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDrawer(t.id); } });
    return node;
  }

  // ---------- toolbar ----------

  $("search").addEventListener("input", (e) => { state.search = e.target.value; render(); });
  $("label-filter").addEventListener("change", (e) => { state.label = e.target.value; render(); });
  document.querySelectorAll(".toolbar [data-show]").forEach((b) => b.addEventListener("click", () => {
    state.show = b.dataset.show; setPref("show", state.show); syncToolbar(); render();
  }));
  document.querySelectorAll(".toolbar [data-group]").forEach((b) => b.addEventListener("click", () => {
    state.group = b.dataset.group; setPref("group", state.group); syncToolbar(); render();
  }));
  $("show-done").addEventListener("change", (e) => {
    state.showDone = e.target.checked; setPref("showDone", state.showDone ? "1" : "0"); render();
  });
  function syncToolbar() {
    document.querySelectorAll(".toolbar [data-group]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.group === state.group)));
    document.querySelectorAll(".toolbar [data-show]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.show === state.show)));
    $("show-done").checked = state.showDone;
  }

  $("new-task").addEventListener("click", async () => {
    $("new-task").disabled = true;
    try {
      const rec = await pb.collection("tasks").create({ title: "New task", board: state.show === "hercle" ? "hercle" : "personal", progress: 0 });
      state.tasks.set(rec.id, rec);
      render();
      openDrawer(rec.id);
      $("d-title").select();
    } catch (err) {
      if (!authFailed(err)) setSync(errMsg(err), true);
    } finally {
      $("new-task").disabled = false;
    }
  });

  // ---------- drawer ----------

  const drawer = $("drawer");
  let lastFocus = null;

  function openDrawer(id) {
    state.openId = id;
    lastFocus = document.activeElement;
    fillDrawer(true);
    $("u-body").value = "";
    $("u-date").value = today();
    disarmDelete();
    setDrawerStatus("");
    $("drawer-backdrop").hidden = false;
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    setTimeout(() => $("d-title").focus(), 50);
  }

  function closeDrawer() {
    if (!state.openId) return;
    // Blur first so a field being typed in fires its "change" (and saves) while the task is still open.
    if (drawer.contains(document.activeElement)) document.activeElement.blur();
    flushNotes();
    state.openId = null;
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
    $("drawer-backdrop").hidden = true;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  // Fill fields from the record. When refreshing after a live change, skip the field being typed in.
  function fillDrawer(all) {
    const t = state.tasks.get(state.openId);
    if (!t) return;
    const set = (id, v) => { if (all || document.activeElement !== $(id)) $(id).value = v; };
    set("d-title", t.title || "");
    set("d-label", t.label || "");
    set("d-due", day(t.due));
    set("d-next", t.next || "");
    showBoard(boardOf(t));
    set("d-notes", t.notes || "");
    showProgress(t.progress || 0);
    renderUpdates();
  }

  function showProgress(p) {
    $("d-progress").value = p;
    $("d-progress-num").textContent = p + "%";
    document.querySelectorAll("#d-quick button").forEach((b) => b.classList.toggle("on", Number(b.dataset.p) === Number(p)));
  }

  function setDrawerStatus(msg, err = false) {
    $("d-status").textContent = msg;
    $("d-status").classList.toggle("err", err);
  }

  function bindField(id, key, transform = (v) => v) {
    $(id).addEventListener("change", () => {
      const t = state.tasks.get(state.openId);
      if (!t) return;
      const v = transform($(id).value);
      if ((t[key] ?? "") === v) return;
      saveTask(t.id, { [key]: v }).catch(() => fillDrawer(true));
    });
  }
  bindField("d-label", "label", (v) => v.trim());
  bindField("d-due", "due", (v) => toPb(v));
  bindField("d-next", "next", (v) => v.trim());

  // Personal / Hercle switch
  function showBoard(b) {
    document.querySelectorAll(".board-switch button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.board === b)));
  }
  document.querySelectorAll(".board-switch button").forEach((x) => x.addEventListener("click", () => {
    const t = state.tasks.get(state.openId);
    if (!t) return;
    if (x.dataset.board === boardOf(t)) return;
    showBoard(x.dataset.board);
    saveTask(t.id, { board: x.dataset.board }).catch(() => fillDrawer(true));
  }));
  $("d-title").addEventListener("change", () => {
    const t = state.tasks.get(state.openId);
    const v = $("d-title").value.trim();
    if (!t) return;
    if (!v) { $("d-title").value = t.title; return; }
    if (v !== t.title) saveTask(t.id, { title: v }).catch(() => fillDrawer(true));
  });
  $("d-title").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("d-title").blur(); } });

  // Notes autosave while typing (debounced) and on close.
  let notesTimer = null;
  function flushNotes() {
    clearTimeout(notesTimer); notesTimer = null;
    const t = state.tasks.get(state.openId);
    if (t && $("d-notes").value !== (t.notes || "")) saveTask(t.id, { notes: $("d-notes").value }).catch(() => {});
  }
  $("d-notes").addEventListener("input", () => { clearTimeout(notesTimer); notesTimer = setTimeout(flushNotes, 800); });
  $("d-notes").addEventListener("blur", flushNotes);

  function saveProgress(p) {
    const t = state.tasks.get(state.openId);
    if (!t || (t.progress || 0) === p) return;
    saveTask(t.id, { progress: p }).catch(() => fillDrawer(true));
  }
  $("d-progress").addEventListener("input", (e) => showProgress(Number(e.target.value)));
  $("d-progress").addEventListener("change", (e) => saveProgress(Number(e.target.value)));
  document.querySelectorAll("#d-quick button").forEach((b) => b.addEventListener("click", () => {
    showProgress(Number(b.dataset.p)); saveProgress(Number(b.dataset.p));
  }));

  // Updates ("What I did")
  function renderUpdates() {
    const list = updatesFor(state.openId);
    $("d-updates").replaceChildren(...list.map((u) => {
      const del = el("button", { class: "u-del", type: "button", "aria-label": "Delete update" }, "×");
      del.addEventListener("click", async () => {
        if (!del.classList.contains("armed")) {
          del.classList.add("armed"); del.textContent = "Delete?";
          setTimeout(() => { del.classList.remove("armed"); del.textContent = "×"; }, 3000);
          return;
        }
        try { await pb.collection("task_updates").delete(u.id); drop(state.updates, u.id); renderUpdates(); render(); }
        catch (err) { if (!authFailed(err)) setDrawerStatus(errMsg(err), true); }
      });
      return el("li", {},
        el("span", { class: "u-date" }, fmtDay(day(u.date))),
        el("div", {}, el("span", { class: "u-body" }, u.body),
          typeof u.progress === "number" ? el("span", { class: "u-then" }, `Progress then: ${u.progress}%`) : null),
        del);
    }));
  }

  $("u-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = state.tasks.get(state.openId);
    const body = $("u-body").value.trim();
    if (!t || !body) { $("u-body").focus(); return; }
    const btn = e.submitter || $("u-form").querySelector("button");
    btn.disabled = true;
    try {
      const rec = await pb.collection("task_updates").create({
        task: t.id, body, date: toPb($("u-date").value || today()), progress: Number($("d-progress").value) || 0,
      });
      state.updates.set(rec.id, rec);
      $("u-body").value = "";
      $("u-date").value = today();
      renderUpdates(); render();
      setDrawerStatus("Update added");
    } catch (err) {
      if (!authFailed(err)) setDrawerStatus(errMsg(err), true);
    } finally {
      btn.disabled = false;
    }
  });
  $("u-body").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $("u-form").requestSubmit(); }
  });

  // Two-step delete, no browser popup.
  let deleteArmed = false, deleteTimer = null;
  function disarmDelete() { deleteArmed = false; clearTimeout(deleteTimer); $("d-delete").textContent = "Delete task"; }
  $("d-delete").addEventListener("click", async () => {
    const t = state.tasks.get(state.openId);
    if (!t) return;
    if (!deleteArmed) {
      deleteArmed = true; $("d-delete").textContent = "Click again to delete";
      deleteTimer = setTimeout(disarmDelete, 4000);
      return;
    }
    try {
      await pb.collection("tasks").delete(t.id);
      for (const u of updatesFor(t.id)) drop(state.updates, u.id);
      drop(state.tasks, t.id);
      closeDrawer(); render();
    } catch (err) {
      if (!authFailed(err)) setDrawerStatus(errMsg(err), true);
    }
  });

  $("d-close").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && state.openId) closeDrawer(); });

  // ---------- auth ----------

  function showLogin() {
    $("app-view").hidden = true;
    $("login-view").hidden = false;
    $("login-email").focus();
  }
  async function showApp() {
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    syncToolbar();
    await loadAll();
    subscribe();
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter || $("login-form").querySelector("button");
    btn.disabled = true;
    $("login-error").hidden = true;
    try {
      await pb.collection("users").authWithPassword($("login-email").value.trim(), $("login-password").value);
      $("login-password").value = "";
    } catch (err) {
      $("login-error").textContent = err?.status === 400 ? "Wrong email or password." : errMsg(err);
      $("login-error").hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
  // Stop live updates while still logged in, then log out.
  $("logout").addEventListener("click", async () => { await unsubscribeAll(); pb.authStore.clear(); });

  pb.authStore.onChange(async (token) => {
    if (token && pb.authStore.record?.collectionName === "users") {
      if ($("app-view").hidden) await showApp();
    } else {
      await unsubscribeAll();
      closeDrawer();
      state.tasks.clear(); state.updates.clear();
      showLogin();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && pb.authStore.isValid && !$("app-view").hidden) loadAll();
  });

  (async () => {
    if (pb.authStore.isValid && pb.authStore.record?.collectionName === "users") {
      try { await pb.collection("users").authRefresh(); return; }
      catch (err) {
        // Only a rejected session logs you out. No signal or a server hiccup keeps you logged in.
        if (err?.status === 401 || err?.status === 403 || err?.status === 404) { pb.authStore.clear(); }
        else { await showApp(); return; }
      }
    }
    showLogin();
  })();
})();
