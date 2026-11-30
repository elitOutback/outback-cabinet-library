import { api, channel, sessionToken, setSessionToken } from "./api.js";
import { connectOnshape, readContext } from "./onshape.js";
import { extractSelection } from "./selection.js";
import { folderTree, resolveBrowse, tabsUnder } from "./folders.js";

const SETTINGS_KEY = "outback.settings";

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function libraryDocumentId() {
  const saved = String(readSettings().libraryDocumentId || "").trim();
  if (/^[0-9a-f]{24}$/i.test(saved)) return saved;
  return window.OUTBACK_CONFIG?.libraryDocumentId || "ffb2d7d79c6f1acfbfdcffac";
}

const ctx = readContext();
const state = {
  user: null,
  canEdit: false,
  tab: "browse",
  library: null,
  browsePicks: loadPicks(),
  savePicks: loadPicks("outback-save-picks"),
  savePick: null,
  query: "",
  job: null,
  picking: null,
  vertex: null,
  busy: false,
  lastMessage: "",
};

const app = document.querySelector("#app");
const userSlot = document.querySelector("#user-slot");
const banner = document.querySelector("#banner");

if (channel() === "test") {
  banner.hidden = false;
  banner.textContent = "TEST panel. Inserts still write to the Part Studio you have open. Saves only go into library tabs whose names start with TEST.";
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
  state.lastMessage = describeMessage(message);
  const selection = extractSelection(message);
  if (selection === "cleared") {
    state.vertex = null;
    state.savePick = null;
  } else if (selection) {
    const type = selection.entityType;
    // Insert needs a point. Save's mate connectors also take a sketch line (its midpoint) or arc (its center).
    if (type && type !== "VERTEX") state.vertex = null;
    else state.vertex = selection;
    state.savePick = !type || type === "VERTEX" || type === "EDGE" ? selection : null;
    if (state.picking && (!type || state.picking.accepts.includes(type))) {
      const pending = state.picking;
      state.picking = null;
      pending.resolve(selection.id);
    }
  }
  updatePickStatus();
});

function describeMessage(message) {
  const name = message?.messageName || "message";
  const keys = Object.keys(message || {}).filter((key) => key !== "messageName").slice(0, 6).join(", ");
  return `${name}${keys ? ` (${keys})` : ""}`;
}

