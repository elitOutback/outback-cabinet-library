/**
 * Preset browse, insert, save, publish, regenerate, and why.
 * Onshape is only reached through ctx.onshapeJson / ctx.runScript, which count calls.
 */
import { assertSaveTarget } from "./access.mjs";
import { firstString } from "./fs-parse.mjs";
import { HttpError } from "./http-error.mjs";
import { publicLibrary } from "./library-view.mjs";
import { isOnshapeId } from "./onshape-url.mjs";
import { isShopCopy } from "./preset-core/fingerprint.mjs";
import core, { presetTables } from "./preset-core/preset_core.mjs";
import { featuresToShow } from "./preset-core/showcode-from-features.mjs";
import { thumbnailSvg } from "./preset-core/thumbnail-svg.mjs";
import { say } from "./shop-words.mjs";
import { fillMissingBoxes, tablesWithBoxes, toolBoxes } from "./tool-boxes.mjs";

const SERIALIZATION_VERSION = "1.1.8";

function assertShopCore(ctx) {
  if (isShopCopy || ctx.deps.allowUnverifiedCore) return;
  throw new HttpError(400, say.coreMismatch);
}

function sourceKey(source) {
  return `preset-source:${source.documentId}:${source.workspaceId}:${source.elementId}`;
}

async function readSource(ctx, source, hinted) {
  const key = sourceKey(source);
  if (hinted) {
    const saved = await ctx.db.cacheGet(key);
    if (saved?.payload?.microversion === hinted && Array.isArray(saved.payload.features)) return saved.payload;
  }
  const payload = await ctx.onshapeJson(
    `/partstudios/d/${source.documentId}/w/${source.workspaceId}/e/${source.elementId}/features?rollbackBarIndex=-1&noSketchGeometry=false`,
  );
  const stored = {
    microversion: payload?.sourceMicroversion || "",
    features: payload?.features || [],
    featureStates: payload?.featureStates || {},
  };
  await ctx.db.cachePut(key, stored.microversion || "read", stored);
  return stored;
}

async function loadTools(ctx, { fresh = false } = {}) {
  const documentId = ctx.toolsDocumentId();
  const versions = await ctx.documentVersions(documentId, { fresh });
  const latest = (versions || []).find((row) => row.name) || versions?.[0];
  if (!latest?.id) throw new HttpError(502, "The tools document has no saved version. Create a version of the cabinet tools, then try again.");
  const elements = await ctx.versionElements(documentId, latest.id);
  return { documentId, versionId: latest.id, name: latest.name || latest.id, elements: elements || [] };
}

function studioLabel(file) {
  return String(file || "").replace(/^\d+_/, "").replace(/\.fs$/, "").replace(/_/g, " ");
}

/** Pin each tool the Part Studio uses to the current tools version, matched by tab id, then by name. */
function buildToolImports(parsed, tools) {
  const elements = tools.elements || [];
  const byId = new Map(elements.map((row) => [row.id, row]));
  const map = {};
  const missing = [];
  const needed = new Map();
  for (const feature of parsed.features || []) {
    const file = presetTables.toolStudio?.[feature.fn];
    const id = file && presetTables.studios?.[file];
    if (file && id) needed.set(id, file);
  }
  for (const [id, file] of needed) {
    const label = studioLabel(file);
    let tab = byId.get(id);
    if (!tab) {
      tab = elements.find((row) => {
        const name = String(row.name || "").toLowerCase();
        return name === label || name.endsWith(label);
      });
    }
    if (!tab) {
      missing.push(label);
      continue;
    }
    map[id] = {
      documentId: tools.documentId,
      versionId: tools.versionId,
      microversion: tab.microversionId,
      elementId: tab.id,
    };
  }
  return { map, missing: [...new Set(missing)] };
}

function featureRows(parsed) {
  return (parsed.features || []).filter((feature) => feature.callee).map((feature) => ({
    f: feature,
    rows: core.buildRows(feature, presetTables),
    include: false,
  }));
}

function toolNamesOf(parsed) {
  return [...new Set((parsed?.features || []).map((feature) => feature.fn).filter(Boolean))];
}

/**
 * The one place a preset's code is generated (Save and Update presets both use it). The tools' box list fills every box
 * a tool needs that the cabinet did not set: inside list items through the core, at the top of each tool call here.
 */
function generatePreset(options, boxes) {
  const result = core.generate({ ...options, tables: boxes ? tablesWithBoxes(boxes) : presetTables, where: "other" });
  if (!boxes) return result;
  const filled = fillMissingBoxes(result.code, boxes);
  if (filled.filled.length) {
    result.code = filled.code;
    result.notes = [...(result.notes || []), `Filled ${filled.filled.length} box(es) the tools ask for that this cabinet did not set, at the tool's default: ${filled.filled.join(", ")}.`];
  }
  return result;
}

