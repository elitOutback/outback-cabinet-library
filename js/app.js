import { api, channel, config, sessionToken, setSessionToken } from "./api.js";
import { connectOnshape, readContext } from "./onshape.js";

const PresetCore = window.PresetCore;
const TABLES = window.TABLES;

const ctx = readContext();
const studioKey = ctx.insideOnshape
  ? `${ctx.documentId}:${ctx.workspaceOrVersion}:${ctx.workspaceId}:${ctx.elementId}`
  : "";

const state = {
  user: null,
  apiCalls: 0,
  studioCache: new Map(), // studioKey -> { features, sourceMicroversion }
  pulling: false,
  studioError: "",
};

let P = null;
let FX = [];
let GROUP = null;
let NAMEEDITED = false;
let LAST = "";
let TIE_NAMES = {};
let U = null;
let NOOPCACHE = {};

const bannerEl = document.getElementById("banner");
const userSlotEl = document.getElementById("user-slot");
const callsBadgeEl = document.getElementById("calls-badge");
const studioStatusEl = document.getElementById("studioStatus");

if (channel() === "test") {
  bannerEl.hidden = false;
  bannerEl.textContent = "TEST panel — Outback Preset Maker (no Insert, Browse, or Save-to-library; 1 API call reads all cabinets in the open Part Studio).";
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function updateCallsBadge() {
  callsBadgeEl.textContent = `API calls: ${state.apiCalls}`;
  callsBadgeEl.classList.toggle("zero", state.apiCalls === 0);
}

function hasCachedStudio() {
  return Boolean(studioKey && state.studioCache.has(studioKey));
}

function updateActionLabels() {
  const btnRead = document.getElementById("btnReadCode");
  const btnPull = document.getElementById("btnPullStudio");
  const btnUpdPull = document.getElementById("btnUpdPullStudio");

  if (ctx.insideOnshape && state.user) {
    if (hasCachedStudio()) {
      btnRead.innerHTML = 'Read Show code <span class="btn-sub">(0 calls — studio cached)</span>';
      btnPull.textContent = "Re-read open Part Studio (1 call)";
      btnUpdPull.style.display = "";
      btnUpdPull.textContent = "Apply cached Part Studio suppression (0 calls)";
    } else {
      btnRead.innerHTML = 'Read Show code &amp; pull Part Studio <span class="btn-sub">(1 call)</span>';
      btnPull.textContent = "Pull from open Part Studio (1 call)";
      btnUpdPull.style.display = "";
      btnUpdPull.textContent = "Pull dynamic suppression from open Part Studio (1 call)";
    }
    btnPull.disabled = state.pulling;
    btnUpdPull.disabled = state.pulling;
  } else {
    btnRead.innerHTML = 'Read Show code <span class="btn-sub">(0 calls)</span>';
    btnPull.disabled = true;
    btnPull.textContent = ctx.insideOnshape ? "Sign in to pull Part Studio (1 call)" : "Open inside Onshape to auto-pull";
    btnUpdPull.style.display = "none";
  }
}

function renderStudioStatus() {
  updateCallsBadge();
  updateActionLabels();
  if (!studioStatusEl) return;

  if (!ctx.insideOnshape) {
    studioStatusEl.innerHTML =
      '<div><span class="studio-pill offline">Standalone / Offline</span>Opened outside an Onshape Part Studio. Paste Show code below (and optionally paste Part Studio features JSON) — <b>0 API calls</b>.</div>';
    return;
  }
  if (!state.user) {
    studioStatusEl.innerHTML =
      '<div><span class="studio-pill ready">Open Part Studio detected</span>Sign in with Onshape (top right) so the panel can pull this studio&rsquo;s feature data in <b>1 API call</b>.</div>';
    return;
  }
  if (state.pulling) {
    studioStatusEl.innerHTML =
      '<div><span class="studio-pill ready">Reading Part Studio&hellip;</span>Pulling feature data for the open Part Studio (1 API call).</div>';
    return;
  }
  if (state.studioError) {
    studioStatusEl.innerHTML =
      `<div><span class="studio-pill offline">Read error</span>${esc(state.studioError)}</div>`;
    return;
  }
  if (hasCachedStudio()) {
    const cached = state.studioCache.get(studioKey);
    const rules = extractDynSuppRules(cached.features);
    const ruleCount = Object.keys(rules).length;
    studioStatusEl.innerHTML =
      `<div><span class="studio-pill ok">Part Studio cached</span>Loaded ${cached.features.length} features (${ruleCount} dynamic suppression rule${ruleCount === 1 ? "" : "s"}). Make as many cabinet presets as you want from this studio with <b>0 more calls</b>.</div>`
      + '<div><button type="button" class="tiny" id="btnRefreshStudio">Re-read studio (1 call)</button></div>';
    const refBtn = document.getElementById("btnRefreshStudio");
    if (refBtn) refBtn.addEventListener("click", () => pullStudioFeatures({ force: true }));
    return;
  }
  studioStatusEl.innerHTML =
    '<div><span class="studio-pill ready">Open Part Studio ready</span>Paste Show code below and click <b>Read Show code</b>. The panel will pull this studio&rsquo;s feature data once (<b>1 API call</b> for all cabinets in the studio).</div>';
}

function renderUserSlot() {
  if (!config()?.supabaseUrl) {
    userSlotEl.innerHTML = '<span class="dim">Local mode</span>';
    return;
  }
  if (state.user) {
    userSlotEl.innerHTML =
      `<span>${esc(state.user.name || state.user.email || "Signed in")}</span>`
      + '<button type="button" class="tiny" id="btnSignOut">Sign out</button>';
    document.getElementById("btnSignOut").addEventListener("click", async () => {
      try { await api.signOut(); } catch {}
      setSessionToken("");
      state.user = null;
      renderUserSlot();
      renderStudioStatus();
    });
  } else {
    userSlotEl.innerHTML = '<button type="button" class="tiny" id="btnSignIn">Sign in with Onshape</button>';
    document.getElementById("btnSignIn").addEventListener("click", startSignIn);
  }
}

async function startSignIn() {
  try {
    const returnTo = `${location.origin}${location.pathname}`;
    const res = await api.startSignIn(returnTo, ctx);
    if (res?.authorizeUrl) window.open(res.authorizeUrl, "outback-onshape-oauth", "width=620,height=720");
  } catch (err) {
    state.studioError = err?.message || "Could not start Onshape sign-in.";
    renderStudioStatus();
  }
}

async function loadSession() {
  if (!sessionToken() || !config()?.supabaseUrl) {
    state.user = null;
    renderUserSlot();
    renderStudioStatus();
    return;
  }
  try {
    // 0 Onshape API calls: checks Supabase session only
    const res = await api.session();
    state.user = res?.user || null;
  } catch {
    setSessionToken("");
    state.user = null;
  }
  renderUserSlot();
  renderStudioStatus();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (event.data?.type === "outback-session" && event.data.sessionToken) {
    setSessionToken(event.data.sessionToken);
    loadSession();
  }
});

