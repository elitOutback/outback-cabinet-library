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
  if (!state.picking) return;
  const selection = extractSelection(message);
  if (!selection) return;
  const pending = state.picking;
  state.picking = null;
  pending.resolve(selection.id);
});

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
    box.querySelector("span").textContent = state.canEdit ? "Can insert and save" : "Browse only";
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
    cards.append(note("No cabinets in this category yet. A cabinet is a base sketch plus the features after it."));
    return;
  }
  for (const cabinet of cabinets) {
    cards.append(cabinetCard(category, cabinet));
  }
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
  size.textContent = cabinet.sizeLabel;
  const meta = document.createElement("div");
  meta.className = "meta";
  meta.textContent = `${cabinet.featureCount} features`;
  const button = document.createElement("button");
  button.textContent = "Insert";
  button.disabled = !state.canEdit;
  button.addEventListener("click", () => startInsert(category, cabinet, card));
  body.append(title, size, meta, button);
  if (!state.canEdit) body.append(note("Browse only. Ask Bubba to add you to the allow list before inserting."));
  card.append(image, body);
  api.thumbnail(category.elementId, cabinet.id).then((thumb) => {
    const img = document.createElement("img");
    img.alt = "";
    img.src = `data:${thumb.contentType};base64,${thumb.base64}`;
    image.replaceWith(img);
    if (thumb.scope === "element") {
      meta.textContent = `${cabinet.featureCount} features · category thumbnail`;
    }
  }).catch(() => {
    image.textContent = "No thumbnail";
  });
  return card;
}

function startInsert(category, cabinet, card) {
  if (card.querySelector(".insert-form")) return;
  const box = document.createElement("div");
  box.className = "body insert-form";
  const room = document.createElement("input");
  room.placeholder = "Room";
  const chips = document.createElement("div");
  chips.className = "chips";
  for (const name of ["Kitchen", "Bath", "Bedroom", "Dinette", "Garage", "Utility"]) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = name;
    chip.addEventListener("click", () => {
      room.value = name;
    });
    chips.append(chip);
  }
  const pick = document.createElement("button");
  pick.textContent = "Pick back-left point, then insert";
  pick.addEventListener("click", async () => {
    if (!ctx.insideOnshape || ctx.workspaceOrVersion === "v") {
      showError("Open a Part Studio workspace in Onshape. Versions cannot take a new cabinet.", card);
      return;
    }
    if (!room.value.trim()) {
      showError("Enter the room first.", card);
      return;
    }
    pick.disabled = true;
    pick.textContent = "Click a point in the model";
    bridge.showBubble("Click the point where the cabinet's back left corner should land.");
    try {
      const anchorSelectionId = await waitForPoint();
      const result = await api.insert({
        libraryElementId: category.elementId,
        cabinetId: cabinet.id,
        room: room.value.trim(),
        anchorSelectionId,
        workspaceOrVersion: ctx.workspaceOrVersion,
        target: {
          documentId: ctx.documentId,
          workspaceId: ctx.workspaceId,
          elementId: ctx.elementId,
        },
      });
      const lines = [`Inserted ${result.featureIds?.length || 0} features.`];
      for (const warning of result.warnings || []) lines.push(warning);
      card.append(okBox(lines.join(" ")));
    } catch (error) {
      showError(error.message, card);
    } finally {
      pick.disabled = false;
      pick.textContent = "Pick back-left point, then insert";
    }
  });
  box.append(label("Room", room), chips, pick);
  if (channel() === "test") {
    const preview = document.createElement("button");
    preview.className = "secondary";
    preview.textContent = "Preview insert";
    preview.addEventListener("click", async () => {
      preview.disabled = true;
      try {
        const result = await api.insert({
          libraryElementId: category.elementId,
          cabinetId: cabinet.id,
          room: room.value.trim() || "Preview",
          anchorSelectionId: "",
          workspaceOrVersion: ctx.workspaceOrVersion,
          dryRun: true,
          target: {
            documentId: ctx.documentId,
            workspaceId: ctx.workspaceId,
            elementId: ctx.elementId,
          },
        });
        const lines = [`Preview: ${result.featureCount} features, no write.`];
        for (const warning of result.warnings || []) lines.push(warning);
        card.append(okBox(lines.join(" ")));
      } catch (error) {
        showError(error.message, card);
      } finally {
        preview.disabled = false;
      }
    });
    box.append(preview);
  }
  card.append(box);
}

function waitForPoint() {
  return new Promise((resolve, reject) => {
    bridge.requestVertex();
    const timer = window.setTimeout(() => {
      state.picking = null;
      reject(new Error("No point was picked. Try Insert again and click a vertex."));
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
    app.append(note("You can browse the library. Saving is limited to people on the Outback allow list."));
    return;
  }
  if (!ctx.documentId || ctx.workspaceOrVersion === "v") {
    app.append(note("Open a Part Studio workspace to save one of its cabinets into the library."));
    return;
  }
  const button = document.createElement("button");
  button.className = "secondary";
  button.textContent = "Load cabinets in this Part Studio";
  button.addEventListener("click", () => loadJob(button));
  app.append(button);
  if (state.job) drawSaveForm();
}

async function loadJob(button) {
  button.disabled = true;
  try {
    state.job = await api.job(ctx);
    if (!state.library) state.library = await api.library(false);
    render();
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
  }
}

function drawSaveForm() {
  if (!state.job.cabinets.length) {
    app.append(note("No cabinet was found. The panel starts a cabinet at each top-level base sketch after Job Settings."));
    return;
  }
  const picker = document.createElement("select");
  for (const cabinet of state.job.cabinets) {
    const option = document.createElement("option");
    option.value = cabinet.id;
    option.textContent = cabinet.name;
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
    const features = document.createElement("div");
    features.className = "check-list";
    for (const feature of cabinet.features) {
      features.append(check(`${feature.name}${feature.sketch ? " (base sketch)" : ""}`, feature.featureId, true, feature.sketch));
    }
    const styles = document.createElement("div");
    styles.className = "check-list";
    if (!cabinet.styles.length) styles.append(note("No style or type parameters were found on this cabinet."));
    for (const style of cabinet.styles) {
      const key = `${style.featureId}:${style.parameterId}`;
      styles.append(check(`${style.featureName}: ${style.label} = ${style.value}`, key, true, false));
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
    const save = document.createElement("button");
    save.textContent = "Save this cabinet";
    save.addEventListener("click", async () => {
      save.disabled = true;
      try {
        const featureIds = [...features.querySelectorAll("input:checked")].map((input) => input.value);
        const styleKeys = [...styles.querySelectorAll("input:checked")].map((input) => input.value);
        const result = await api.save({
          source: {
            documentId: ctx.documentId,
            workspaceId: ctx.workspaceId,
            elementId: ctx.elementId,
          },
          cabinetId: cabinet.id,
          featureIds,
          styleKeys,
          targetElementId: category.value,
          name: name.value.trim(),
        });
        state.library = null;
        const lines = [`Saved into ${result.category}.`];
        for (const warning of result.warnings || []) lines.push(warning);
        body.append(okBox(lines.join(" ")));
      } catch (error) {
        body.append(errorBox(error.message));
      } finally {
        save.disabled = false;
      }
    });
    body.append(
      h3("Features to save"),
      features,
      h3("Styles and types to keep"),
      styles,
      label("Name in the library", name),
      label("Library tab", category),
      save,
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

function okBox(text) {
  const node = document.createElement("div");
  node.className = "ok";
  node.textContent = text;
  return node;
}

function showError(text, host = app) {
  host.append(errorBox(text));
}

loadSession();