/** Live line on every open insert form: is a point picked in Onshape right now? */
function updatePickStatus() {
  document.querySelectorAll("[data-pick-status]").forEach((node) => {
    node.textContent = state.vertex
      ? "A point is picked in the model. Insert at picked point puts the chosen insert point there."
      : "No point picked yet. Click a corner (vertex) in the model, or use Insert at origin.";
    node.className = state.vertex ? "ok" : "note";
  });
  document.querySelectorAll("[data-last-message]").forEach((node) => {
    node.textContent = state.lastMessage ? `Last message from Onshape: ${state.lastMessage}` : "No message from Onshape yet.";
  });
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

function settingsBlock() {
  const details = document.createElement("details");
  details.className = "note";
  const summary = document.createElement("summary");
  summary.textContent = "Library document";
  const input = document.createElement("input");
  input.value = libraryDocumentId();
  input.addEventListener("change", () => {
    const value = input.value.trim();
    if (!/^[0-9a-f]{24}$/i.test(value)) {
      input.value = libraryDocumentId();
      return;
    }
    writeSettings({ libraryDocumentId: value });
    state.library = null;
    render();
  });
  details.append(summary, input);
  return details;
}

function render() {
  userSlot.innerHTML = "";
  if (state.user) {
    const box = document.createElement("div");
    box.className = "user";
    box.innerHTML = `<strong></strong><span></span>`;
    box.querySelector("strong").textContent = state.user.name || state.user.email || "Signed in";
    box.querySelector("span").textContent = state.canEdit ? "Can save to the library" : "Can browse and insert";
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
    box.append(out);
    userSlot.append(box);
  } else {
    const button = document.createElement("button");
    button.textContent = "Sign in";
    button.addEventListener("click", () => signIn().catch((error) => showError(error.message)));
    userSlot.append(button);
  }

  app.innerHTML = "";
  app.append(settingsBlock());
  if (!window.OUTBACK_CONFIG?.supabaseUrl) {
    app.append(note("This copy of the panel has no Supabase config yet. Bubba's GitHub Actions secrets write it when the site is deployed."));
    return;
  }
  if (!state.user) {
    app.append(note("Sign in with your own Onshape account. The panel reads and writes the shared CABINET LIBRARY document as you."));
    if (state.error) app.append(errorBox(state.error));
    return;
  }
  if (state.tab === "save") renderSave();
  else renderBrowse();
}

function loadPicks(key = "outback-browse-picks") {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function savePicks(key = "outback-browse-picks", picks = state.browsePicks) {
  try {
    localStorage.setItem(key, JSON.stringify(picks));
  } catch {
    // private mode: just don't remember
  }
}

function renderBrowse() {
  const pickers = document.createElement("div");
  pickers.id = "folder-pickers";
  pickers.className = "folder-pickers";
  const controls = document.createElement("div");
  controls.className = "row";
  const search = document.createElement("input");
  search.placeholder = "Search cabinets";
  search.value = state.query;
  search.addEventListener("input", () => {
    state.query = search.value;
    drawCards();
  });
  controls.append(search);
  const refresh = document.createElement("button");
  refresh.className = "secondary";
  refresh.textContent = state.library ? "Refresh library" : "Load library";
  refresh.addEventListener("click", () => loadLibrary(true, refresh));
  controls.append(refresh);
  app.append(pickers, controls);
  if (ctx.documentId && ctx.workspaceOrVersion !== "v") app.append(buildBox());
  if (state.canEdit && state.library) app.append(updateToolsBox());
  const cards = document.createElement("div");
  cards.id = "cards";
  app.append(cards);
  if (!state.library) {
    loadLibrary(false, refresh);
    return;
  }
  drawPickers();
  drawCards();
}

/** Where Browse is pointed now: the picked tab, or the folder still waiting for a pick. */
function browseView() {
  const view = resolveBrowse(folderTree(state.library?.categories || []), state.browsePicks);
  state.browsePicks = view.picks;
  return view;
}

/** One dropdown per folder level; a new one appears under each folder you pick. */
function drawPickers() {
  const host = document.querySelector("#folder-pickers");
  if (!host || !state.library) return;
  const view = folderPickers(host, state.browsePicks, (picks) => {
    state.browsePicks = picks;
    savePicks();
    drawPickers();
    drawCards();
  });
  state.browsePicks = view.picks;
}

/**
 * Draw the folder dropdowns into host for the saved picks; onPick(newPicks) runs on a change.
 * Returns the resolved view ({ tab, folder, picks }).
 */
function folderPickers(host, picks, onPick) {
  host.innerHTML = "";
  const view = resolveBrowse(folderTree(state.library?.categories || []), picks);
  view.levels.forEach((level, depth) => {
    const select = document.createElement("select");
    select.dataset.level = String(depth);
    if (!level.value) {
      const blank = document.createElement("option");
      blank.value = "";
      blank.textContent = depth === 0 ? "Pick a folder" : `Pick in ${level.node.name}`;
      select.append(blank);
    }
    for (const choice of level.choices) {
      const option = document.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      select.append(option);
    }
    select.value = level.value;
    select.addEventListener("change", () => onPick([...view.picks.slice(0, depth), select.value].filter(Boolean)));
    if (depth) select.style.marginLeft = `${Math.min(depth, 4) * 12}px`;
    host.append(select);
  });
  return view;
}

/** The tabs whose cabinets show: the picked tab; when searching, every tab in the picked folder. */
function shownCategories() {
  const view = browseView();
  if (view.tab) return [view.tab];
  if (state.query.trim()) return view.folder ? tabsUnder(view.folder) : state.library?.categories || [];
  return [];
}

function drawCards() {
  const cards = document.querySelector("#cards");
  if (!cards || !state.library) return;
  cards.innerHTML = "";
  const categories = shownCategories();
  if (!state.library.categories.length) {
    cards.append(note("No category tabs were found. Part Studio tabs in CABINET LIBRARY become categories."));
    return;
  }
  if (!categories.length) {
    const view = browseView();
    cards.append(note(view.folder && view.folder.name ? `Pick a tab in ${view.folder.name} to see its cabinets.` : "Pick a folder to see its cabinets."));
    return;
  }
  const query = state.query.trim().toLowerCase();
  let shown = 0;
  for (const category of categories) {
    const cabinets = category.cabinets.filter((cabinet) => !query || cabinet.name.toLowerCase().includes(query));
    if (!cabinets.length) continue;
    if (categories.length > 1) {
      const head = document.createElement("div");
      head.className = "group-head";
      head.textContent = category.name;
      cards.append(head);
    }
    for (const cabinet of cabinets) cards.append(cabinetCard(category, cabinet));
    shown += cabinets.length;
  }
  if (!shown) cards.append(note(query ? "No cabinet matches that search here." : "No cabinets in this category yet. Save one from a job with the Save tab."));
}

function cabinetCard(category, cabinet) {
  const card = document.createElement("article");
  card.className = "card";
  const image = document.createElement("div");
  image.className = "placeholder";
  image.textContent = "Loading thumbnail";
  const body = document.createElement("div");
  body.className = "body";
  const title = document.createElement("h2");
  title.textContent = cabinet.name;
  const size = document.createElement("div");
  size.className = "size";
  size.textContent = [cabinet.typeWord, cabinet.sizeLabel].filter(Boolean).join(" · ");
  const meta = document.createElement("div");
  meta.className = "meta";
  const bits = [`${cabinet.featureCount} features`];
  if (cabinet.hasDrawersOrDoors) bits.push("doors / drawers");
  if (cabinet.room) bits.push(`saved in room ${cabinet.room}`);
  meta.textContent = bits.join(" · ");
  body.append(title, size, meta, insertForm(category, cabinet));
  card.append(image, body);
  api.thumbnail(category.elementId, cabinet.id, libraryDocumentId()).then((thumb) => {
    const img = document.createElement("img");
    img.alt = "";
    img.src = `data:${thumb.contentType};base64,${thumb.base64}`;
    image.replaceWith(img);
  }).catch(() => {
    image.textContent = "No thumbnail";
  });
  return card;
}

/** Room box, two insert buttons and a status line, always visible on the card. */
function insertForm(category, cabinet) {
  const box = document.createElement("div");
  box.className = "insert-form";
  const room = document.createElement("input");
  room.placeholder = cabinet.room ? `Room (blank keeps ${cabinet.room})` : "Room (optional)";
  const connectors = cabinet.connectors || [];
  const anchor = document.createElement("select");
  for (const connector of connectors) {
    const option = document.createElement("option");
    option.value = connector.id;
    option.textContent = connector.name;
    anchor.append(option);
  }
  const cornerOption = document.createElement("option");
  cornerOption.value = "corner";
  cornerOption.textContent = "Back left corner";
  anchor.append(cornerOption);
  const front = connectors.find((item) => item.name.toLowerCase() === "front center");
  anchor.value = front?.id || connectors[0]?.id || "corner";
  const mode = document.createElement("select");
  mode.innerHTML = `<option value="parts">Parts only, into this Part Studio</option><option value="tab">As its own tab (copy the library tab)</option>`;
  mode.value = insertMode();
  mode.addEventListener("change", () => writeSettings({ insertMode: mode.value }));
  const anchorName = () => anchor.options[anchor.selectedIndex]?.textContent || "Front center";
  const pickStatus = document.createElement("div");
  pickStatus.dataset.pickStatus = "1";
  const status = document.createElement("div");
  status.className = "status";
  status.hidden = true;
  const atPick = document.createElement("button");
  atPick.textContent = "Insert at picked point";
  const atOrigin = document.createElement("button");
  atOrigin.className = "secondary";
  atOrigin.textContent = "Insert at origin";
  const buttons = [atPick, atOrigin];
  const row = document.createElement("div");
  row.className = "row";
  row.append(atPick, atOrigin);

  const setStatus = (kind, text) => {
    status.hidden = false;
    status.className = `status ${kind}`;
    status.textContent = text;
  };

  async function run(usePick) {
    if (state.busy) {
      setStatus("note", "Another insert or save is still running. Wait for it to finish.");
      return;
    }
    if (!ctx.documentId || !ctx.elementId) {
      setStatus("error", "Open this panel from a Part Studio in Onshape.");
      return;
    }
    if (ctx.workspaceOrVersion === "v") {
      setStatus("error", "This tab is a version. Versions cannot take a new cabinet. Switch to the workspace.");
      return;
    }
    state.busy = true;
    buttons.forEach((button) => (button.disabled = true));
    try {
      let anchorSelectionId = "";
      if (usePick) {
        if (state.vertex?.id) {
          anchorSelectionId = state.vertex.id;
        } else {
          setStatus("note", `Click the point in the model where "${anchorName()}" goes.`);
          bridge.showBubble(`Click the point where "${anchorName()}" should land.`);
          anchorSelectionId = await waitForPoint();
        }
      }
      setStatus("note", `Inserting ${cabinet.name}...`);
      const result = await api.insert({
        libraryElementId: category.elementId,
        cabinetId: cabinet.id,
        room: room.value.trim(),
        anchorSelectionId,
        connectorId: anchor.value,
        workspaceOrVersion: ctx.workspaceOrVersion,
        requestId: `${cabinet.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        ...insertExtras(),
        target: { documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId },
      });
      const point = result.connector ? `"${result.connector}"` : "back left corner";
      const where = result.placedAtPick ? `with its ${point} on the picked point` : `with its ${point} on the origin`;
      const lines = result.mode === "tab"
        ? [`Copied ${cabinet.name} into its own tab "${result.tabName}" as Cab ${result.number}, tied to this job's Job Settings.${callsLine(result)}`]
        : [`Inserted ${cabinet.name} ${where}: ${result.featureIds?.length || 0} features.${callsLine(result)}`];
      for (const warning of result.warnings || []) lines.push(warning);
      setStatus((result.warnings || []).length ? "warn" : "ok", lines.join(" "));
      bridge.showBubble(`Inserted ${cabinet.name}.`);
    } catch (error) {
      // a stale or wrong pick: forget it so the next insert waits for a fresh click
      if (error.status === 400 && /picked point|not a point/.test(error.message || "")) {
        state.vertex = null;
        updatePickStatus();
      }
      setStatus("error", error.message);
    } finally {
      state.busy = false;
      buttons.forEach((button) => (button.disabled = false));
    }
  }

  atPick.addEventListener("click", () => run(true));
  atOrigin.addEventListener("click", () => run(false));
  if (connectors.length) box.append(label("Insert by", anchor));
  box.append(label("Insert", mode), label("Room", room), pickStatus, row, status);
  if (channel() === "test") {
    const debug = document.createElement("div");
    debug.className = "meta";
    debug.dataset.lastMessage = "1";
    const preview = document.createElement("button");
    preview.className = "tiny";
    preview.textContent = "Preview (no write)";
    preview.addEventListener("click", async () => {
      try {
        const result = await api.insert({
          libraryElementId: category.elementId,
          cabinetId: cabinet.id,
          room: room.value.trim(),
          anchorSelectionId: state.vertex?.id || "",
          connectorId: anchor.value,
          workspaceOrVersion: ctx.workspaceOrVersion,
          dryRun: true,
          ...insertExtras(),
          target: { documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId },
        });
        setStatus("note", [`Preview: ${result.featureCount} features (${result.features.join(", ")}). Nothing written.${callsLine(result)}`, ...(result.warnings || [])].join(" "));
      } catch (error) {
        setStatus("error", error.message);
      }
    });
    box.append(preview, debug);
  }
  queueMicrotask(updatePickStatus);
  return box;
}

function insertExtras() {
  const selected = document.querySelector(".insert-form select");
  return {
    libraryDocumentId: libraryDocumentId(),
    mode: insertMode(),
  };
}

function insertMode() {
  return readSettings().insertMode === "tab" ? "tab" : "parts";
}

// null = server default (Landscape Letter from Cabinet Drawings), false = no drawing
function selectedTemplate() {
  const settings = readSettings();
  if (settings.drawingTemplate === "none") return false;
  return settings.drawingTemplate || null;
}

/** "Build all assemblies": Cab N assemblies, mates, drawings and Job for the whole job in one go. */
function buildBox() {
  const box = document.createElement("details");
  box.className = "build-box";
  const summary = document.createElement("summary");
  summary.textContent = "Build all assemblies";
  const help = note("Makes a Cab N assembly (box + doors/drawers mated), its drawing and the Job assembly for every cabinet in this Part Studio and in its cabinet tabs. Cabinets that already have a Cab N are left alone.");
  const template = document.createElement("select");
  const list = document.createElement("div");
  list.className = "build-list";
  const status = document.createElement("div");
  status.className = "status";
  status.hidden = true;
  const check = document.createElement("button");
  check.className = "secondary";
  check.textContent = "Check what will be built";
  const build = document.createElement("button");
  build.textContent = "Build all assemblies";
  const refresh = document.createElement("button");
  refresh.className = "tiny";
  refresh.textContent = "Refresh job info";
  const row = document.createElement("div");
  row.className = "row";
  row.append(check, build, refresh);
  const perCabinet = {};
  let templates = [];
  const setStatus = (kind, text) => {
    status.hidden = false;
    status.className = `status ${kind}`;
    status.textContent = text;
  };
  const target = () => ({ documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId });
  const templateChoice = (value) => {
    if (value === "none") return false;
    return templates.find((row) => row.elementId === value) || null;
  };
  summary.addEventListener("click", () => {
    if (!template.options.length) loadTemplates(template).then((payload) => (templates = payload?.templates || []));
  }, { once: true });

  async function call(dryRun, fresh = false) {
    if (state.busy) return setStatus("note", "Another insert or build is still running. Wait for it to finish.");
    if (!ctx.documentId || ctx.workspaceOrVersion === "v") return setStatus("error", "Open this panel from a Part Studio workspace in the job document.");
    state.busy = true;
    [check, build, refresh].forEach((button) => (button.disabled = true));
    try {
      setStatus("note", dryRun ? "Reading the job..." : "Building assemblies and drawings...");
      const chosen = {};
      for (const [number, value] of Object.entries(perCabinet)) if (value) chosen[number] = templateChoice(value);
      const result = await api.buildAssemblies({ target: target(), template: selectedTemplate(), templates: chosen, dryRun, refresh: fresh });
      if (dryRun) drawList(result);
      const lines = dryRun
        ? [`${(result.cabinets || []).length} cabinet(s) to build${(result.already || []).length ? `, ${result.already.length} already built (Cab ${result.already.join(", ")})` : ""}. About ${result.estimate ?? "?"} Onshape calls.`]
        : [`Built ${(result.built || []).map((row) => row.name).join(", ") || "nothing new"}${(result.already || []).length ? `; already there: Cab ${result.already.join(", ")}` : ""}.${callsLine(result)}`];
      for (const warning of result.warnings || []) lines.push(warning);
      setStatus((result.warnings || []).length ? "warn" : "ok", lines.join(" "));
    } catch (error) {
      setStatus("error", error.message);
    } finally {
      state.busy = false;
      [check, build, refresh].forEach((button) => (button.disabled = false));
    }
  }

  function drawList(result) {
    list.replaceChildren();
    for (const cab of result.cabinets || []) {
      const select = document.createElement("select");
      const same = document.createElement("option");
      same.value = "";
      same.textContent = "Drawing: same as above";
      select.append(same);
      for (const option of [...template.options].slice(1)) select.append(option.cloneNode(true));
      select.value = perCabinet[cab.number] || "";
      select.addEventListener("change", () => (perCabinet[cab.number] = select.value));
      const units = cab.units?.length ? ` + ${cab.units.length} door/drawer` : "";
      list.append(label(`${cab.name}: ${cab.box}${units}`, select));
    }
  }

  check.addEventListener("click", () => call(true));
  build.addEventListener("click", () => call(false));
  refresh.addEventListener("click", () => call(true, true));
  box.append(summary, help, label("Drawing template", template), row, list, status);
  return box;
}

function callsLine(result) {
  return typeof result?.apiCalls === "number" ? ` Onshape calls: ${result.apiCalls}.` : "";
}

async function loadTemplates(select) {
  try {
    const payload = await api.drawingTemplates();
    const current = readSettings().drawingTemplate?.elementId || "";
    select.replaceChildren();
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = payload.templates?.length ? `Drawing: ${payload.templates[0].name} (default)` : (payload.note || "No Cabinet Drawing templates");
    select.append(blank);
    const none = document.createElement("option");
    none.value = "none";
    none.textContent = "No drawing";
    select.append(none);
    for (const item of payload.templates || []) {
      const option = document.createElement("option");
      option.value = item.elementId;
      option.textContent = item.name;
      select.append(option);
    }
    const saved = readSettings().drawingTemplate;
    if (saved === "none") select.value = "none";
    else if (current) select.value = current;
    select.onchange = () => {
      const item = (payload.templates || []).find((row) => row.elementId === select.value);
      writeSettings({ drawingTemplate: select.value === "none" ? "none" : item || null });
    };
    return payload;
  } catch (error) {
    if (!select.options.length) select.append(document.createElement("option"));
    select.options[0].textContent = error.message;
    return null;
  }
}

function waitForPoint(accepts = ["VERTEX"]) {
  return new Promise((resolve, reject) => {
    const messageId = bridge.requestVertex(accepts);
    const timer = window.setTimeout(() => {
      state.picking = null;
      bridge.stopRequest(messageId);
      reject(new Error(accepts.includes("EDGE")
        ? "Nothing was picked within 60 seconds. Click a point or line of the cabinet's sketch, then press the button again."
        : "No point was picked within 60 seconds. Click a corner in the model, then press Insert at picked point again."));
    }, 60000);
    state.picking = {
      accepts,
      resolve(id) {
        window.clearTimeout(timer);
        resolve(id);
      },
    };
  });
}

function renderSave() {
  if (!state.canEdit) {
    app.append(note("You can browse and insert. Saving to the library is limited to people on the shop list. Ask Bubba to add you if you need to save."));
    return;
  }
  if (!ctx.documentId || ctx.workspaceOrVersion === "v") {
    app.append(note("Open a Part Studio workspace to save one of its cabinets into the library."));
    return;
  }
  const button = document.createElement("button");
  button.className = "secondary";
  button.textContent = state.job ? "Reload cabinets in this Part Studio" : "Load cabinets in this Part Studio";
  button.addEventListener("click", () => loadJob(button));
  app.append(button);
  if (state.job) drawSaveForm();
}

async function loadJob(button) {
  button.disabled = true;
  button.textContent = "Loading cabinets...";
  try {
    state.job = await api.job(ctx);
    if (!state.library) state.library = await api.library(false, libraryDocumentId());
    render();
  } catch (error) {
    button.disabled = false;
    showError(error.message);
  }
}

function drawSaveForm() {
  if (!state.job.cabinets.length) {
    app.append(note("No cabinet was found. A cabinet is a Cabinet Shape feature plus the features built on it."));
    return;
  }
  const picker = document.createElement("select");
  for (const cabinet of state.job.cabinets) {
    const option = document.createElement("option");
    option.value = cabinet.id;
    option.textContent = `${cabinet.label || cabinet.name}${cabinet.typeWord ? ` (${cabinet.typeWord})` : ""}`;
    picker.append(option);
  }
  const form = document.createElement("div");
  form.className = "card";
  const body = document.createElement("div");
  body.className = "body";
  form.append(body);
  app.append(label("Cabinet in this job", picker), form);
  const draw = () => {
    body.innerHTML = "";
    const cabinet = state.job.cabinets.find((item) => item.id === picker.value);
    body.append(note([cabinet.sizeLabel, cabinet.room ? `room ${cabinet.room}` : ""].filter(Boolean).join(" · ")));

    const features = document.createElement("div");
    features.className = "check-list";
    const boxes = new Map();
    for (const feature of cabinet.features) {
      const broken = feature.status === "ERROR";
      let text = feature.name;
      if (feature.required) text += " (needed)";
      if (broken) text += " (has an error here, left out)";
      const row = check(text, feature.featureId, !broken && !feature.suppressed, feature.required);
      if (broken && feature.message) row.title = feature.message;
      boxes.set(feature.featureId, row.querySelector("input"));
      features.append(row);
    }
    // a feature built on an unchecked one cannot be saved alone
    const sync = () => {
      for (const feature of cabinet.features) {
        const input = boxes.get(feature.featureId);
        const needsOff = (feature.needs || []).some((id) => boxes.get(id) && !boxes.get(id).checked);
        if (needsOff && input.checked && !feature.required) input.checked = false;
      }
    };
    features.addEventListener("change", sync);
    sync();

    const overrides = document.createElement("div");
    overrides.className = "check-list";
    const groups = cabinet.overrides?.groups || [];
    if (!cabinet.overrides?.specsFound) overrides.append(note("The cabinet tool settings could not be read, so every setting is saved as it is."));
    else if (!groups.length) overrides.append(note("This cabinet uses the tool defaults. Nothing to choose."));
    let lastType = "";
    for (const group of groups) {
      if (group.typeName !== lastType) {
        const head = document.createElement("div");
        head.className = "group-head";
        head.textContent = group.typeName;
        overrides.append(head);
        lastType = group.typeName;
      }
      const count = group.of > 1 ? ` (${group.count} of ${group.of})` : "";
      const row = check(`${group.label}${count}`, group.keys.join(","), true, false);
      row.title = `Unchecked: saved as the default (${group.defaultLabel}).`;
      overrides.append(row);
    }

    // Named mate connectors: ones already on the cabinet, plus new ones picked on its sketch.
    const connectorBox = document.createElement("div");
    connectorBox.className = "check-list";
    const existing = cabinet.connectors || [];
    connectorBox.append(note(existing.length
      ? `Already on this cabinet: ${existing.map((item) => item.name).join(", ")}.`
      : "No mate connectors yet. Save adds Front center. Until then, inserts use the back left corner."));
    const added = [];
    const addedList = document.createElement("div");
    const drawAdded = () => {
      addedList.innerHTML = "";
      added.forEach((row, index) => {
        const line = document.createElement("div");
        line.className = "row";
        const text = document.createElement("span");
        text.textContent = `New: ${row.name}`;
        const drop = document.createElement("button");
        drop.className = "tiny";
        drop.textContent = "Remove";
        drop.addEventListener("click", () => {
          added.splice(index, 1);
          drawAdded();
        });
        line.append(text, drop);
        addedList.append(line);
      });
    };
    const mcName = document.createElement("input");
    mcName.placeholder = "Name, e.g. Front Right Corner";
    const mcStatus = document.createElement("div");
    mcStatus.className = "note";
    const addPoint = document.createElement("button");
    addPoint.className = "secondary";
    addPoint.textContent = "Add mate connector at picked point";
    addPoint.addEventListener("click", async () => {
      const text = mcName.value.trim();
      if (!text) {
        mcStatus.className = "status error";
        mcStatus.textContent = "Type a name that says where the point is first.";
        return;
      }
      const clash = [...existing, ...added].some((item) => item.name.toLowerCase() === text.toLowerCase());
      if (clash) {
        mcStatus.className = "status error";
        mcStatus.textContent = `There is already a mate connector named "${text}".`;
        return;
      }
      let pickId = state.savePick?.id || "";
      if (!pickId) {
        mcStatus.className = "status note";
        mcStatus.textContent = "Click a point or line of one of the cabinet's sketches in the model.";
        bridge.showBubble(`Click the point (or line for its midpoint) for "${text}" on the cabinet's sketch.`);
        try {
          pickId = await waitForPoint(["VERTEX", "EDGE"]);
        } catch (error) {
          mcStatus.className = "status error";
          mcStatus.textContent = error.message;
          return;
        }
      }
      if (added.some((item) => item.pickId === pickId)) {
        mcStatus.className = "status error";
        mcStatus.textContent = "That point already has a new mate connector. Pick a different point.";
        return;
      }
      added.push({ name: text, pickId });
      // forget this pick so the next connector waits for its own click
      state.savePick = null;
      mcName.value = "";
      mcStatus.className = "status ok";
      mcStatus.textContent = `"${text}" will be added when you save. Pick another point to add more.`;
      drawAdded();
    });
    connectorBox.append(addedList, label("New mate connector", mcName), addPoint, mcStatus);

    const name = document.createElement("input");
    name.value = cabinet.name;
    // Library tab: the same folder dropdowns as Browse, one per folder level.
    const category = { value: "" };
    const categoryHost = document.createElement("div");
    categoryHost.className = "folder-pickers";
    const drawSavePickers = () => {
      const view = folderPickers(categoryHost, state.savePicks, (picks) => {
        state.savePicks = picks;
        savePicks("outback-save-picks", picks);
        drawSavePickers();
      });
      state.savePicks = view.picks;
      category.value = view.tab?.elementId || "";
    };
    drawSavePickers();
    const status = document.createElement("div");
    status.hidden = true;
    const save = document.createElement("button");
    save.textContent = "Save this cabinet";
    save.addEventListener("click", async () => {
      if (state.busy) return;
      if (!category.value) {
        status.hidden = false;
        status.className = "status error";
        status.textContent = "Pick the library tab to save into (choose the folder, then the tab).";
        return;
      }
      state.busy = true;
      save.disabled = true;
      status.hidden = false;
      status.className = "status note";
      status.textContent = `Saving ${name.value.trim() || cabinet.name}...`;
      try {
        const featureIds = [...boxes.entries()].filter(([, input]) => input.checked).map(([id]) => id);
        const overrideKeys = [...overrides.querySelectorAll("input:checked")].flatMap((input) => input.value.split(","));
        const result = await api.save({
          source: { documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId },
          cabinetId: cabinet.id,
          featureIds,
          overrideKeys: cabinet.overrides?.specsFound ? overrideKeys : null,
          targetElementId: category.value,
          name: name.value.trim(),
          connectors: added.map((row) => ({ name: row.name, pickId: row.pickId })),
          libraryDocumentId: libraryDocumentId(),
        });
        state.library = null;
        const lines = [`Saved ${result.cabinet} into ${result.category}: ${result.featureIds?.length || 0} features.${callsLine(result)}`];
        for (const warning of result.warnings || []) lines.push(warning);
        status.className = `status ${(result.warnings || []).length ? "warn" : "ok"}`;
        status.textContent = lines.join(" ");
      } catch (error) {
        status.className = "status error";
        status.textContent = error.message;
      } finally {
        state.busy = false;
        save.disabled = false;
      }
    });
    body.append(
      h3("Features to save"),
      features,
      h3("Settings changed from the tool defaults"),
      note("Checked settings are saved as they are. Unchecked ones go back to the tool default in the library copy."),
      overrides,
      h3("Insert points (named mate connectors)"),
      note("Pick any point of one of the cabinet's sketches in the model (corner, line end, center point, construction point), or a sketch line for its midpoint, or an arc for its center. Name it for where it is. When the cabinet is inserted, this point can be the one that lands on the pick."),
      connectorBox,
      label("Name in the library", name),
      label("Library tab", categoryHost),
      save,
      status,
    );
  };
  picker.addEventListener("change", draw);
  draw();
}

async function loadLibrary(refresh, button) {
  button.disabled = true;
  try {
    state.library = await api.library(refresh, libraryDocumentId());
    state.error = "";
    render();
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
  }
}

/**
 * "Update all to latest tools": first a preview (no writes) of what would move to the newest
 * cabinet tools version, then a confirm, then the update and a summary per cabinet.
 */
function updateToolsBox() {
  const box = document.createElement("div");
  box.className = "tools-box";
  const button = document.createElement("button");
  button.className = "secondary";
  button.textContent = "Update all to latest tools";
  const out = document.createElement("div");
  box.append(button, out);
  const summary = (result) => {
    const lines = [];
    for (const tab of result.tabs) {
      for (const cabinet of tab.cabinets) {
        const from = cabinet.from.length ? ` from ${cabinet.from.join(", ")}` : "";
        let line = `${tab.tab} / ${cabinet.name}: ${cabinet.status}${cabinet.features ? ` (${cabinet.features} feature${cabinet.features === 1 ? "" : "s"}${from})` : ""}`;
        if (cabinet.kept.length) line += `; kept on its old version (tool not in ${result.toolVersion.name}): ${cabinet.kept.join(", ")}`;
        if (cabinet.errors.length) line += `; ${cabinet.errors.join("; ")}`;
        lines.push(line);
      }
      if (tab.note) lines.push(`${tab.tab}: ${tab.note}`);
      if (tab.stillErroring?.length) lines.push(`${tab.tab}: still showing errors: ${tab.stillErroring.join(", ")}`);
    }
    return lines;
  };
  const show = (kind, head, lines) => {
    out.innerHTML = "";
    const node = document.createElement("div");
    node.className = kind;
    const title = document.createElement("div");
    title.textContent = head;
    node.append(title);
    if (lines.length) {
      const list = document.createElement("ul");
      for (const line of lines) {
        const item = document.createElement("li");
        item.textContent = line;
        list.append(item);
      }
      node.append(list);
    }
    out.append(node);
    return node;
  };
  button.addEventListener("click", async () => {
    button.disabled = true;
    show("note", "Checking which library cabinets are on older tools...", []);
    try {
      const preview = await api.updateTools(true);
      const lines = summary(preview);
      if (!lines.length) {
        show("ok", `Every library cabinet already uses the newest tools (${preview.toolVersion.name}).`, []);
        button.disabled = false;
        return;
      }
      const node = show("warn", `These move to the newest tools, ${preview.toolVersion.name}. This changes the CABINET LIBRARY document. Any cabinet that errors is put back the way it was.`, lines);
      const row = document.createElement("div");
      row.className = "row";
      const yes = document.createElement("button");
      yes.textContent = `Yes, update to ${preview.toolVersion.name}`;
      const no = document.createElement("button");
      no.className = "secondary";
      no.textContent = "Cancel";
      row.append(yes, no);
      node.append(row);
      no.addEventListener("click", () => {
        out.innerHTML = "";
        button.disabled = false;
      });
      yes.addEventListener("click", async () => {
        yes.disabled = true;
        no.disabled = true;
        show("note", `Updating to ${preview.toolVersion.name}... this takes a bit.`, []);
        try {
          const result = await api.updateTools(false);
          const bad = result.tabs.some((tab) => tab.cabinets.some((cabinet) => cabinet.errors.length) || tab.stillErroring?.length);
          show(bad ? "warn" : "ok", `Library update to ${result.toolVersion.name} done.`, summary(result));
          state.library = await api.library(true, libraryDocumentId()).catch(() => state.library);
          drawPickers();
          drawCards();
        } catch (error) {
          show("error", error.message, []);
        } finally {
          button.disabled = false;
        }
      });
    } catch (error) {
      show("error", error.message, []);
      button.disabled = false;
    }
  });
  return box;
}

function check(text, value, checked, locked) {
  const row = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.value = value;
  input.checked = checked;
  input.disabled = locked;
  const span = document.createElement("span");
  span.textContent = text;
  row.append(input, span);
  return row;
}

function label(text, control) {
  const row = document.createElement("label");
  row.append(document.createTextNode(text), control);
  return row;
}

function h3(text) {
  const node = document.createElement("h3");
  node.textContent = text;
  return node;
}

function note(text) {
  const node = document.createElement("div");
  node.className = "note";
  node.textContent = text;
  return node;
}

function errorBox(text) {
  const node = document.createElement("div");
  node.className = "error";
  node.textContent = text;
  return node;
}

function showError(text, host = app) {
  host.append(errorBox(text));
}

loadSession();