if (ctx.insideOnshape) {
  connectOnshape(ctx, () => {});
}

// ---------- Single clean merge: Show code + Part Studio dynamic suppression by featureId ----------
// Extracts ONLY dynamic suppression expressions keyed by featureId (never duplicates features, sketches, constraints, or parameters).
export function extractDynSuppRules(input) {
  const rules = {};
  if (!input) return rules;
  if (Array.isArray(input) || (typeof input === "object" && Array.isArray(input.features))) {
    const arr = Array.isArray(input) ? input : input.features;
    for (const ft of arr) {
      if (!ft || !ft.featureId || !ft.suppressionState) continue;
      const ss = ft.suppressionState;
      const expr = (ss.value && ss.value.expression) || ss.expression || "";
      if (expr) rules[ft.featureId] = { expr: String(expr).trim(), pol: "unsuppressed" };
    }
    return rules;
  }
  const raw = String(input).trim();
  if (!raw) return rules;
  try {
    const j = JSON.parse(raw);
    return extractDynSuppRules(j);
  } catch {
    const reDecl = /annotation\s*\{\s*"Name"\s*:\s*"([^"]+)"[^}]*\}\s*definition\.(p\d+_suppMode)\s+is\s+\w+SuppMode/g;
    const pMap = {};
    let dm;
    while ((dm = reDecl.exec(raw)) !== null) {
      const lbl = dm[1];
      const pn = dm[2];
      const mUn = / - Unsuppressed if (.+)$/.exec(lbl);
      const mSu = / - Suppressed if (.+)$/.exec(lbl);
      if (mUn) pMap[pn] = { expr: mUn[1].trim(), pol: "unsuppressed" };
      else if (mSu) pMap[pn] = { expr: mSu[1].trim(), pol: "suppressed" };
    }
    for (const pn of Object.keys(pMap)) {
      const reUse = new RegExp("definition\\." + pn + "[\\s\\S]{0,600}?id\\s*\\+\\s*\"([A-Za-z0-9_]+)\"");
      const um = reUse.exec(raw);
      if (um) rules[um[1]] = pMap[pn];
    }
    return rules;
  }
}

export function mergeDynSuppIntoFX(fxList, rules) {
  let applied = 0;
  for (const x of fxList) {
    const r = x?.f?.fid ? rules[x.f.fid] : null;
    if (r) {
      x.suppressionMode = "dynamic";
      x.dynamicSuppressionExpr = r.expr;
      x.dynamicSuppressionPolarity = r.pol || "unsuppressed";
      applied++;
    }
  }
  return applied;
}

function mergeDynSuppIntoUpdate(updState, rules) {
  if (!updState || !Array.isArray(updState.steps)) return 0;
  let applied = 0;
  for (const s of updState.steps) {
    const key = s.fid || s.origFid || s.idSuffix || "";
    const r = key ? rules[key] : null;
    if (r) {
      s.suppressionMode = "dynamic";
      s.dynamicSuppressionExpr = r.expr;
      s.dynamicSuppressionPolarity = r.pol || "unsuppressed";
      applied++;
    }
  }
  return applied;
}

async function pullStudioFeatures({ force = false } = {}) {
  if (!ctx.insideOnshape) return null;
  if (!state.user) {
    state.studioError = "Sign in with Onshape first to pull Part Studio feature data.";
    renderStudioStatus();
    return null;
  }
  if (!force && hasCachedStudio()) {
    return state.studioCache.get(studioKey);
  }
  state.pulling = true;
  state.studioError = "";
  renderStudioStatus();
  try {
    const res = await api.partStudioFeatures({
      documentId: ctx.documentId,
      workspaceOrVersion: ctx.workspaceOrVersion,
      workspaceId: ctx.workspaceId,
      elementId: ctx.elementId,
    });
    state.apiCalls += Number(res?.calls) || 1;
    const entry = {
      features: Array.isArray(res?.features) ? res.features : [],
      sourceMicroversion: res?.sourceMicroversion || null,
    };
    state.studioCache.set(studioKey, entry);
    state.pulling = false;
    renderStudioStatus();
    if (FX.length) {
      const rules = extractDynSuppRules(entry.features);
      const applied = mergeDynSuppIntoFX(FX, rules);
      renderDetails();
      const info = document.getElementById("dynImportInfo");
      if (info) {
        info.textContent = applied
          ? ` Merged ${applied} dynamic suppression rule(s) from the open Part Studio.`
          : " Part Studio loaded (no dynamic suppression rules needed for this cabinet).";
      }
    }
    return entry;
  } catch (err) {
    state.pulling = false;
    state.studioError = err?.message || "Could not read open Part Studio features.";
    renderStudioStatus();
    return null;
  }
}

// ---------- Make a new preset UI ----------
async function readCode() {
  const t = document.getElementById("src").value;
  document.getElementById("makeHint").innerHTML = "";
  if (!t.trim()) {
    document.getElementById("readInfo").textContent = " Paste the Show code first.";
    return;
  }
  if (PresetCore.isPresetCode(t)) {
    document.getElementById("readInfo").textContent = "";
    document.getElementById("makeHint").innerHTML =
      '<div class="warn small">That looks like an existing preset\'s Feature Studio code (not a Part Studio Show code). <button type="button" class="tiny" onclick="moveToUpdate()">Open in Update an existing preset</button></div>';
    return;
  }
  try {
    P = PresetCore.parseShowCode(t);
  } catch (e) {
    document.getElementById("readInfo").textContent = " Could not read it: " + e.message;
    return;
  }
  FX = P.features
    .filter((f) => f.callee)
    .map((f) => ({ f, rows: PresetCore.buildRows(f, TABLES), include: PresetCore.defaultInclude(f) }));
  GROUP = PresetCore.groupCabinets(P);
  NAMEEDITED = false;

  // Single merge step: fill in dynamic suppression expressions from Part Studio features (1 API call, cached for all cabinets)
  let mergedCount = 0;
  let mergeSource = "";
  if (ctx.insideOnshape && state.user) {
    const cached = hasCachedStudio() ? state.studioCache.get(studioKey) : await pullStudioFeatures({ force: false });
    if (cached) {
      mergedCount = mergeDynSuppIntoFX(FX, extractDynSuppRules(cached.features));
      mergeSource = "open Part Studio";
    }
  } else {
    const pastedDyn = (document.getElementById("dynSrc").value || "").trim();
    if (pastedDyn) {
      mergedCount = mergeDynSuppIntoFX(FX, extractDynSuppRules(pastedDyn));
      mergeSource = "pasted JSON";
    }
  }

  setupCabinets();
  const customCnt = FX.filter((x) => x.f.isCustom).length;
  const skCnt = FX.filter((x) => PresetCore.canRedraw(x.f)).length;
  const mergeMsg = mergeSource
    ? (mergedCount ? ` Merged ${mergedCount} dynamic suppression rule(s) from ${mergeSource}.` : ` Checked ${mergeSource} (0 dynamic suppression rules).`)
    : "";
  document.getElementById("readInfo").textContent =
    ` Found ${P.features.length} features (${customCnt} cabinet tools, ${skCnt} sketches).${mergeMsg}`;
  if (mergeMsg) document.getElementById("dynImportInfo").textContent = mergeMsg;
  document.getElementById("step2").style.display = "";
  renderDetails();
}