/** What a preset row points at, kept so the shop can go back to it (the pack version it names stays in Onshape). */
function snapshotOf(row, now) {
  if (!row?.namespace) return null;
  return {
    code: row.code,
    manifest: row.manifest,
    feature_type: row.feature_type,
    pack_id: row.pack_id,
    version_id: row.version_id,
    element_microversion: row.element_microversion,
    namespace: row.namespace,
    tools_version_id: row.tools_version_id,
    default_values: row.default_values,
    at: (now instanceof Date ? now : new Date()).toISOString(),
  };
}

function blocking(notes) {
  return (notes || []).filter((note) => /^PROBLEM\b/i.test(String(note)));
}

function stdVersionOf(parsed, code) {
  const fromCode = /^FeatureScript (\d+);/.exec(code || "");
  const value = Number(fromCode?.[1] || parsed?.version);
  return Number.isFinite(value) && value > 0 ? value : 3132;
}

function newShortId() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 8);
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function versionName(who, names, now) {
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())} ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`;
  return `Presets ${stamp} ${who} ${names.join(", ")}`.slice(0, 200);
}

function packTabName(index) {
  return `Presets pack ${pad(index)} (panel - do not edit)`;
}

function defaultsFrom(manifest) {
  const values = {};
  for (const param of manifest?.params || manifest?.parameters || []) {
    if (param.type === "query") continue;
    if (param.default !== undefined) values[param.id] = param.default;
  }
  return values;
}

function cabinetSummary(cabinet) {
  const count = cabinet.fids?.length || 0;
  return {
    id: cabinet.id,
    ordinal: cabinet.ordinal,
    number: cabinet.number,
    name: cabinet.name,
    label: `${cabinet.pickLabel || cabinet.label} (${count} feature${count === 1 ? "" : "s"})`,
    featureCount: count,
    notes: cabinet.notes,
    native: cabinet.native,
  };
}

function warningLines(grouped, drafts) {
  const lines = [...(grouped.notes || [])];
  for (const draft of drafts) {
    for (const note of draft.notes || []) lines.push(note);
    for (const note of draft.result?.notes || []) {
      if (String(note).startsWith("NOT COPIED")) lines.push(note);
    }
  }
  return [...new Set(lines)];
}

async function createPack(ctx, tools, workspaceId, stdVersion) {
  const documentId = ctx.presetsDocumentId();
  const index = (await ctx.db.packCount()) + 1;
  const created = await ctx.onshapeJson(`/featurestudios/d/${documentId}/w/${workspaceId}`, {
    method: "POST",
    body: { name: packTabName(index) },
  });
  const elementId = created?.id || created?.elementId;
  if (!isOnshapeId(elementId || "")) throw new HttpError(502, "Onshape did not return the new preset tab.");
  return ctx.db.packUpdate({
    document_id: documentId,
    workspace_id: workspaceId,
    element_id: elementId,
    tools_document_id: tools.documentId,
    tools_version_id: tools.versionId,
    std_version: stdVersion,
    preset_count: 0,
    current_microversion: null,
  });
}

function isNotFoundError(error) {
  if (!error) return false;
  if (Number(error.status) === 404 || Number(error.code) === 404) return true;
  const msg = String(error.message || error);
  return /\b404\b|not found|resource does not exist|element.*deleted/i.test(msg);
}

async function recreatePackTab(ctx, pack, workspaceId) {
  const documentId = ctx.presetsDocumentId();
  const index = (await ctx.db.packCount()) + 1;
  const created = await ctx.onshapeJson(`/featurestudios/d/${documentId}/w/${workspaceId}`, {
    method: "POST",
    body: { name: packTabName(index) },
  });
  const elementId = created?.id || created?.elementId;
  if (!isOnshapeId(elementId || "")) throw new HttpError(502, "Onshape did not return the replacement preset tab.");
  const updated = await ctx.db.packUpdate({
    ...pack,
    workspace_id: workspaceId,
    element_id: elementId,
    current_microversion: null,
  });
  return updated || { ...pack, workspace_id: workspaceId, element_id: elementId, current_microversion: null };
}

async function writePack(ctx, pack, workspaceId, codes) {
  const packed = core.packPresets(codes);
  if (packed.problems.length) throw new HttpError(400, say.problem(packed.problems));
  const documentId = ctx.presetsDocumentId();
  const postTab = async (elementId) => {
    await ctx.onshapeJson(`/featurestudios/d/${documentId}/w/${workspaceId}/e/${elementId}`, {
      method: "POST",
      body: {
        contents: packed.code,
        serializationVersion: SERIALIZATION_VERSION,
        rejectMicroversionSkew: false,
      },
    });
  };
  try {
    await postTab(pack.element_id);
  } catch (error) {
    if (isNotFoundError(error)) {
      const recovered = await recreatePackTab(ctx, pack, workspaceId);
      pack.element_id = recovered.element_id;
      pack.workspace_id = recovered.workspace_id;
      pack.current_microversion = null;
      try {
        await postTab(pack.element_id);
      } catch (retryError) {
        if (retryError instanceof HttpError && retryError.message.startsWith("The preset tab")) throw retryError;
        throw new HttpError(502, say.writeFailed(retryError));
      }
      return packed;
    }
    if (error instanceof HttpError && error.message.startsWith("The preset tab")) throw error;
    throw new HttpError(502, say.writeFailed(error));
  }
  return packed;
}

async function publishVersion(ctx, workspaceId, name) {
  const documentId = ctx.presetsDocumentId();
  const version = await ctx.onshapeJson(`/documents/d/${documentId}/versions`, {
    method: "POST",
    // Onshape answers 400 without documentId in the body (live test Dec 8 2026)
    body: { documentId, workspaceId, name },
  });
  const versionId = version?.id;
  if (!isOnshapeId(versionId || "")) throw new HttpError(502, "Onshape did not return the new version.");
  const elements = await ctx.versionElements(documentId, versionId);
  return { versionId, elements };
}

function microversionFor(elements, elementId) {
  const row = (elements || []).find((item) => item.id === elementId);
  return row?.microversionId || null;
}

async function storePreset(ctx, draft, pack, versionId, microversion, status, tools, sourceMeta) {
  const namespace = versionId && microversion
    ? core.presetNamespace({
      documentId: ctx.presetsDocumentId(),
      versionId,
      elementId: pack.element_id,
      microversion,
    })
    : null;
  const originals = sourceMeta.byId;
  const sourceFeatures = draft.sourceFeatures || [];
  const row = await ctx.db.presetUpsert({
    id: crypto.randomUUID(),
    short_id: draft.shortId,
    name: draft.shopName,
    category: sourceMeta.category,
    folder_path: sourceMeta.folderPath,
    feature_type: draft.result.fnName,
    pack_id: pack.id,
    version_id: versionId,
    element_microversion: microversion,
    namespace,
    manifest: draft.result.manifest,
    code: draft.result.code,
    source_kind: "features-json",
    source: sourceFeatures,
    source_ref: {
      documentId: sourceMeta.source.documentId,
      workspaceId: sourceMeta.source.workspaceId,
      elementId: sourceMeta.source.elementId,
      cabinetId: draft.cabinet.id,
      cabinetOrdinal: draft.cabinet.ordinal,
      sourceMicroversion: sourceMeta.microversion,
    },
    group_notes: [...(draft.notes || []), ...(draft.result.notes || []).filter((note) => String(note).startsWith("NOT COPIED"))],
    tools_version_id: tools.versionId,
    thumbnail_svg: thumbnailSvg(sourceFeatures, { name: draft.shopName }),
    default_values: defaultsFrom(draft.result.manifest),
    status,
    problems: status === "needs-version" ? [say.unpublished] : [],
    saved_by: ctx.session.email || ctx.session.name || "",
  });
  return row;
}

async function retargetPack(ctx, pack, versionId, microversion, keepShortIds) {
  const namespace = core.presetNamespace({
    documentId: ctx.presetsDocumentId(),
    versionId,
    elementId: pack.element_id,
    microversion,
  });
  const rows = await ctx.db.presetsInPack(pack.id);
  for (const row of rows) {
    if (keepShortIds.has(row.short_id)) continue;
    await ctx.db.presetUpsert({
      ...row,
      version_id: versionId,
      element_microversion: microversion,
      namespace,
      status: "ready",
    });
  }
  await ctx.db.packUpdate({ ...pack, preset_count: rows.length, current_microversion: microversion });
}

export async function handleLibrary(ctx) {
  const rows = await ctx.db.presetList();
  return publicLibrary(rows, { documentId: ctx.presetsDocumentId() });
}

export async function handleSave(ctx, body) {
  if (!(await ctx.approved())) throw new HttpError(403, say.saveList);
  assertShopCore(ctx);
  const source = body.source || {};
  if (![source.documentId, source.workspaceId, source.elementId].every((id) => isOnshapeId(id || ""))) {
    throw new HttpError(400, say.sourceStudio);
  }
  const aimed = assertSaveTarget({ documentId: body.documentId, presetsDocumentId: ctx.presetsDocumentId() });
  if (!aimed.ok) throw new HttpError(400, aimed.error);

  const read = await readSource(ctx, source, body.sourceMicroversion);
  const show = featuresToShow(read.features, { featureStates: read.featureStates });
  const parsed = core.parseShowCode(show);
  const grouped = core.groupCabinets(parsed);
  const byFeature = new Map((read.features || []).map((feature) => [feature.featureId, feature]));
  const cabinetIds = Array.isArray(body.cabinetIds) ? body.cabinetIds.filter(Boolean) : [];
  function cabinetOptions(cabinet) {
    const rows = featureRows(parsed);
    core.includeFor(rows, grouped, cabinet.id);
    const inputs = [];
    const suppressions = [];
    for (const fx of rows) {
      if (!fx.include) continue;
      if (fx.f.suppressed || fx.f.dynamicSuppression) {
        suppressions.push({
          fid: fx.f.fid,
          featureName: fx.f.name,
          suppressed: !!fx.f.suppressed,
          dynamicSuppression: fx.f.dynamicSuppression || null,
        });
      }
      for (const row of fx.rows || []) {
        if (!core.isScalarRow || !core.isScalarRow(row)) continue;
        if (row.hidden || row.readOnly) continue;
        const caption = core.niceCaption ? core.niceCaption(fx.f, row) : (row.label || row.key);
        const valText = core.displayValue ? core.displayValue(fx.f, row) : String(row.value ?? "");
        inputs.push({
          key: `${fx.f.fid}:${row.key}`,
          fid: fx.f.fid,
          featureName: fx.f.name,
          paramKey: row.key,
          label: caption,
          value: valText,
          changed: core.isChangedFromDefault ? !!core.isChangedFromDefault(fx.f, row) : false,
          exposed: !!row.exposed,
        });
      }
    }
    return { inputs, suppressions };
  }

  if (!cabinetIds.length) {
    return {
      ok: true,
      sourceMicroversion: read.microversion,
      cabinets: grouped.cabinets.map((cabinet) => ({ ...cabinetSummary(cabinet), ...cabinetOptions(cabinet) })),
      warnings: grouped.notes || [],
    };
  }

  const missingCabinet = cabinetIds.find((id) => !grouped.cabinets.some((cabinet) => cabinet.id === id));
  if (missingCabinet) throw new HttpError(400, "One of the chosen cabinets is not in this Part Studio. Load the list again.");

  const tools = await loadTools(ctx);
  const imports = buildToolImports(parsed, tools);
  if (imports.missing.length) throw new HttpError(400, say.missingTool(imports.missing[0]));
  const { boxes } = await toolBoxes(ctx, tools, toolNamesOf(parsed));

  const drafts = [];
  for (const id of cabinetIds) {
    const cabinet = grouped.cabinets.find((item) => item.id === id);
    const rows = featureRows(parsed);
    core.includeFor(rows, grouped, id);
    const opt = body.options?.[id];
    if (opt && typeof opt === "object") {
      if (Array.isArray(opt.excludeFids) && opt.excludeFids.length) {
        const drop = new Set(opt.excludeFids);
        for (const fx of rows) if (drop.has(fx.f.fid)) fx.include = false;
      }
      if (Array.isArray(opt.exposedKeys)) {
        const keep = new Set(opt.exposedKeys);
        for (const fx of rows) {
          if (!fx.include) continue;
          for (const row of fx.rows || []) {
            if (core.isScalarRow && core.isScalarRow(row)) row.exposed = keep.has(`${fx.f.fid}:${row.key}`);
          }
        }
      }
      if (opt.dynamicExpressions && typeof opt.dynamicExpressions === "object") {
        for (const fx of rows) {
          if (Object.prototype.hasOwnProperty.call(opt.dynamicExpressions, fx.f.fid)) {
            fx.dynamicSuppressionExpr = String(opt.dynamicExpressions[fx.f.fid] ?? "");
          }
        }
      }
    }
    const shortId = newShortId();
    const shopName = String(body.names?.[id] || cabinet.name || "Cabinet").trim() || "Cabinet";
    const result = generatePreset({
      name: `Preset C${shortId}`,
      typeName: shopName,
      imports: parsed.imports,
      version: parsed.version,
      features: rows,
      toolImports: imports.map,
    }, boxes);
    if (blocking(result.notes).length) throw new HttpError(400, say.problem(result.notes));
    drafts.push({
      shortId,
      shopName,
      result,
      cabinet,
      notes: cabinet.notes || [],
      sourceFeatures: cabinet.fids.map((fid) => byFeature.get(fid)).filter(Boolean),
    });
  }

  const warnings = warningLines(grouped, drafts);
  if (body.dryRun) {
    return {
      ok: true,
      dryRun: true,
      sourceMicroversion: read.microversion,
      presets: drafts.map((draft) => ({ name: draft.shopName, featureType: draft.result.fnName })),
      warnings,
      notes: drafts.flatMap((draft) => draft.result.notes),
    };
  }

  const workspaceId = await ctx.workspaceId(ctx.presetsDocumentId());
  const stdVersion = stdVersionOf(parsed, drafts[0]?.result.code);
  let pack = await ctx.db.packForTools(tools.versionId, stdVersion, ctx.packSize());
  const slices = [];
  const queue = [...drafts];
  while (queue.length) {
    const room = pack ? ctx.packSize() - Number(pack.preset_count || 0) : 0;
    if (!pack || room <= 0) pack = await createPack(ctx, tools, workspaceId, stdVersion);
    const open = ctx.packSize() - Number(pack.preset_count || 0);
    const slice = queue.splice(0, open);
    const existing = await ctx.db.presetsInPack(pack.id);
    await writePack(ctx, pack, workspaceId, [...existing.map((row) => row.code), ...slice.map((draft) => draft.result.code)]);
    pack = { ...pack, preset_count: Number(pack.preset_count || 0) + slice.length };
    slices.push({ pack, slice, existing });
  }

  const who = ctx.session.name || ctx.session.email || "shop";
  let published;
  try {
    published = await publishVersion(ctx, workspaceId, versionName(who, drafts.map((draft) => draft.shopName), ctx.now));
  } catch {
    const message = say.unpublished;
    const saved = [];
    for (const slice of slices) {
      for (const draft of slice.slice) {
        saved.push(await storePreset(ctx, draft, slice.pack, null, null, "needs-version", tools, {
          byId: new Map(read.features.map((feature) => [feature.featureId, feature])),
          category: body.category || "Cabinets",
          folderPath: Array.isArray(body.folderPath) ? body.folderPath : [],
          source,
          microversion: read.microversion,
        }));
      }
      await ctx.db.packUpdate({ ...slice.pack, preset_count: Number(slice.pack.preset_count || 0) });
    }
    await ctx.db.eventAdd({ kind: "save", status: "needs-version", message, calls: ctx.deps.apiCalls.length, target: source });
    return {
      ok: true,
      status: "needs-version",
      message,
      presets: saved.map((row) => ({ id: row.id, name: row.name, featureType: row.feature_type })),
      warnings,
    };
  }

  const saved = [];
  const sourceMeta = {
    byId: new Map(read.features.map((feature) => [feature.featureId, feature])),
    category: body.category || "Cabinets",
    folderPath: Array.isArray(body.folderPath) ? body.folderPath : [],
    source,
    microversion: read.microversion,
  };
  for (const slice of slices) {
    const microversion = microversionFor(published.elements, slice.pack.element_id);
    const keep = new Set(slice.slice.map((draft) => draft.shortId));
    for (const draft of slice.slice) {
      saved.push(await storePreset(ctx, draft, slice.pack, published.versionId, microversion, "ready", tools, sourceMeta));
      keep.add(draft.shortId);
    }
    await retargetPack(ctx, { ...slice.pack, preset_count: Number(slice.existing.length) + slice.slice.length }, published.versionId, microversion, keep);
  }
  await ctx.db.eventAdd({ kind: "save", status: "ready", message: saved.map((row) => row.name).join(", "), calls: ctx.deps.apiCalls.length, target: source });
  return {
    ok: true,
    status: "ready",
    presets: saved.map((row) => ({ id: row.id, name: row.name, featureType: row.feature_type })),
    warnings,
    notes: drafts.flatMap((draft) => draft.result.notes),
    versionId: published.versionId,
  };
}

function manifestParams(manifest) {
  return manifest?.params || manifest?.parameters || [];
}

function queryPick(id) {
  return [{ btType: "BTMIndividualQuery-138", deterministicIds: [id] }];
}

function placementValues(body, manifest) {
  const values = { ...(body.values || {}) };
  const params = manifestParams(manifest);
  const ids = new Set(params.map((param) => param.id));
  if (body.pointId && ids.has("planTarget")) values.planTarget = queryPick(body.pointId);
  if (body.planeId) {
    const plane = params.find((param) => param.type === "query" && /plane/i.test(param.id));
    if (plane) values[plane.id] = queryPick(body.planeId);
  }
  if (body.turn && ids.has("planAngle") && values.planAngle == null) values.planAngle = typeof body.turn === "string" ? body.turn : "90 deg";
  if (body.mirror && ids.has("planMirror")) values.planMirror = true;
  if (body.ownSizes && ids.has("sizePrefix")) values.sizePrefix = `cab${Number(body.cabinetNumber) || 1}_`;
  if (typeof body.room === "string" && body.room && ids.has("room")) values.room = body.room;
  return values;
}

export async function handleInsert(ctx, body) {
  assertShopCore(ctx);
  const target = body.target || {};
  if (![target.documentId, target.workspaceId, target.elementId].every((id) => isOnshapeId(id || ""))) {
    throw new HttpError(400, say.openPartStudio);
  }
  if (body.workspaceOrVersion === "v") throw new HttpError(400, say.versionTab);
  if (body.pointId && !/^[A-Za-z0-9+/._-]{1,64}$/.test(body.pointId)) throw new HttpError(400, say.badPoint);

  if (body.requestId) {
    const key = `insert-request:${String(body.requestId).slice(0, 80)}`;
    const saved = await ctx.db.cacheGet(key);
    if (saved?.payload?.value) return { ...saved.payload.value, deduped: true };
  }

  const preset = await ctx.db.presetGet(body.presetId || body.shortId || "");
  if (!preset) throw new HttpError(404, say.noPreset);
  if (preset.status === "needs-version" || !preset.namespace) throw new HttpError(400, say.needsPublish);
  if (preset.status === "problem") throw new HttpError(400, say.notReady);

  const values = { ...(preset.default_values || {}), ...placementValues(body, preset.manifest) };
  core.apiParameters(preset.manifest, { namespace: preset.namespace, values });
  if (core.apiParameters.problems?.length) throw new HttpError(400, say.badValue(core.apiParameters.problems));
  const built = core.apiFeatureBody(preset.manifest, {
    namespace: preset.namespace,
    name: body.name || preset.name,
    values,
  });
  if (body.dryRun) {
    return { ok: true, dryRun: true, feature: built.feature, rooms: preset.manifest?.rooms || [] };
  }

  let posted;
  try {
    posted = await ctx.onshapeJson(
      `/partstudios/d/${target.documentId}/w/${target.workspaceId}/e/${target.elementId}/features`,
      { method: "POST", body: built },
    );
  } catch (error) {
    throw new HttpError(502, `The cabinet did not go in (Onshape said: ${String(error?.message || "").replace(/^Onshape returned \d+:\s*/i, "")}).`);
  }
  const featureStatus = String(posted?.featureState?.featureStatus || posted?.feature?.featureStatus || "OK").toUpperCase();
  const featureId = posted?.feature?.featureId || posted?.featureId || null;
  let message = say.inserted;
  let level = "ok";
  if (featureStatus === "WARNING") {
    message = say.insertedWarning;
    level = "warn";
  } else if (featureStatus === "ERROR") {
    message = say.insertedRed;
    level = "error";
  }
  const result = {
    ok: featureStatus !== "ERROR",
    status: featureStatus,
    level,
    message,
    featureId,
    name: preset.name,
    rooms: preset.manifest?.rooms || [],
  };
  if (body.requestId) {
    await ctx.db.cachePut(`insert-request:${String(body.requestId).slice(0, 80)}`, "once", { value: result });
  }
  if (featureStatus !== "ERROR" && preset.source_ref?.lastGood?.namespace !== preset.namespace) {
    // this pack version built without an error: keep it as the one to go back to (database only, no Onshape call)
    try {
      await ctx.db.presetUpsert({ ...preset, source_ref: { ...(preset.source_ref || {}), lastGood: snapshotOf(preset, ctx.now) } });
    } catch {
      // the cabinet is in; not keeping the note is not worth failing the insert
    }
  }
  await ctx.db.eventAdd({
    preset_id: preset.id,
    kind: "insert",
    status: featureStatus,
    message,
    calls: ctx.deps.apiCalls.length,
    target,
  });
  return result;
}

export async function handleWhy(ctx, body) {
  const target = body.target || {};
  if (![target.documentId, target.workspaceId, target.elementId].every((id) => isOnshapeId(id || ""))) {
    throw new HttpError(400, say.openPartStudio);
  }
  const featureId = String(body.featureId || "");
  if (!/^[A-Za-z0-9_]+$/.test(featureId)) throw new HttpError(400, "Press Insert first, then Why.");
  const preset = body.presetId ? await ctx.db.presetGet(body.presetId) : null;
  const notesVar = String(preset?.manifest?.notesVariable || "presetNotes");
  if (!/^[A-Za-z0-9_]+$/.test(notesVar)) throw new HttpError(400, "This preset has no notes to read.");
  const script = `function(context is Context, queries) {
  var notes = "";
  try { notes = "" ~ getVariable(context, "${notesVar}"); } catch (e) {}
  var status = "";
  try { status = "" ~ getFeatureStatus(context, makeId("${featureId}")); } catch (e) {}
  return notes ~ " " ~ status;
}`;
  try {
    const result = await ctx.runScript(target, script);
    const message = (typeof result === "string" ? result : firstString({ result }) || "").trim() || "Onshape did not say why.";
    return { ok: true, message };
  } catch (error) {
    throw new HttpError(502, say.whyFailed(error));
  }
}

export async function handlePublish(ctx) {
  if (!(await ctx.approved())) throw new HttpError(403, say.saveList);
  assertShopCore(ctx);
  const pending = (await ctx.db.presetList()).filter((row) => row.status === "needs-version");
  if (!pending.length) return { ok: true, presets: [], message: "Nothing is waiting to publish." };
  const workspaceId = await ctx.workspaceId(ctx.presetsDocumentId());
  const who = ctx.session.name || ctx.session.email || "shop";
  let published;
  try {
    published = await publishVersion(ctx, workspaceId, versionName(who, pending.map((row) => row.name), ctx.now));
  } catch {
    return { ok: false, message: say.unpublished, presets: pending.map((row) => ({ id: row.id, name: row.name })) };
  }
  const updated = [];
  const seenPacks = new Set();
  for (const row of pending) {
    const pack = await ctx.db.packGet(row.pack_id);
    const microversion = microversionFor(published.elements, pack?.element_id);
    const namespace = pack?.element_id && microversion
      ? core.presetNamespace({
        documentId: ctx.presetsDocumentId(),
        versionId: published.versionId,
        elementId: pack.element_id,
        microversion,
      })
      : null;
    updated.push(await ctx.db.presetUpsert({
      ...row,
      version_id: published.versionId,
      element_microversion: microversion,
      namespace,
      status: namespace ? "ready" : "needs-version",
      problems: namespace ? [] : [say.unpublished],
    }));
    if (pack && namespace && !seenPacks.has(pack.id)) {
      seenPacks.add(pack.id);
      await retargetPack(ctx, pack, published.versionId, microversion, new Set(pending.map((item) => item.short_id)));
    }
  }
  await ctx.db.eventAdd({ kind: "publish", status: "ready", message: say.inserted, calls: ctx.deps.apiCalls.length, target: null });
  return {
    ok: updated.every((row) => row.status === "ready"),
    message: updated.every((row) => row.status === "ready") ? "Published." : say.unpublished,
    presets: updated.map((row) => ({ id: row.id, name: row.name, featureType: row.feature_type, status: row.status })),
    versionId: published.versionId,
  };
}

function prepareRegenerate(row, tools) {
  const sourceFeatures = Array.isArray(row.source) ? row.source : [];
  const parsed = core.parseShowCode(featuresToShow(sourceFeatures));
  const grouped = core.groupCabinets(parsed);
  const imports = buildToolImports(parsed, tools);
  if (imports.missing.length) return { row, problem: `PROBLEM: ${say.missingTool(imports.missing[0])}` };
  const cabinetId = row.source_ref?.cabinetId;
  const cabinet = grouped.cabinets.find((item) => item.id === cabinetId) || grouped.cabinets[0];
  if (!cabinet) return { row, problem: "PROBLEM: No Cabinet Shape was found in the saved features." };
  return { row, parsed, grouped, imports, cabinet };
}

function regenerateOne(prep, boxes) {
  if (prep.problem) return { problem: prep.problem };
  const { row, parsed, grouped, imports, cabinet } = prep;
  const rows = featureRows(parsed);
  core.includeFor(rows, grouped, cabinet.id);
  const result = generatePreset({
    name: `Preset C${row.short_id}`,
    typeName: row.name,
    imports: parsed.imports,
    version: parsed.version,
    features: rows,
    toolImports: imports.map,
  }, boxes);
  const problem = blocking(result.notes)[0];
  if (problem) return { problem };
  return { result, stdVersion: stdVersionOf(parsed, result.code) };
}

/**
 * Update presets.
 *   { check: true }      say whether the tools are newer than the presets; writes nothing (0 calls when the tools list is cached)
 *   {}                   rebuild the presets whose tools version is older than the current one
 *   { force: true }      rebuild them even when the tools version already matches (after a table or panel fix)
 *   { presetIds: [...] } only these presets (with or without force)
 *   { dryRun: true }     list the presets, no Onshape call
 * Before a preset is rewritten, what it pointed at is kept in source_ref.previous; Use previous version brings it back.
 */
export async function handleRegenerate(ctx, body) {
  if (!(await ctx.approved())) throw new HttpError(403, say.saveList);
  assertShopCore(ctx);
  const rows = await ctx.db.presetList();
  if (body.dryRun) {
    return {
      ok: true,
      dryRun: true,
      presets: rows.map((row) => ({ id: row.id, name: row.name, toolsVersionId: row.tools_version_id })),
    };
  }
  const tools = body.toolsVersionId
    ? {
      documentId: ctx.toolsDocumentId(),
      versionId: body.toolsVersionId,
      name: body.toolsVersionName || body.toolsVersionId,
      elements: await ctx.versionElements(ctx.toolsDocumentId(), body.toolsVersionId),
    }
    : await loadTools(ctx, { fresh: Boolean(body.fresh) });
  const only = Array.isArray(body.presetIds) && body.presetIds.length ? new Set(body.presetIds.map(String)) : null;
  const picked = only ? rows.filter((row) => only.has(String(row.id)) || only.has(String(row.short_id))) : rows;
  const older = picked.filter((row) => row.tools_version_id !== tools.versionId);
  if (body.check) {
    return {
      ok: true,
      check: true,
      newer: older.length > 0,
      toolsVersion: tools.name,
      toolsVersionId: tools.versionId,
      count: older.length,
      presets: older.map((row) => ({ id: row.id, name: row.name })),
    };
  }
  const force = Boolean(body.force);
  const moving = force ? picked : older;
  if (!moving.length) {
    return { ok: true, updated: false, toolsVersion: tools.name, message: `Presets already match tools version ${tools.name}.` };
  }
  for (const row of moving) await ctx.db.presetUpsert({ ...row, status: "stale-tools" });
  const prepared = moving.map((row) => prepareRegenerate(row, tools));
  const names = [...new Set(prepared.flatMap((prep) => (prep.parsed ? toolNamesOf(prep.parsed) : [])))];
  const { boxes, source: boxSource } = await toolBoxes(ctx, tools, names);
  const good = [];
  const held = [];
  for (const prep of prepared) {
    const made = regenerateOne(prep, boxes);
    if (made.problem) held.push({ row: prep.row, problem: made.problem });
    else good.push({ row: prep.row, result: made.result, stdVersion: made.stdVersion });
  }
  for (const item of held) {
    await ctx.db.presetUpsert({ ...item.row, status: "ready", problems: [item.problem] });
  }
  const verb = force ? "Rebuilding presets with" : "Updating presets to";
  if (!good.length) {
    return {
      ok: true,
      updated: false,
      toolsVersion: tools.name,
      message: `${verb} tools version ${tools.name} (${ctx.deps.apiCalls.length} calls)`,
      warnings: held.map((item) => `${item.row.name}: ${item.problem}`),
    };
  }
  const movingIds = new Set(good.map((item) => item.row.id));
  const workspaceId = await ctx.workspaceId(ctx.presetsDocumentId());
  const slices = [];
  const queue = [...good];
  const stdVersion = good[0].stdVersion || stdVersionOf(null, good[0].result.code);
  let pack = await ctx.db.packForTools(tools.versionId, stdVersion, ctx.packSize());
  while (queue.length) {
    // presets being rebuilt are not kept from their old copy in the same pack (one feature type may be defined only once)
    const existing = pack
      ? (await ctx.db.presetsInPack(pack.id)).filter((row) => row.tools_version_id === tools.versionId && !movingIds.has(row.id))
      : [];
    const room = pack ? ctx.packSize() - existing.length : 0;
    if (!pack || room <= 0) {
      pack = await createPack(ctx, tools, workspaceId, stdVersion);
      existing.length = 0;
    }
    const slice = queue.splice(0, ctx.packSize() - existing.length);
    await writePack(ctx, pack, workspaceId, [...existing.map((row) => row.code), ...slice.map((item) => item.result.code)]);
    pack = { ...pack, preset_count: existing.length + slice.length };
    slices.push({ pack, slice });
  }
  let published;
  try {
    published = await publishVersion(
      ctx,
      workspaceId,
      versionName(ctx.session.name || ctx.session.email || "shop", [force ? "rebuild" : "tools update"], ctx.now),
    );
  } catch {
    return { ok: false, message: say.unpublished, warnings: held.map((item) => item.problem) };
  }
  const updated = [];
  for (const slice of slices) {
    const microversion = microversionFor(published.elements, slice.pack.element_id);
    const namespace = core.presetNamespace({
      documentId: ctx.presetsDocumentId(),
      versionId: published.versionId,
      elementId: slice.pack.element_id,
      microversion,
    });
    for (const item of slice.slice) {
      const ref = item.row.source_ref || {};
      const saved = await ctx.db.presetUpsert({
        ...item.row,
        code: item.result.code,
        manifest: item.result.manifest,
        feature_type: item.result.fnName,
        pack_id: slice.pack.id,
        version_id: published.versionId,
        element_microversion: microversion,
        namespace,
        tools_version_id: tools.versionId,
        status: "ready",
        problems: [],
        default_values: defaultsFrom(item.result.manifest),
        source_ref: { ...ref, previous: snapshotOf(item.row, ctx.now) || ref.previous || null },
      });
      updated.push(saved);
    }
    await ctx.db.packUpdate({ ...slice.pack, preset_count: slice.pack.preset_count, current_microversion: microversion });
  }
  await ctx.db.eventAdd({ kind: force ? "rebuild" : "regen", status: "ready", message: tools.versionId, calls: ctx.deps.apiCalls.length, target: null });
  return {
    ok: true,
    updated: true,
    toolsVersion: tools.name,
    boxes: boxSource,
    message: `${verb} tools version ${tools.name} (${ctx.deps.apiCalls.length} calls)`,
    presets: updated.map((row) => ({ id: row.id, name: row.name, featureType: row.feature_type })),
    warnings: held.map((item) => `${item.row.name}: ${item.problem}`),
    versionId: published.versionId,
  };
}

/** Use previous version: put a preset back on the pack version it pointed at before (the last one that went in without an error
 * when there is one). Database only, no Onshape call. */
export async function handleRevert(ctx, body) {
  if (!(await ctx.approved())) throw new HttpError(403, say.saveList);
  const preset = await ctx.db.presetGet(body.presetId || body.shortId || "");
  if (!preset) throw new HttpError(404, say.noPreset);
  const ref = preset.source_ref || {};
  const back = ref.lastGood?.namespace && ref.lastGood.namespace !== preset.namespace ? ref.lastGood : ref.previous;
  if (!back?.namespace || back.namespace === preset.namespace) throw new HttpError(400, "No earlier version of this preset is kept.");
  const saved = await ctx.db.presetUpsert({
    ...preset,
    code: back.code ?? preset.code,
    manifest: back.manifest ?? preset.manifest,
    feature_type: back.feature_type ?? preset.feature_type,
    pack_id: back.pack_id ?? preset.pack_id,
    version_id: back.version_id,
    element_microversion: back.element_microversion,
    namespace: back.namespace,
    tools_version_id: back.tools_version_id ?? preset.tools_version_id,
    default_values: back.default_values ?? preset.default_values,
    status: "ready",
    problems: [],
    source_ref: { ...ref, previous: snapshotOf(preset, ctx.now) },
  });
  const when = back.at ? ` from ${String(back.at).slice(0, 10)}` : "";
  const message = `${preset.name} is back on its earlier version${when}. Update presets will offer the newer tools again.`;
  await ctx.db.eventAdd({ preset_id: preset.id, kind: "revert", status: "ready", message, calls: ctx.deps.apiCalls.length, target: null });
  return { ok: true, message, preset: { id: saved?.id || preset.id, name: preset.name } };
}
