import { api, channel, sessionToken, setSessionToken } from "./api.js";
import { connectOnshape, readContext } from "./onshape.js";
import { extractSelection } from "./selection.js";

const ctx = readContext();
const state = {
  user: null,
  canEdit: false,
  tab: "browse",
  library: null,
  categoryId: "",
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
  } else if (selection && (!selection.entityType || selection.entityType === "VERTEX")) {
    state.vertex = selection;
    if (state.picking) {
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
      ? "A point is picked in the model. Insert at picked point puts the cabinet's back left corner there."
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

function renderBrowse() {
  const controls = document.createElement("div");
  controls.className = "row";
  const select = document.createElement("select");
  select.addEventListener("change", () => {
    state.categoryId = select.value;
    render();
  });
  const search = document.createElement("input");
  search.placeholder = "Search cabinets";
  search.value = state.query;
  search.addEventListener("input", () => {
    state.query = search.value;
    drawCards();
  });
  controls.append(select, search);
  const refresh = document.createElement("button");
  refresh.className = "secondary";
  refresh.textContent = state.library ? "Refresh library" : "Load library";
  refresh.addEventListener("click", () => loadLibrary(true, refresh));
  app.append(controls, refresh);
  const cards = document.createElement("div");
  cards.id = "cards";
  app.append(cards);
  if (!state.library) {
    loadLibrary(false, refresh);
    return;
  }
  fillCategories(select);
  drawCards();
}

function fillCategories(select) {
  select.innerHTML = "";
  for (const category of state.library.categories) {
    const option = document.createElement("option");
    option.value = category.elementId;
    option.textContent = `${category.name} (${category.cabinetCount})`;
    select.append(option);
  }
  if (!state.categoryId && state.library.categories[0]) state.categoryId = state.library.categories[0].elementId;
  select.value = state.categoryId;
}

function drawCards() {
  const cards = document.querySelector("#cards");
  if (!cards || !state.library) return;
  cards.innerHTML = "";
  const category = state.library.categories.find((item) => item.elementId === state.categoryId);
  if (!category) {
    cards.append(note("No category tabs were found. Part Studio tabs in CABINET LIBRARY become categories."));
    return;
  }
  const query = state.query.trim().toLowerCase();
  const cabinets = category.cabinets.filter((cabinet) => !query || cabinet.name.toLowerCase().includes(query));
  if (!cabinets.length) {
    cards.append(note("No cabinets in this category yet. Save one from a job with the Save tab."));
    return;
  }
  for (const cabinet of cabinets) cards.append(cabinetCard(category, cabinet));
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
  api.thumbnail(category.elementId, cabinet.id).then((thumb) => {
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
          setStatus("note", "Click the point in the model where the cabinet's back left corner goes.");
          bridge.showBubble("Click the point where the cabinet's back left corner should land.");
          anchorSelectionId = await waitForPoint();
        }
      }
      setStatus("note", `Inserting ${cabinet.name}...`);
      const result = await api.insert({
        libraryElementId: category.elementId,
        cabinetId: cabinet.id,
        room: room.value.trim(),
        anchorSelectionId,
        workspaceOrVersion: ctx.workspaceOrVersion,
        requestId: `${cabinet.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        target: { documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId },
      });
      const where = result.placedAtPick ? "at the picked point" : "at the origin";
      const lines = [`Inserted ${cabinet.name} ${where}: ${result.featureIds?.length || 0} features.`];
      for (const warning of result.warnings || []) lines.push(warning);
      setStatus((result.warnings || []).length ? "warn" : "ok", lines.join(" "));
      bridge.showBubble(`Inserted ${cabinet.name}.`);
    } catch (error) {
      setStatus("error", error.message);
    } finally {
      state.busy = false;
      buttons.forEach((button) => (button.disabled = false));
    }
  }

  atPick.addEventListener("click", () => run(true));
  atOrigin.addEventListener("click", () => run(false));
  box.append(label("Room", room), pickStatus, row, status);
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
          workspaceOrVersion: ctx.workspaceOrVersion,
          dryRun: true,
          target: { documentId: ctx.documentId, workspaceId: ctx.workspaceId, elementId: ctx.elementId },
        });
        setStatus("note", [`Preview: ${result.featureCount} features (${result.features.join(", ")}). Nothing written.`, ...(result.warnings || [])].join(" "));
      } catch (error) {
        setStatus("error", error.message);
      }
    });
    box.append(preview, debug);
  }
  queueMicrotask(updatePickStatus);
  return box;
}

function waitForPoint() {
  return new Promise((resolve, reject) => {
    const messageId = bridge.requestVertex();
    const timer = window.setTimeout(() => {
      state.picking = null;
      bridge.stopRequest(messageId);
      reject(new Error("No point was picked within 60 seconds. Click a corner in the model, then press Insert at picked point again."));
    }, 60000);
    state.picking = {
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
    if (!state.library) state.library = await api.library(false);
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

    const name = document.createElement("input");
    name.value = cabinet.name;
    const category = document.createElement("select");
    for (const item of state.library?.categories || []) {
      const option = document.createElement("option");
      option.value = item.elementId;
      option.textContent = item.name;
      category.append(option);
    }
    const status = document.createElement("div");
    status.hidden = true;
    const save = document.createElement("button");
    save.textContent = "Save this cabinet";
    save.addEventListener("click", async () => {
      if (state.busy) return;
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
        });
        state.library = null;
        const lines = [`Saved ${result.cabinet} into ${result.category}: ${result.featureIds?.length || 0} features.`];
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
      label("Name in the library", name),
      label("Library tab", category),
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
    state.library = await api.library(refresh);
    state.error = "";
    render();
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
  }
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