function setupCabinets() {
  const cs = GROUP.cabinets;
  const box = document.getElementById("cabPick");
  const sel = document.getElementById("cabSel");
  if (!cs.length) {
    sel.innerHTML = "";
    document.getElementById("cabInfo").textContent = "";
    showCabWarn(null);
    box.style.display = GROUP.notes.length ? "" : "none";
    return;
  }
  box.style.display = "";
  let h = "";
  cs.forEach((c) => {
    h += `<option value="${esc(c.id)}">${esc(c.pickLabel)} (${c.fids.length} features)</option>`;
  });
  h += '<option value="*">Everything, I will tick by hand</option>';
  sel.innerHTML = h;
  sel.value = cs[0].id;
  pickCabinet(cs[0].id);
}

function pickCabinet(id) {
  PresetCore.includeFor(FX, GROUP, id === "*" ? null : id);
  const c = GROUP.cabinets.find((x) => x.id === id) || null;
  document.getElementById("cabInfo").textContent =
    GROUP.cabinets.length > 1
      ? ` This Part Studio has ${GROUP.cabinets.length} cabinets. Pick each one in turn to generate its preset (0 extra calls).`
      : "";
  if (c && !NAMEEDITED) {
    document.getElementById("pname").value = c.name || "Cab " + c.number;
  }
  showCabWarn(c);
  renderDetails();
}

function showCabWarn(c) {
  let h = "";
  (c ? c.notes : []).forEach((n) => { h += '<div class="warn small">' + esc(n) + "</div>"; });
  GROUP.notes.forEach((n) => { h += '<div class="warn small">' + esc(n) + "</div>"; });
  document.getElementById("cabWarn").innerHTML = h;
}

function featureNote(x) {
  const can = PresetCore.canRedraw(x.f);
  if (x.suppressionMode === "dynamic" || x.f.dynamicSuppression) return "dynamic suppression — Auto / Force on / Force off on preset";
  if (x.f.suppressed) return "suppressed in Part Studio — kept in preset, defaults to OFF";
  if (x.f.sketchLike) return can ? "sketch — drawn again on a plane you pick" : "sketch — no drawing in code, so not copied";
  if (!x.f.isCustom) {
    const pc = PresetCore.plainCopyable(x.f);
    return pc.ok ? "Onshape " + x.f.fn + " — copied as built when ticked" : "Onshape " + x.f.fn + " — cannot be copied (" + pc.why + ")";
  }
  return "";
}

function firstSketchIndex() {
  for (let i = 0; i < FX.length; i++) if (FX[i].f.sketchLike && PresetCore.canRedraw(FX[i].f)) return i;
  return -1;
}

function allIds() { return FX.map((x) => x.f.fid); }
function incIds() { return FX.filter((x) => x.include && (!x.f.sketchLike || PresetCore.canRedraw(x.f))).map((x) => x.f.fid); }

const SCALAR = { length: 1, angle: 1, int: 1, number: 1, bool: 1, string: 1, enum: 1 };

function sketchDimsHtml(x, i, all, flt) {
  let rows = "";
  const fromSizes = !!PresetCore.sizeDrivenSketches(FX)[x.f.fid];
  x.rows.forEach((r, j) => {
    if (!r.isSketchDim) return;
    if (flt && (r.label + " " + PresetCore.displayValue(r)).toLowerCase().indexOf(flt) < 0) return;
    const can = PresetCore.sketchDimCanTick(r) && !fromSizes;
    const on = !!r.expose && !fromSizes;
    rows +=
      '<div class="ov ov-dim"><span>' + esc(r.label) + " = " + esc(PresetCore.displayValue(r))
      + (r.note ? '<span class="note">' + esc(r.note) + "</span>" : "")
      + (fromSizes ? '<span class="note">drawn from the size variables, so its own dimension is not used</span>' : "")
      + '</span><span class="adj">'
      + (can ? '<label><input type="checkbox" ' + (on ? "checked" : "") + ' onchange="setExp(' + i + "," + j + ',this.checked)"> Adjustable</label>' : "");
    if (on && can) {
      rows += '<span class="lab"><input type="text" value="' + esc(r.label) + '" onchange="FX[' + i + "].rows[" + j + '].label=this.value" title="Label in the preset"></span>';
    }
    rows += "</span></div>";
  });
  return rows
    ? '<div class="overrides"><h3>Sketch dimensions</h3><div class="note small">Tick Adjustable to get a box for a dimension on the preset. On a side-profile sketch, height, run, and angle dimensions automatically become adjustable boxes.</div>' + rows + "</div>"
    : "";
}

function tickChangesNothing(i, j, k) {
  try {
    const r = k == null ? FX[i].rows[j] : FX[i].rows[j].itemRows[k];
    const G = () => PresetCore.generate({ name: "Preset", typeName: "Preset", imports: P.imports, version: P.version, features: FX, tables: TABLES, where: "auto" }).code;
    const e0 = r.expose, k0 = r.keep, l0 = r.label, base = G();
    let same = true;
    const ids = incIds(), A = allIds();
    const cur = (k == null && (r.kind === "query" || r.kind === "pickArray"))
      ? PresetCore.isExposed(r, r.kind === "query" ? PresetCore.queryStatus(r, ids, A) : PresetCore.arrayStatus(r, ids, A))
      : !!r.expose;
    r.expose = !cur;
    if (r.expose && r.keep === false) r.keep = true;
    if (G() !== base) same = false;
    if (same && r.expose) { r.label = String(l0) + " zz"; if (G() !== base) same = false; r.label = l0; }
    r.expose = e0; r.keep = k0; r.label = l0;
    if ((same && k == null && r.kind !== "query" && r.kind !== "pickArray") || (same && k != null)) {
      r.keep = k0 === false;
      if (r.keep === false) r.expose = false;
      if (G() !== base) same = false;
      r.keep = k0; r.expose = e0;
    }
    return same;
  } catch {
    return false;
  }
}

function noopTick(i, j, k) {
  const key = i + "/" + j + "/" + (k == null ? "" : k);
  if (!(key in NOOPCACHE)) NOOPCACHE[key] = tickChangesNothing(i, j, k);
  return NOOPCACHE[key];
}

