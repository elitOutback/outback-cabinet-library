import { api, channel, sessionToken, setSessionToken } from "./api.js";
import { connectOnshape, readContext } from "./onshape.js";
import { extractSelection } from "./selection.js";
import { folderTree, resolveBrowse } from "./folders.js";

const ctx = readContext();
const state = {
  user: null,
  canEdit: false,
  tab: "browse",
  library: null,
  browsePicks: loadPicks(),
  query: "",
  cabinets: [],
  sourceMicroversion: "",
  chosen: {},
  saveOptions: {},
  category: "Cabinets",
  folder: "",
  vertex: null,
  plane: null,
  picking: null,
  callsNote: "",
  error: "",
  toolsPrompt: null,
};

const app = document.querySelector("#app");
const userSlot = document.querySelector("#user-slot");
const banner = document.querySelector("#banner");

if (channel() === "test") {
  banner.hidden = false;
  banner.textContent = "TEST panel. Inserts and saves still write to Onshape. Presets go in the presets document.";
}

document.querySelectorAll(".tabs button").forEach((button) => {
  button.addEventListener("click", () => {
    state.tab = button.dataset.tab;
    document.querySelectorAll(".tabs button").forEach((item) => item.classList.toggle("active", item === button));
    render();
  });
});

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (event.data?.type === "outback-session" && event.data.sessionToken) {
    setSessionToken(event.data.sessionToken);
    loadSession();
  }
});

const bridge = connectOnshape(ctx, (message) => {
  const selection = extractSelection(message);
  if (selection === "cleared") {
    state.vertex = null;
    state.plane = null;
  } else if (selection && state.picking) {
    const pending = state.picking;
    if (!selection.entityType || pending.accepts.includes(selection.entityType)) {
      state.picking = null;
      pending.resolve(selection);
    }
  } else if (selection?.entityType === "VERTEX") {
    state.vertex = selection;
  } else if (selection?.entityType === "FACE") {
    state.plane = selection;
  }
  renderPicks();
});