function itemRowsHtml(x, i, all, flt, ids) {
  let out = "";
  x.rows.forEach((r, j) => {
    if (!r.itemRows || !r.itemRows.length) return;
    if (PresetCore.arrayStatus(r, ids, allIds()).status === "pick") return;
    let lines = "";
    r.itemRows.forEach((ir, k) => {
      if (ir.internal) return;
      const show = PresetCore.isListed(ir);
      if (!show && !all) return;
      const cap = PresetCore.niceCaption(ir, x.f.name);
      if (flt && (ir.key + " " + cap).toLowerCase().indexOf(flt) < 0) return;
      const canTick = !(ir.kind === "enum" && !ir.canExpose);
      const on = !!ir.expose;
      const why = (show && ir.isDefault === true && ir.activeInput)
        ? '<span class="note">in use (default ' + esc(ir.defShown || ir.defText) + "), switched on by " + esc((ir.activeBy || []).join(", ")) + "</span>"
        : (show && ir.defText ? '<span class="note">was default ' + esc(ir.defShown || ir.defText) + "</span>"
          : (!show ? '<span class="note">' + (ir.offByToggle ? "switch is off in dialog" : "tool default") + "</span>" : ""));
      lines += '<div class="ov"><input type="checkbox" title="Keep this value in the preset" ' + (ir.keep === false ? "" : "checked") + ' onchange="setItemKeep(' + i + "," + j + "," + k + ',this.checked)"><span>' + esc(cap) + why + "</span>";
      lines += '<span class="adj">' + (canTick ? '<label><input type="checkbox" ' + (on ? "checked" : "") + ' onchange="setItemExp(' + i + "," + j + "," + k + ',this.checked)"> Adjustable</label>' : "");
      if (on && canTick) lines += '<span class="lab"><input type="text" value="' + esc(ir.label) + '" onchange="FX[' + i + "].rows[" + j + "].itemRows[" + k + '].label=this.value" title="Label in the preset"></span>';
      lines += "</span></div>";
    });
    if (lines) out += '<div class="overrides"><h3>' + esc(r.listName || r.key) + " (settings inside the list)</h3>" + lines + "</div>";
  });
  return out;
}

function renderDetails() {
  NOOPCACHE = {};
  const flt = (document.getElementById("flt").value || "").toLowerCase();
  const all = document.getElementById("showall").checked;
  const ids = incIds();
  let h = "";
  const firstSk = firstSketchIndex();

  FX.forEach((x, i) => {
    if (x.f.fn === "cabinetJobSettings") {
      if (i === FX.findIndex((y) => y.f.fn === "cabinetJobSettings")) {
        h += '<div class="feat dropped"><span class="note">Job Settings is never copied into a preset: the cabinet uses the Job Settings of the Part Studio you put the preset in.</span></div>';
      }
      return;
    }
    const can = PresetCore.canRedraw(x.f);
    const note = featureNote(x);
    let tag = "";
    if (x.f.sketchLike && can) tag = i === firstSk ? " (base sketch)" : " (sketch)";
    h += '<div class="feat' + (x.include ? "" : " dropped") + '">';
    h += '<label class="top"><input type="checkbox" ' + (x.include ? "checked" : "") + (x.f.sketchLike && !can ? " disabled" : "") + ' onchange="FX[' + i + '].include=this.checked;renderDetails()"><span>' + esc(x.f.name) + esc(tag);
    if (note) h += '<span class="note">' + esc(note) + "</span>";
    h += "</span></label>";
    if (!x.include) { h += "</div>"; return; }

    if (!x.f.sketchLike) {
      const sm = x.suppressionMode || (x.f.dynamicSuppression ? "dynamic" : (x.f.suppressed ? "checkbox" : "none"));
      const smExpr = x.dynamicSuppressionExpr != null ? x.dynamicSuppressionExpr : (x.f.dynamicSuppression || "");
      h += '<div class="supp-bar">Suppression: <select onchange="setSupp(' + i + ',this.value)">'
        + '<option value="none"' + (sm === "none" ? " selected" : "") + ">Always on</option>"
        + '<option value="checkbox"' + (sm === "checkbox" ? " selected" : "") + ">Checkbox (starts OFF)</option>"
        + '<option value="dynamic"' + (sm === "dynamic" ? " selected" : "") + ">Dynamic (AUTO / ON / OFF)</option>"
        + "</select>";
      if (sm === "checkbox") {
        const smLab = x.suppressionLabel != null ? x.suppressionLabel : ("Include " + x.f.name);
        h += ' Label: <input type="text" size="24" value="' + esc(smLab) + '" placeholder="Checkbox label in dialog" onchange="setSuppLabel(' + i + ',this.value)">';
      }
      if (sm === "dynamic") {
        const smPol = x.dynamicSuppressionPolarity || x.f.dynamicSuppressionPolarity || "unsuppressed";
        h += ' <select onchange="setSuppPol(' + i + ',this.value)"><option value="unsuppressed"' + (smPol !== "suppressed" ? " selected" : "") + '>Unsuppressed if</option><option value="suppressed"' + (smPol === "suppressed" ? " selected" : "") + '>Suppressed if</option></select> <input type="text" size="24" value="' + esc(smExpr) + '" placeholder="e.g. #Dinette_Ext_Top==1" onchange="setSuppExpr(' + i + ',this.value)">';
      }
      h += "</div>";
    }

    if (x.f.sketchLike) { h += sketchDimsHtml(x, i, all, flt) + "</div>"; return; }

    let ovs = "", extras = "";
    x.rows.forEach((r, j) => {
      if (r.hidden || r.isSketchDim) return;
      if (x.f.fn === "assignVariable" && r.isVarValue && !SCALAR[r.kind]) {
        const fOn = !!r.expose;
        const mExpr = r.text && /'expression'\s*:\s*"([^"]*)"/.exec(r.text);
        const fExprTxt = mExpr ? mExpr[1] : PresetCore.displayValue(r);
        ovs += '<div class="ov"><span></span><span>' + esc(r.label) + " = " + esc(fExprTxt) + '<span class="note">formula kept by default; tick Adjustable to override with a box</span></span>';
        ovs += '<span class="adj"><label><input type="checkbox" ' + (fOn ? "checked" : "") + ' onchange="setExp(' + i + "," + j + ',this.checked)"> Adjustable</label>';
        if (fOn) ovs += '<span class="lab"><input type="text" value="' + esc(r.label) + '" onchange="FX[' + i + "].rows[" + j + '].label=this.value" title="Label in the preset"></span>';
        ovs += "</span></div>";
        return;
      }
      if (flt && (r.key + " " + r.label + " " + PresetCore.displayValue(r)).toLowerCase().indexOf(flt) < 0 && !all) return;
      const isScalar = !!SCALAR[r.kind];
      let st = null, canTick = true, show = true, cell = "", kindOf = "override";
      if (r.kind === "query") {
        st = PresetCore.queryStatus(r, ids, allIds());
        if (st.status === "empty") { show = false; cell = "empty"; kindOf = "hidden"; }
        else if (st.status === "pick") { cell = "pick in the new model"; kindOf = "pick"; }
        else { show = false; cell = "tied to a tool inside the preset"; kindOf = "hidden"; }
      } else if (r.kind === "pickArray") {
        st = PresetCore.arrayStatus(r, ids, allIds());
        if (x.f.fn === "cabinetInterior" && r.key === "items") {
          canTick = false; show = true; cell = "found automatically in the new cabinet (" + r.itemCount + " item" + (r.itemCount === 1 ? "" : "s") + ")"; kindOf = "auto";
        } else {
          canTick = st.status === "pick"; show = st.status === "pick";
          cell = st.status === "pick" ? "list with picks (" + r.itemCount + " items)" : (st.status === "inner" ? "tied to tools inside the preset" : "empty list");
          kindOf = show ? "pick" : "hidden";
        }
      } else if (!isScalar) {
        show = false; canTick = false; cell = "stays locked (" + r.kind + ")"; kindOf = "hidden";
      } else if (r.internal) {
        show = false; canTick = false; cell = PresetCore.displayValue(r) + " (internal)"; kindOf = "hidden";
      } else {
        show = PresetCore.isListed(r); cell = PresetCore.displayValue(r); kindOf = "override";
        if (r.kind === "enum" && !r.canExpose) canTick = false;
      }
      if (!all && !flt && !show) return;
      const on = (r.kind === "query" || r.kind === "pickArray") ? PresetCore.isExposed(r, st) : !!r.expose;
      if (kindOf === "override" || (all && isScalar && !r.internal)) {
        let cap = PresetCore.niceCaption(r, x.f.name);
        if (!show && all) cap = (r.niceName || r.key) + " = " + PresetCore.valueNice(r) + (r.offByToggle ? " (switch is off in dialog)" : " (tool default)");
        const keepNoop = isScalar && !r.defText && !on && !(x.f.fn === "assignVariable" && r.isVarValue);
        const roomTypedNoop = x.f.fn === "cabinetShape" && r.key === "roomTyped" && noopTick(i, j);
        const def = isScalar && r.defText ? " default " + (r.defShown || r.defText) : "";
        const why = (show && r.isDefault === true && r.activeInput)
          ? '<span class="note">in use (default ' + esc(r.defShown || r.defText) + "), switched on by " + esc((r.activeBy || []).join(", ")) + "</span>"
          : (def && show ? '<span class="note">was' + esc(def) + "</span>" : "");
        ovs += '<div class="ov">' + ((keepNoop || roomTypedNoop) ? "<span></span>" : '<input type="checkbox" title="Keep this value in the preset" ' + (r.keep === false ? "" : "checked") + ' onchange="setKeep(' + i + "," + j + ',this.checked)">') + "<span>" + esc(cap) + why + "</span>";
        ovs += '<span class="adj">' + ((canTick && !roomTypedNoop) ? '<label><input type="checkbox" ' + (on ? "checked" : "") + ' onchange="setExp(' + i + "," + j + ',this.checked)"> Adjustable</label>' : "");
        if (on && canTick && !roomTypedNoop) ovs += '<span class="lab"><input type="text" value="' + esc(r.label) + '" onchange="FX[' + i + "].rows[" + j + '].label=this.value" title="Label in the preset"></span>';
        ovs += "</span></div>";
      } else {
        let pickNoop = (x.f.fn === "cabinetShape" && r.key === "roomRef") || !x.f.isCustom;
        if (!pickNoop && canTick && x.f.fn === "cabinetShape" && (r.key === "extendParts" || r.key === "trimStops")) pickNoop = noopTick(i, j);
        if (r.key === "roomRef" && x.f.fn === "cabinetShape" && kindOf === "pick") cell = "optional Room marker box on the preset";
        extras += '<div class="pick-row"><label>' + (canTick && !pickNoop ? '<input type="checkbox" ' + (on ? "checked" : "") + ' onchange="setExp(' + i + "," + j + ',this.checked)"> ' : "") + esc(r.key) + ": " + esc(cell) + "</label></div>";
      }
    });
    const itemsHtml = itemRowsHtml(x, i, all, flt, ids);
    if (ovs) h += '<div class="overrides"><h3>Values changed from the default</h3>' + ovs + "</div>";
    else if (!all && !flt && !extras && !itemsHtml) h += '<div class="overrides"><div class="note">No values were changed from the tool\'s default.</div></div>';
    h += itemsHtml;
    if (extras) h += extras;
    h += "</div>";
  });

  document.getElementById("tools").innerHTML = h || '<div class="dim">No features found.</div>';
  document.getElementById("details").innerHTML = "";
  renderOutsideTies();
}

function renderOutsideTies() {
  const box = document.getElementById("outsideTiesBox");
  if (!box || !PresetCore.outsideTies) return;
  const ot = PresetCore.outsideTies(FX, TABLES);
  if (!ot.ties.length) {
    box.style.display = "none";
    box.innerHTML = "";
    return;
  }
  box.style.display = "";
  let h = '<div class="ties-head"><b>Outside ties &mdash; name the pick boxes (' + ot.ties.length + ')</b>'
    + '<span class="small dim">These tie to objects outside this preset. Each becomes a pick box on the preset in Onshape.</span></div>';
  ot.ties.forEach((t) => {
    const val = TIE_NAMES[t.key] != null ? TIE_NAMES[t.key] : "";
    const askTxt = t.kindTitle + (t.detail ? " (" + t.detail + ")" : "");
    const reqBadge = t.required
      ? '<span class="badge badge-new">Required pick</span>'
      : '<span class="badge badge-kind">Optional pick</span>';
    h += '<div class="tie-row">'
      + '<div class="tie-meta">'
      + '<div class="tie-ask"><b>Asks for: ' + esc(askTxt) + '</b>' + reqBadge + '</div>'
      + '<div class="small">Tied to: <b>' + esc(t.tiedFeatures.join(", ")) + '</b>'
      + (t.fromFeatures.length ? ' <span class="dim">&middot; from ' + esc(t.fromFeatures.join(", ")) + '</span>' : '')
      + '</div></div>'
      + '<div class="tie-input">'
      + '<input type="text" class="tie-name-in" data-tie-key="' + esc(t.key) + '" value="' + esc(val) + '" placeholder="e.g. Water Heater Cutout Reference" />'
      + '<div class="small dim">Blank uses: ' + esc(t.defaultLabel) + '</div>'
      + '</div></div>';
  });
  box.innerHTML = h;
  box.querySelectorAll(".tie-name-in").forEach((inp) => {
    inp.addEventListener("input", () => {
      TIE_NAMES[inp.getAttribute("data-tie-key")] = inp.value;
    });
  });
}

function setItemExp(i, j, k, v) { const r = FX[i].rows[j].itemRows[k]; r.expose = v; if (v && r.keep === false) r.keep = true; renderDetails(); }
function setItemKeep(i, j, k, v) { const r = FX[i].rows[j].itemRows[k]; r.keep = v; if (!v) r.expose = false; renderDetails(); }
function setSupp(i, v) { FX[i].suppressionMode = v; renderDetails(); }
function setSuppExpr(i, v) {
  const mU = /^(?:unsuppressed\s+if|run\s+(?:if|when))\s*:?\s*/i.exec(v || "");
  const mS = /^(?:suppressed?\s+(?:if|when))\s*:?\s*/i.exec(v || "");
  if (mU) { FX[i].dynamicSuppressionPolarity = "unsuppressed"; v = v.slice(mU[0].length).trim(); renderDetails(); }
  else if (mS) { FX[i].dynamicSuppressionPolarity = "suppressed"; v = v.slice(mS[0].length).trim(); renderDetails(); }
  FX[i].dynamicSuppressionExpr = v;
}
function setSuppPol(i, v) { FX[i].dynamicSuppressionPolarity = v; }
function setSuppLabel(i, v) { FX[i].suppressionLabel = v; }
function setExp(i, j, v) { const r = FX[i].rows[j]; r.expose = v; if (v && r.keep === false) r.keep = true; renderDetails(); }
function setKeep(i, j, v) { const r = FX[i].rows[j]; r.keep = v; if (!v) r.expose = false; renderDetails(); }