function loadPicks() {
  try {
    const saved = JSON.parse(localStorage.getItem("outback-browse-picks") || "[]");
    return Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function savePicks() {
  try {
    localStorage.setItem("outback-browse-picks", JSON.stringify(state.browsePicks));
  } catch {
    // private mode
  }
}

async function loadSession() {
  if (!sessionToken()) {
    state.user = null;
    render();
    return;
  }
  try {
    const payload = await api.session();
    state.user = payload.user;
    state.canEdit = payload.canEdit;
    render();
  } catch (error) {
    if (error.status === 401) setSessionToken("");
    state.user = null;
    state.error = error.message;
    render();
  }
}

async function signIn() {
  const { authorizeUrl } = await api.startSignIn(location.href, ctx);
  const popup = window.open(authorizeUrl, "outback-onshape-signin", "width=520,height=720");
  if (!popup) throw new Error("Allow pop-ups for this panel, then sign in again.");
}

function target() {
  return {
    documentId: ctx.documentId,
    workspaceId: ctx.workspaceId,
    elementId: ctx.elementId,
  };
}

function callsLine(count) {
  const n = Number(count);
  if (!Number.isFinite(n)) return "";
  return `used ${n} Onshape call${n === 1 ? "" : "s"}`;
}

function note(text, kind = "note") {
  const node = document.createElement("div");
  node.className = kind;
  node.textContent = text;
  return node;
}

function thumb(svg) {
  const frame = document.createElement("div");
  frame.className = "thumb";
  const text = String(svg || "");
  if (text.trim().startsWith("<svg") && !/<script/i.test(text)) {
    const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
    const node = parsed.documentElement;
    if (node && node.tagName.toLowerCase() === "svg") {
      frame.append(document.importNode(node, true));
      return frame;
    }
  }
  frame.classList.add("placeholder");
  frame.textContent = "No picture";
  return frame;
}

function badge(status) {
  const node = document.createElement("span");
  node.className = `badge ${status || "ready"}`;
  const words = {
    ready: "Ready",
    "needs-version": "Needs publish",
    "stale-tools": "Older tools",
    problem: "Problem",
  };
  node.textContent = words[status] || status || "Ready";
  return node;
}

function render() {
  userSlot.replaceChildren();
  if (state.user) {
    const box = document.createElement("div");
    box.className = "user";
    const name = document.createElement("strong");
    name.textContent = state.user.name || state.user.email || "Signed in";
    const role = document.createElement("span");
    role.textContent = state.canEdit ? "Can save presets" : "Can browse and insert";
    const out = document.createElement("button");
    out.className = "tiny";
    out.textContent = "Sign out";
    out.addEventListener("click", async () => {
      await api.signOut().catch(() => {});
      setSessionToken("");
      state.user = null;
      state.library = null;
      render();
    });
    box.append(name, role, out);
    userSlot.append(box);
  } else {
    const button = document.createElement("button");
    button.textContent = "Sign in";
    button.addEventListener("click", () => signIn().catch((error) => { state.error = error.message; render(); }));
    userSlot.append(button);
  }

  app.replaceChildren();
  if (!window.OUTBACK_CONFIG?.supabaseUrl) {
    app.append(note("This copy of the panel has no Supabase config yet."));
    return;
  }
  if (!state.user) {
    app.append(note("Sign in with your Onshape account. Browsing presets does not call Onshape."));
    if (state.error) app.append(note(state.error, "error"));
    return;
  }
  if (state.callsNote) app.append(note(state.callsNote));
  if (state.error) app.append(note(state.error, "error"));
  if (state.tab === "save") renderSave();
  else renderBrowse();
}

function renderPicks() {
  document.querySelectorAll("[data-pick-status]").forEach((node) => {
    const bits = [];
    if (state.vertex) bits.push("Point picked");
    if (state.plane) bits.push("Plane picked");
    node.textContent = bits.length ? bits.join(". ") + "." : "No point picked yet. Click a corner in the model, or leave it blank.";
  });
}

function renderBrowse() {
  const controls = document.createElement("div");
  controls.className = "row";
  const search = document.createElement("input");
  search.placeholder = "Search presets";
  search.value = state.query;
  search.addEventListener("input", () => {
    state.query = search.value;
    drawCards();
  });
  const refresh = document.createElement("button");
  refresh.className = "secondary";
  refresh.textContent = state.library ? "Refresh" : "Load library";
  refresh.addEventListener("click", () => loadLibrary(refresh));
  controls.append(search, refresh);
  if (state.canEdit) {
    const update = document.createElement("button");
    update.className = "secondary";
    update.textContent = "Update presets";
    update.addEventListener("click", () => updatePresets(update));
    const rebuild = document.createElement("button");
    rebuild.className = "secondary";
    rebuild.textContent = "Rebuild presets";
    rebuild.title = "Rebuild every preset with the current tools, even when they already match (after a panel fix)";
    rebuild.addEventListener("click", () => updatePresets(rebuild, { force: true }));
    controls.append(update, rebuild);
  }
  const pickers = document.createElement("div");
  pickers.id = "folder-pickers";
  pickers.className = "folder-pickers";
  const cards = document.createElement("div");
  cards.id = "cards";
  app.append(controls);
  if (state.canEdit && state.toolsPrompt) app.append(toolsPromptBox());
  app.append(pickers, cards);
  if (!state.library) {
    loadLibrary(refresh);
    return;
  }
  drawPickers();
  drawCards();
}

async function loadLibrary(button) {
  if (button) button.disabled = true;
  try {
    state.library = await api.library();
    state.error = "";
    state.callsNote = callsLine(state.library.calls);
    if (state.canEdit) {
      // only ask: the presets are rebuilt when someone presses Update presets (it writes to the presets document)
      const check = await api.regenerate({ check: true }).catch(() => null);
      state.toolsPrompt = check?.newer ? { toolsVersion: check.toolsVersion, count: check.count } : null;
    }
  } catch (error) {
    state.error = error.message;
  } finally {
    if (button) button.disabled = false;
    render();
  }
}

function toolsPromptBox() {
  const box = document.createElement("div");
  box.className = "note tools-prompt";
  const text = document.createElement("div");
  const n = state.toolsPrompt.count;
  text.textContent = `Tools are newer (${state.toolsPrompt.toolsVersion}) – update presets? ${n} preset${n === 1 ? "" : "s"} still on older tools.`;
  const row = document.createElement("div");
  row.className = "row";
  const yes = document.createElement("button");
  yes.textContent = "Update presets";
  yes.addEventListener("click", () => updatePresets(yes));
  const no = document.createElement("button");
  no.className = "secondary";
  no.textContent = "Not now";
  no.addEventListener("click", () => {
    state.toolsPrompt = null;
    render();
  });
  row.append(yes, no);
  box.append(text, row);
  return box;
}

async function revertPreset(cabinet, button) {
  button.disabled = true;
  try {
    const result = await api.revert({ presetId: cabinet.id });
    state.callsNote = result.message || "Back on the earlier version.";
    state.error = "";
    state.library = await api.library();
  } catch (error) {
    state.error = error.message;
  } finally {
    button.disabled = false;
    render();
  }
}

async function updatePresets(button, { force = false } = {}) {
  if (force && !confirm("Rebuild every preset with the current tools, even ones already on them? This writes the presets document (about 3 to 5 Onshape calls).")) return;
  button.disabled = true;
  state.callsNote = force ? "Rebuilding presets…" : "Updating presets…";
  state.toolsPrompt = null;
  render();
  try {
    const result = await api.regenerate(force ? { force: true } : {});
    state.callsNote = `${result.message || "Presets checked."} ${callsLine(result.calls)}`;
    state.error = (result.warnings || []).join(" ");
    state.library = await api.library();
  } catch (error) {
    state.error = error.message;
    state.callsNote = callsLine(error.payload?.calls);
  } finally {
    button.disabled = false;
    render();
  }
}

function drawPickers() {
  const host = document.querySelector("#folder-pickers");
  if (!host || !state.library) return;
  host.replaceChildren();
  const view = resolveBrowse(folderTree(state.library.categories || []), state.browsePicks);
  state.browsePicks = view.picks;
  view.levels.forEach((level, depth) => {
    const select = document.createElement("select");
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = depth === 0 ? "All folders" : "Choose";
    select.append(blank);
    for (const choice of level.choices) {
      const option = document.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      if (choice.value === level.value) option.selected = true;
      select.append(option);
    }
    select.addEventListener("change", () => {
      const next = state.browsePicks.slice(0, depth);
      if (select.value) next.push(select.value);
      state.browsePicks = next;
      savePicks();
      drawPickers();
      drawCards();
    });
    host.append(select);
  });
}

function visibleCabinets() {
  const view = resolveBrowse(folderTree(state.library?.categories || []), state.browsePicks);
  const pool = view.tab ? view.tab.cabinets : (state.library?.categories || []).flatMap((category) => category.cabinets || []);
  const query = state.query.trim().toLowerCase();
  if (!query) return pool;
  return pool.filter((cabinet) => `${cabinet.name} ${cabinet.sizeLabel}`.toLowerCase().includes(query));
}

function drawCards() {
  const host = document.querySelector("#cards");
  if (!host) return;
  host.replaceChildren();
  const cabinets = visibleCabinets();
  if (!cabinets.length) {
    host.append(note("No presets yet. Open a Part Studio and use Save."));
    return;
  }
  for (const cabinet of cabinets) host.append(card(cabinet));
}

function card(cabinet) {
  const node = document.createElement("article");
  node.className = "card";
  node.append(thumb(cabinet.thumbnailSvg));
  const body = document.createElement("div");
  body.className = "body";
  const title = document.createElement("h2");
  title.textContent = cabinet.name;
  const size = document.createElement("div");
  size.className = "size";
  size.textContent = cabinet.sizeLabel || "";
  const row = document.createElement("div");
  row.className = "meta";
  row.append(badge(cabinet.status));
  body.append(title, size, row);
  for (const line of cabinet.groupNotes || []) body.append(note(line));
  if (cabinet.status === "needs-version" && state.canEdit) {
    const publish = document.createElement("button");
    publish.textContent = "Publish";
    publish.addEventListener("click", () => publishPreset(publish));
    body.append(publish);
  }
  if (cabinet.hasFallback && state.canEdit) {
    const back = document.createElement("button");
    back.className = "secondary";
    back.textContent = "Use previous version";
    back.title = cabinet.fallbackAt ? `Go back to the version kept on ${String(cabinet.fallbackAt).slice(0, 10)} (no Onshape call)` : "Go back to the earlier version (no Onshape call)";
    back.addEventListener("click", () => revertPreset(cabinet, back));
    body.append(back);
  }
  body.append(insertForm(cabinet));
  node.append(body);
  return node;
}

function insertForm(cabinet) {
  const form = document.createElement("div");
  form.className = "insert-form";
  const pick = document.createElement("div");
  pick.dataset.pickStatus = "1";
  pick.className = "note";
  const turn = check("Turn 90°");
  const mirror = check("Mirror");
  const own = check("Own sizes");
  const room = document.createElement("input");
  room.placeholder = (cabinet.rooms || []).length ? `Room (${cabinet.rooms.join(", ")})` : "Room (found by name)";
  const actions = document.createElement("div");
  actions.className = "row";
  const point = document.createElement("button");
  point.type = "button";
  point.className = "secondary";
  point.textContent = "Pick point";
  point.addEventListener("click", async () => {
    const selection = await pickOne(["VERTEX"]);
    if (selection) state.vertex = selection;
    renderPicks();
  });
  const plane = document.createElement("button");
  plane.type = "button";
  plane.className = "secondary";
  plane.textContent = "Pick plane";
  plane.addEventListener("click", async () => {
    const selection = await pickOne(["FACE"]);
    if (selection) state.plane = selection;
    renderPicks();
  });
  const insert = document.createElement("button");
  insert.type = "button";
  insert.textContent = "Insert";
  const why = document.createElement("button");
  why.type = "button";
  why.className = "secondary";
  why.textContent = "Why?";
  why.hidden = true;
  const status = document.createElement("div");
  status.className = "status note";
  insert.addEventListener("click", async () => {
    insert.disabled = true;
    status.className = "status note";
    status.textContent = "Inserting…";
    try {
      const result = await api.insert({
        presetId: cabinet.id,
        target: target(),
        workspaceOrVersion: ctx.workspaceOrVersion,
        pointId: state.vertex?.id || "",
        planeId: state.plane?.id || "",
        turn: turn.input.checked,
        mirror: mirror.input.checked,
        ownSizes: own.input.checked,
        room: room.value,
        requestId: `${cabinet.id}-${Date.now()}`,
      });
      status.className = `status ${result.level || "ok"}`;
      status.textContent = `${result.message} ${callsLine(result.calls)}`;
      state.callsNote = callsLine(result.calls);
      if (result.featureId && (result.status === "ERROR" || result.status === "WARNING")) {
        why.hidden = false;
        why.onclick = () => explain(cabinet, result.featureId, why, status);
      }
    } catch (error) {
      status.className = "status error";
      status.textContent = `${error.message} ${callsLine(error.payload?.calls)}`;
    } finally {
      insert.disabled = false;
    }
  });
  actions.append(point, plane, insert, why);
  form.append(pick, turn.row, mirror.row, own.row, room, actions, status);
  renderPicks();
  return form;
}

function check(text) {
  const row = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  const span = document.createElement("span");
  span.textContent = text;
  row.append(input, span);
  return { row, input };
}

function pickOne(types) {
  if (bridge.requestVertex) {
    return new Promise((resolve) => {
      state.picking = { accepts: types, resolve };
      bridge.requestVertex(types);
      window.setTimeout(() => {
        if (state.picking?.resolve === resolve) {
          state.picking = null;
          resolve(null);
        }
      }, 60000);
    });
  }
  return Promise.resolve(null);
}

async function explain(cabinet, featureId, button, status) {
  button.disabled = true;
  try {
    const result = await api.why({ presetId: cabinet.id, featureId, target: target() });
    status.className = "status note";
    status.textContent = `${result.message} ${callsLine(result.calls)}`;
    state.callsNote = callsLine(result.calls);
  } catch (error) {
    status.className = "status error";
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function publishPreset(button) {
  button.disabled = true;
  try {
    const result = await api.publish();
    state.callsNote = `${result.message || "Published."} ${callsLine(result.calls)}`;
    state.library = await api.library();
  } catch (error) {
    state.error = error.message;
  } finally {
    render();
  }
}

function renderSave() {
  if (!state.canEdit) {
    app.append(note("You can browse and insert. Saving presets is limited to people on the shop list."));
    return;
  }
  if (!ctx.documentId || ctx.workspaceOrVersion === "v") {
    app.append(note("Open a Part Studio workspace, then load the cabinets in it."));
    return;
  }
  const load = document.createElement("button");
  load.textContent = state.cabinets.length ? "Reload cabinets" : "Load cabinets";
  load.addEventListener("click", () => loadCabinets(load));
  app.append(load);
  if (!state.cabinets.length) return;
  const list = document.createElement("div");
  list.className = "check-list";
  for (const cabinet of state.cabinets) {
    const row = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(state.chosen[cabinet.id]);
    input.addEventListener("change", () => {
      state.chosen[cabinet.id] = input.checked ? (state.chosen[cabinet.id] || cabinet.name) : "";
      render();
    });
    const span = document.createElement("span");
    span.textContent = cabinet.label;
    row.append(input, span);
    list.append(row);
    for (const line of cabinet.notes || []) list.append(note(line));
  }
  app.append(list);
  const names = document.createElement("div");
  names.className = "insert-form";
  for (const cabinet of state.cabinets) {
    if (!state.chosen[cabinet.id]) continue;
    const box = document.createElement("div");
    box.className = "save-card";
    const input = document.createElement("input");
    input.value = state.chosen[cabinet.id] === true ? cabinet.name : state.chosen[cabinet.id];
    input.addEventListener("input", () => { state.chosen[cabinet.id] = input.value; });
    const lab = document.createElement("label");
    lab.textContent = `Name for ${cabinet.name}`;
    lab.append(input);
    box.append(lab);

    if (!state.saveOptions[cabinet.id]) {
      state.saveOptions[cabinet.id] = {
        exposedKeys: new Set((cabinet.inputs || []).filter((i) => i.exposed).map((i) => i.key)),
        dynamicExpressions: Object.fromEntries((cabinet.suppressions || []).filter((s) => s.dynamicSuppression).map((s) => [s.fid, s.dynamicSuppression])),
        excludeFids: new Set(),
      };
    }
    const opt = state.saveOptions[cabinet.id];
    const inputs = cabinet.inputs || [];
    const supps = cabinet.suppressions || [];
    if (inputs.length || supps.length) {
      const det = document.createElement("details");
      det.className = "save-options";
      const sum = document.createElement("summary");
      sum.textContent = `Adjustable inputs & suppressions (${opt.exposedKeys.size} adjustable${supps.length ? `, ${supps.length} suppressed` : ""})`;
      det.append(sum);

      if (supps.length) {
        const sg = document.createElement("div");
        sg.className = "opt-group";
        const st = document.createElement("div");
        st.className = "opt-group-title";
        st.textContent = "Suppressed & Dynamic Suppression";
        sg.append(st);
        for (const s of supps) {
          const sr = document.createElement("div");
          sr.className = "supp-row";
          const head = document.createElement("label");
          head.className = "inline-check";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = !opt.excludeFids.has(s.fid);
          cb.addEventListener("change", () => {
            if (cb.checked) opt.excludeFids.delete(s.fid);
            else opt.excludeFids.add(s.fid);
          });
          const sp = document.createElement("span");
          sp.textContent = s.dynamicSuppression
            ? `${s.featureName} — dynamic suppression (Auto / On / Off on preset)`
            : `${s.featureName} — keep in preset (default OFF)`;
          head.append(cb, sp);
          sr.append(head);
          if (s.dynamicSuppression) {
            const ex = document.createElement("input");
            ex.type = "text";
            ex.value = opt.dynamicExpressions[s.fid] ?? s.dynamicSuppression;
            ex.placeholder = "Dynamic suppression expression";
            ex.addEventListener("input", () => { opt.dynamicExpressions[s.fid] = ex.value; });
            sr.append(ex);
          }
          sg.append(sr);
        }
        det.append(sg);
      }

      if (inputs.length) {
        const ig = document.createElement("div");
        ig.className = "opt-group";
        const it = document.createElement("div");
        it.className = "opt-group-title";
        it.textContent = "Make adjustable on the preset dialog";
        ig.append(it);
        for (const item of inputs) {
          const r = document.createElement("label");
          r.className = "opt-row";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = opt.exposedKeys.has(item.key);
          cb.addEventListener("change", () => {
            if (cb.checked) opt.exposedKeys.add(item.key);
            else opt.exposedKeys.delete(item.key);
            sum.textContent = `Adjustable inputs & suppressions (${opt.exposedKeys.size} adjustable${supps.length ? `, ${supps.length} suppressed` : ""})`;
          });
          const text = document.createElement("span");
          text.innerHTML = `<strong>${item.featureName}</strong> — ${item.label} <span class="opt-val">(${item.value})</span>`;
          r.append(cb, text);
          ig.append(r);
        }
        det.append(ig);
      }
      box.append(det);
    }
    names.append(box);
  }
  const category = document.createElement("input");
  category.placeholder = "Category";
  category.value = state.category;
  category.addEventListener("input", () => { state.category = category.value; });
  const folder = document.createElement("input");
  folder.placeholder = "Folder, such as Trailer / Main";
  folder.value = state.folder;
  folder.addEventListener("input", () => { state.folder = folder.value; });
  const save = document.createElement("button");
  save.textContent = "Save";
  const status = document.createElement("div");
  status.className = "status note";
  save.addEventListener("click", () => saveChosen(save, status));
  app.append(names, category, folder, save, status);
}

async function loadCabinets(button) {
  button.disabled = true;
  try {
    const result = await api.save({ source: target(), cabinetIds: [] });
    state.cabinets = result.cabinets || [];
    state.sourceMicroversion = result.sourceMicroversion || "";
    state.callsNote = callsLine(result.calls);
    state.error = (result.warnings || []).join(" ");
  } catch (error) {
    state.error = error.message;
    state.callsNote = callsLine(error.payload?.calls);
  } finally {
    render();
  }
}

async function saveChosen(button, status) {
  const ids = Object.entries(state.chosen).filter(([, name]) => name).map(([id]) => id);
  if (!ids.length) {
    status.textContent = "Tick at least one cabinet.";
    return;
  }
  button.disabled = true;
  status.textContent = "Saving…";
  const names = {};
  for (const id of ids) names[id] = state.chosen[id];
  try {
    const options = {};
    for (const id of ids) {
      const o = state.saveOptions[id];
      if (!o) continue;
      options[id] = {
        exposedKeys: Array.from(o.exposedKeys || []),
        dynamicExpressions: o.dynamicExpressions || {},
        excludeFids: Array.from(o.excludeFids || []),
      };
    }
    const result = await api.save({
      source: target(),
      cabinetIds: ids,
      names,
      options,
      category: state.category || "Cabinets",
      folderPath: state.folder.split("/").map((part) => part.trim()).filter(Boolean),
      sourceMicroversion: state.sourceMicroversion,
    });
    const warnings = (result.warnings || []).join(" ");
    status.className = result.status === "needs-version" ? "status warn" : "status ok";
    status.textContent = `${result.message || "Saved."} ${warnings} ${callsLine(result.calls)}`.replace(/\s+/g, " ").trim();
    state.callsNote = callsLine(result.calls);
    state.library = null;
  } catch (error) {
    status.className = "status error";
    status.textContent = `${error.message} ${callsLine(error.payload?.calls)}`;
  } finally {
    button.disabled = false;
  }
}

loadSession();