function importDynSupp() {
  const raw = (document.getElementById("dynSrc").value || "").trim();
  const info = document.getElementById("dynImportInfo");
  if (!raw) { info.textContent = " Paste Part Studio features JSON or previous preset code first."; return; }
  const rules = extractDynSuppRules(raw);
  const applied = mergeDynSuppIntoFX(FX, rules);
  renderDetails();
  info.textContent = applied
    ? ` Merged ${applied} dynamic suppression rule(s).`
    : " No matching dynamic suppression rules found for this cabinet.";
}

function quick(names) {
  FX.forEach((x) => {
    x.rows.forEach((r) => {
      if (names === null) { r.expose = (r.kind === "query" || r.kind === "pickArray") ? null : false; return; }
      if (names.indexOf(r.key) >= 0 && r.kind === "length") r.expose = true;
    });
  });
  renderDetails();
}

function notesHtml(notes) {
  let red = "";
  const yellow = [];
  (notes || []).forEach((n) => {
    if (/^(PROBLEM|NOT COPIED):/.test(n)) red += '<div class="prob small">' + esc(n) + "</div>";
    else yellow.push(n);
  });
  let h = red;
  if (yellow.length) {
    h += '<details class="notes-toggle"><summary>Build notes (' + yellow.length + ")</summary>";
    yellow.forEach((n) => { h += '<div class="warn small">' + esc(n) + "</div>"; });
    h += "</details>";
  }
  return h;
}

function make() {
  if (!P) return;
  const autoV = PresetCore.autoVariables(FX);
  const name = document.getElementById("pname").value || "Preset";
  const res = PresetCore.generate({ name, typeName: name, imports: P.imports, version: P.version, features: FX, tables: TABLES, where: "auto", outsideTieNames: TIE_NAMES });
  if (autoV.length) res.notes.unshift("Kept automatically because a tool reads it: " + autoV.join(", ") + ".");
  LAST = res.code;
  document.getElementById("out").value = res.code;
  let h = '<div class="card small"><b>' + res.features + " tools, " + res.params + " boxes in the dialog.</b> Copy into a new Feature Studio tab (0 API calls).</div>";
  h += notesHtml(res.notes);
  document.getElementById("notes").innerHTML = h;
}

async function copyText(textareaId, infoId) {
  const o = document.getElementById(textareaId);
  const info = document.getElementById(infoId);
  try {
    if (navigator.clipboard && o.value) {
      await navigator.clipboard.writeText(o.value);
      info.textContent = " Copied.";
      return;
    }
  } catch {}
  o.select();
  try { document.execCommand("copy"); info.textContent = " Copied."; }
  catch { info.textContent = " Select all and copy by hand."; }
}

function downloadFs(nameId, textareaId) {
  const n = ((document.getElementById(nameId).value || "preset").replace(/[^A-Za-z0-9]+/g, "_")) + ".fs";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([document.getElementById(textareaId).value], { type: "text/plain" }));
  a.download = n;
  a.click();
}

// ---------- Update an existing preset UI ----------
function setMode(m) {
  document.getElementById("makePane").style.display = m === "make" ? "" : "none";
  document.getElementById("updatePane").style.display = m === "update" ? "" : "none";
  document.getElementById("tabMake").className = "mode-tab" + (m === "make" ? " active" : "");
  document.getElementById("tabUpdate").className = "mode-tab" + (m === "update" ? " active" : "");
}

function moveToUpdate() {
  document.getElementById("updSrc").value = document.getElementById("src").value;
  setMode("update");
  readPreset();
}

function readPreset() {
  const t = document.getElementById("updSrc").value;
  const orig = document.getElementById("updOrigSrc").value;
  const info = document.getElementById("updReadInfo");
  if (!t.trim()) { info.textContent = " Paste the existing preset code first."; return; }
  try {
    U = PresetCore.parsePresetCode(t, TABLES, orig);
  } catch (e) {
    info.textContent = " Could not read preset: " + e.message;
    return;
  }
  document.getElementById("updName").value = U.typeName || U.fnName;
  const toolCnt = U.steps.filter((s) => !s.isRestoredCandidate && s.kind === "tool").length;
  const skCnt = U.steps.filter((s) => !s.isRestoredCandidate && s.kind === "sketch").length;
  info.textContent = ` Loaded "${U.typeName}" (${toolCnt} cabinet tools, ${skCnt} sketches) — 0 calls.`;
  document.getElementById("updStep2").style.display = "";
  document.getElementById("updOut").value = "";
  document.getElementById("updSummary").innerHTML = "";
  document.getElementById("updNotes").innerHTML = "";
  renderUpdAudit();
  renderUpdOrigNote();
  renderUpdFeatures();
}

async function pullStudioForUpdate() {
  if (!U) {
    document.getElementById("updReadInfo").textContent = " Read the preset code first.";
    return;
  }
  const entry = await pullStudioFeatures({ force: false });
  if (!entry) return;
  const rules = extractDynSuppRules(entry.features);
  const applied = mergeDynSuppIntoUpdate(U, rules);
  renderUpdFeatures();
  document.getElementById("updReadInfo").textContent = applied
    ? ` Merged ${applied} dynamic suppression rule(s) from the open Part Studio.`
    : " Checked open Part Studio (no matching dynamic suppression rules found for this preset).";
}

function renderUpdAudit() {
  const a = U.audit;
  const el = document.getElementById("updAudit");
  if (!a.isOutOfDate) {
    el.innerHTML = '<div class="good-card small"><b>Up to date with the current cabinet tools</b> (version <code>' + esc(a.toolsVersionId || "current") + "</code>). All tool imports and settings match.</div>";
    return;
  }
  let h = '<div class="audit-card small"><b>This preset is out of date with the current cabinet tools:</b><ul>';
  if (a.oldImports.length) {
    a.oldImports.forEach((imp) => {
      h += "<li><b>Older tools version:</b> <code>" + esc(imp.studioName) + "</code> points at <code>" + esc(imp.currentVerId) + "</code> (current is <code>" + esc(imp.targetVerId) + "</code>).</li>";
    });
  }
  a.outOfDateSteps.forEach((s) => {
    const parts = [];
    if (s.missingSettings.length) {
      parts.push("missing " + s.missingSettings.map((m) => "<b>" + esc(m.label) + "</b> (<code>" + esc(m.key) + "</code>, default " + esc(m.defaultShown || m.defaultText) + ")").join(", "));
    }
    if (s.removedSettings.length) {
      parts.push("no longer in tool: " + s.removedSettings.map((m) => "<code>" + esc(m.key) + "</code>").join(", "));
    }
    if (s.badEnumValues.length) {
      parts.push("option no longer valid: " + s.badEnumValues.map((m) => "<b>" + esc(m.label) + "</b> = <code>" + esc(m.value) + "</code>").join(", "));
    }
    h += "<li><b>Step " + s.stepNum + " &mdash; " + esc(s.name) + "</b>: " + parts.join("; ") + ".</li>";
  });
  h += '</ul><div style="margin-top:6px">Pressing <b>Update the preset</b> below updates imports and fills in missing settings at their defaults (0 calls).</div></div>';
  el.innerHTML = h;
}

function renderUpdOrigNote() {
  const oi = U.origInfo;
  const el = document.getElementById("updOrigNote");
  if (!oi.provided) {
    el.innerHTML = "<b>Left-out features:</b> No original Part Studio Show code was pasted. To restore a feature you left out originally, paste the original Show code in the optional box above and press <b>Read preset code</b> again.";
    return;
  }
  let h = "<b>Original Show code loaded</b>" + (oi.matchedCabinet ? " (matched <b>" + esc(oi.matchedCabinet) + "</b>)" : "") + ": ";
  h += oi.restorableCount ? ("found <b>" + oi.restorableCount + "</b> left-out feature(s) below.") : "every feature from that cabinet is already in this preset.";
  (oi.notes || []).forEach((n) => { h += '<div class="warn small" style="margin-top:6px">' + esc(n) + "</div>"; });
  el.innerHTML = h;
}

function updSetStepInc(si, v) { U.steps[si].include = v; renderUpdFeatures(); }
function updSetSupp(si, v) { U.steps[si].suppressionMode = v; renderUpdFeatures(); }
function updSetSuppExpr(si, v) {
  const mU = /^(?:unsuppressed\s+if|run\s+(?:if|when))\s*:?\s*/i.exec(v || "");
  const mS = /^(?:suppressed?\s+(?:if|when))\s*:?\s*/i.exec(v || "");
  if (mU) { U.steps[si].dynamicSuppressionPolarity = "unsuppressed"; v = v.slice(mU[0].length).trim(); renderUpdFeatures(); }
  else if (mS) { U.steps[si].dynamicSuppressionPolarity = "suppressed"; v = v.slice(mS[0].length).trim(); renderUpdFeatures(); }
  U.steps[si].dynamicSuppressionExpr = v;
}
function updSetSuppPol(si, v) { U.steps[si].dynamicSuppressionPolarity = v; }
function updSetSuppLabel(si, v) { U.steps[si].suppLabel = v; }
function updSetRowExp(si, ri, v) { const r = U.steps[si].rows[ri]; r.expose = v; if (v && r.keep === false) r.keep = true; renderUpdFeatures(); }
function updSetRowKeep(si, ri, v) { const r = U.steps[si].rows[ri]; r.keep = v; if (!v) r.expose = false; renderUpdFeatures(); }
function updSetProfExp(si, pi, v) { U.steps[si].profDims[pi].expose = v; renderUpdFeatures(); }

function renderUpdFeatures() {
  if (!U) return;
  const flt = (document.getElementById("updFlt").value || "").toLowerCase();
  const onlyNew = document.getElementById("updOnlyNew").checked;
  const showAll = document.getElementById("updShowAll").checked;
  let html = "";

  U.steps.forEach((s, si) => {
    const isSk = s.kind === "sketch";
    const disabled = isSk || (s.isRestoredCandidate && !s.canRestore);
    const kindLabel = s.isRestoredCandidate ? "Left out before" : (isSk ? "Sketch" : (s.kind === "tool" ? "Cabinet tool" : "Onshape feature"));
    const badgeCls = s.isRestoredCandidate ? "badge badge-restore" : "badge badge-kind";
    let rowsHtml = "";

    if (s.include && s.profDims && s.profDims.length && !onlyNew) {
      s.profDims.forEach((pd, pi) => {
        if (flt && (pd.paramName + " " + pd.label).toLowerCase().indexOf(flt) < 0) return;
        rowsHtml += '<div class="ov"><span></span><span><b>' + esc(pd.label) + '</b> <span class="dim">(' + esc(pd.defaultExpr) + ')</span> <span class="badge badge-adj">Profile dim</span></span>'
          + '<span class="adj"><label><input type="checkbox" ' + (pd.expose ? "checked" : "") + ' onchange="updSetProfExp(' + si + "," + pi + ',this.checked)"> Adjustable</label>';
        if (pd.expose) rowsHtml += '<span class="lab"><input type="text" value="' + esc(pd.label) + '" onchange="U.steps[' + si + "].profDims[" + pi + '].label=this.value" title="Label in the preset dialog"></span>';
        rowsHtml += "</span></div>";
      });
    }

    if (s.include && s.rows && s.rows.length) {
      s.rows.forEach((r, ri) => {
        if (r.locked || r.internal) return;
        if (onlyNew && !r.isNewFromTool && !r.isRemovedInTool && !r.isBadEnum) return;
        const listed = r.expose || r.isNewFromTool || !r.isDefault || r.isRemovedInTool || r.isBadEnum || (!r.offByToggle && r.activeInput);
        if (!onlyNew && !showAll && !listed) return;
        const cap = r.dialogName || r.label || r.key;
        const valShown = PresetCore.displayValue(r);
        if (flt && (r.key + " " + cap + " " + valShown).toLowerCase().indexOf(flt) < 0) return;
        let tags = "";
        if (r.isNewFromTool) tags += '<span class="badge badge-new">New from tool update</span>';
        if (r.expose) tags += '<span class="badge badge-adj">Adjustable</span>';
        let note = "";
        if (r.isNewFromTool) note = '<span class="note">missing in preset &mdash; added at default ' + esc(valShown) + "</span>";
        else if (!r.isDefault && r.defShown) note = '<span class="note">default ' + esc(r.defShown) + "</span>";
        else if (r.offByToggle) note = '<span class="note">switch is off in dialog</span>';
        else if (r.isDefault) note = '<span class="note">tool default</span>';
        rowsHtml += '<div class="ov"><input type="checkbox" title="Keep this value" ' + (r.keep === false ? "" : "checked") + ' onchange="updSetRowKeep(' + si + "," + ri + ',this.checked)">'
          + "<span><b>" + esc(cap) + "</b>: " + esc(valShown) + tags + note + "</span>"
          + '<span class="adj">' + (r.canExpose ? '<label><input type="checkbox" ' + (r.expose ? "checked" : "") + ' onchange="updSetRowExp(' + si + "," + ri + ',this.checked)"> Adjustable</label>' : '<span class="dim small">fixed</span>');
        if (r.expose && r.canExpose) {
          rowsHtml += '<span class="lab"><input type="text" value="' + esc(r.label) + '" onchange="U.steps[' + si + "].rows[" + ri + '].label=this.value" title="Label in the preset dialog"></span>';
        }
        rowsHtml += "</span></div>";
      });
    }

    if (onlyNew && !rowsHtml) return;

    html += '<div class="feat"><div class="bar"><label><input type="checkbox" ' + (s.include ? "checked" : "") + " " + (disabled ? "disabled" : "") + ' onchange="updSetStepInc(' + si + ',this.checked)"> <b>' + esc(s.name) + '</b></label><span class="' + badgeCls + '">' + esc(kindLabel) + "</span>";
    if (isSk) html += '<span class="small dim">(sketch kept in preset)</span>';
    if (s.isRestoredCandidate && !s.canRestore) html += '<span class="small dim">' + esc(s.cannotRestoreWhy) + "</span>";
    html += "</div>";

    if (s.include && !isSk) {
      html += '<div class="supp-bar">Suppression: <select onchange="updSetSupp(' + si + ',this.value)">'
        + '<option value="none"' + (s.suppressionMode === "none" ? " selected" : "") + ">Always on</option>"
        + '<option value="checkbox"' + (s.suppressionMode === "checkbox" ? " selected" : "") + ">Checkbox (starts OFF)</option>"
        + '<option value="dynamic"' + (s.suppressionMode === "dynamic" ? " selected" : "") + ">Dynamic (AUTO / ON / OFF)</option>"
        + "</select>";
      if (s.suppressionMode === "checkbox") {
        const uLab = (s.suppLabel != null && s.suppLabel !== "") ? s.suppLabel : ("Include " + s.name);
        html += ' Label: <input type="text" size="24" value="' + esc(uLab) + '" placeholder="Checkbox label in dialog" onchange="updSetSuppLabel(' + si + ',this.value)">';
      }
      if (s.suppressionMode === "dynamic") {
        const uPol = s.dynamicSuppressionPolarity || "unsuppressed";
        html += ' <select onchange="updSetSuppPol(' + si + ',this.value)"><option value="unsuppressed"' + (uPol === "unsuppressed" ? " selected" : "") + '>Unsuppressed if</option><option value="suppressed"' + (uPol === "suppressed" ? " selected" : "") + '>Suppressed if</option></select> <input type="text" size="24" value="' + esc(s.dynamicSuppressionExpr || "") + '" placeholder="e.g. #Dinette_Ext_Top==1" onchange="updSetSuppExpr(' + si + ',this.value)">';
      }
      html += "</div>";
    }
    if (rowsHtml) html += '<div class="overrides" style="margin-top:6px">' + rowsHtml + "</div>";
    html += "</div>";
  });

  document.getElementById("updFeatures").innerHTML = html || '<div class="small dim">No settings match the current filter.</div>';
}

function doUpdatePreset() {
  if (!U) return;
  const res = PresetCore.updatePreset(U, { name: document.getElementById("updName").value || U.typeName, tables: TABLES });
  document.getElementById("updOut").value = res.code;
  const sm = res.summary;
  const parts = [];
  if (sm.importsUpdated) parts.push(sm.importsUpdated + " tool import(s) updated to current version");
  if (sm.importsAdded) parts.push(sm.importsAdded + " tool import(s) added");
  if (sm.settingsAdded) parts.push(sm.settingsAdded + " missing tool setting(s) filled in at defaults");
  if (sm.madeAdjustable) parts.push(sm.madeAdjustable + " value(s) made Adjustable");
  if (sm.madeFixed) parts.push(sm.madeFixed + " value(s) made fixed");
  if (sm.suppressionChanged) parts.push(sm.suppressionChanged + " suppression change(s)");
  if (sm.stepsRestored) parts.push(sm.stepsRestored + " left-out feature(s) restored");
  if (sm.stepsRemoved) parts.push(sm.stepsRemoved + " feature(s) removed");
  document.getElementById("updSummary").innerHTML =
    '<div class="good-card small"><b>Updated preset ready</b> (' + res.features + " steps, " + res.params + " dialog boxes, 0 calls). "
    + (parts.length ? parts.join("; ") + "." : "No structural changes needed.") + "</div>";
  document.getElementById("updNotes").innerHTML = notesHtml(res.notes);
}

// ---------- Wire DOM events ----------
document.getElementById("tabMake").addEventListener("click", () => setMode("make"));
document.getElementById("tabUpdate").addEventListener("click", () => setMode("update"));
document.getElementById("btnReadCode").addEventListener("click", readCode);
document.getElementById("btnPullStudio").addEventListener("click", () => pullStudioFeatures({ force: true }));
document.getElementById("btnImportDyn").addEventListener("click", importDynSupp);
document.getElementById("cabSel").addEventListener("change", (e) => pickCabinet(e.target.value));
document.getElementById("pname").addEventListener("input", () => { NAMEEDITED = true; });
document.getElementById("flt").addEventListener("input", renderDetails);
document.getElementById("showall").addEventListener("change", renderDetails);
document.getElementById("btnMake").addEventListener("click", make);
document.getElementById("btnCopyOut").addEventListener("click", () => copyText("out", "copyInfo"));
document.getElementById("btnDlOut").addEventListener("click", () => downloadFs("pname", "out"));

document.querySelectorAll("[data-quick]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const q = btn.dataset.quick;
    if (q === "width") quick(["cabWidth", "width"]);
    else if (q === "height") quick(["cabHeight", "height"]);
    else if (q === "depth") quick(["cabDepth", "depth"]);
    else if (q === "whd") quick(["cabWidth", "width", "cabHeight", "height", "cabDepth", "depth"]);
    else if (q === "none") quick(null);
  });
});

document.getElementById("btnReadPreset").addEventListener("click", readPreset);
document.getElementById("btnUpdPullStudio").addEventListener("click", pullStudioForUpdate);
document.getElementById("updFlt").addEventListener("input", renderUpdFeatures);
document.getElementById("updOnlyNew").addEventListener("change", renderUpdFeatures);
document.getElementById("updShowAll").addEventListener("change", renderUpdFeatures);
document.getElementById("btnDoUpdate").addEventListener("click", doUpdatePreset);
document.getElementById("btnCopyUpd").addEventListener("click", () => copyText("updOut", "updCopyInfo"));
document.getElementById("btnDlUpd").addEventListener("click", () => downloadFs("updName", "updOut"));

Object.assign(window, {
  readCode, pickCabinet, importDynSupp, make, setMode, moveToUpdate, readPreset, doUpdatePreset,
  renderDetails, renderUpdFeatures, quick,
  setItemExp, setItemKeep, setSupp, setSuppExpr, setSuppPol, setSuppLabel, setExp, setKeep,
  updSetStepInc, updSetSupp, updSetSuppExpr, updSetSuppPol, updSetSuppLabel, updSetRowExp, updSetRowKeep, updSetProfExp,
});
Object.defineProperties(window, {
  FX: { get: () => FX, configurable: true },
  GROUP: { get: () => GROUP, configurable: true },
  U: { get: () => U, configurable: true },
  PANEL_STATE: { get: () => state, configurable: true },
});

loadSession();
