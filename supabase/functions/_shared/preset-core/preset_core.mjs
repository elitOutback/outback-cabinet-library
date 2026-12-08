/* OUTBACK-PRESET-CORE
source-file: preset_core.js
source-sha256: 4a84ea55e1d6383b2393181e199e57ce504d5326dd6b8bee7f2a34992aa56771
tables-sha256: 0aa8ed5153f0950f06cbec78f80450aa51b4c13507b64f6f46b9b251a31bf941
Do not hand-edit. Re-run scripts/sync-preset-core.mjs.
*/
const PRESET_TABLES = {"stdVersion":2678,"featureTabs":{"cabinetJobSettings":"01 Job Settings","cabinetShape":"02 Cabinet Shape","cabinetObstacle":"03 Obstacle","cabinetFaceFrame":"04 Face Frame","cabinetMidStile":"05 Mid Stile/Rail","cabinetInterior":"06 Interior","cabinetRemove":"07 Remove/Split","cabinetPanel":"08 Panel","cabinetCustomPart":"09 Add Custom Part","cabinetPocketHole":"10 Pocket Hole","cabinetDoorOrDrawer":"11 Door/Drawer","cabinetCncLayout":"12 CNC Layout","cabinetCountertop":"13 Countertop"},"plainTypes":["extrude","transform","moveFace","compositePart","mateConnector","fillet","chamfer","booleanBodies","deletePart","shell","draft","thicken"],"derivedTypes":["derived","importDerived","inContext"],"jobTypes":["cabinetJobSettings","cabinetCncLayout"],"roomTypes":["cabinetRoom","roomPlate"]};
function require(specifier) {
  const name = String(specifier).replaceAll("\\", "/");
  if (name.endsWith("preset_tables.json")) return PRESET_TABLES;
  throw new Error("preset-core cannot load " + specifier);
}
const module = { exports: {} };
/* BEGIN SOURCE */
/**
 * Preset generator used by the panel until Eli's Preset Maker core
 * (sha256 335e81ea950c8bcf83986a6730e7cbd7394b92bc83958b4206a9ea33803ba183)
 * is copied in with scripts/sync-preset-core.mjs.
 * Same calls the panel needs: generate, groupCabinets, packPresets, apiParameters.
 * Do not hand-edit the vendored copy; edit this source and re-run the sync,
 * or replace this source with the shop file and re-run the sync.
 */
const TABLES = require("./preset_tables.json");

const JOB_TYPES = new Set(TABLES.jobTypes || []);
const ROOM_TYPES = new Set(TABLES.roomTypes || []);
const PLAIN_TYPES = new Set(TABLES.plainTypes || []);
const DERIVED_TYPES = new Set(TABLES.derivedTypes || []);
const SKETCH_TYPES = new Set(["newSketch", "sketch"]);

function camel(name) {
  const parts = String(name || "").split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!parts.length) return "preset";
  const head = parts[0].charAt(0).toLowerCase() + parts[0].slice(1);
  const tail = parts.slice(1).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  return head + tail;
}

function presetNamespace({ documentId, versionId, elementId, microversion }) {
  return `d${documentId}::v${versionId}::e${elementId}::m${microversion}`;
}

function parseNs(namespace) {
  if (typeof namespace !== "string" || !namespace || namespace === "-") return null;
  const external = namespace.match(/^d([0-9a-f]{24})::v([0-9a-f]{24})::e([0-9a-f]{24})::m([0-9a-f]{24})$/i);
  if (external) {
    return { documentId: external[1], versionId: external[2], elementId: external[3], microversion: external[4] };
  }
  const local = namespace.match(/^e([0-9a-f]{24})::m([0-9a-f]{24})$/i);
  if (local) return { elementId: local[1], microversion: local[2] };
  return null;
}

function tabNameForFeature(feature) {
  if (feature?.toolTabName) return feature.toolTabName;
  const type = feature?.type || feature?.featureType;
  return TABLES.featureTabs[type] || null;
}

function parseShow(text) {
  const chunks = String(text || "").split(/\n(?=\/\/ @feature )/);
  const features = [];
  for (const chunk of chunks) {
    const match = chunk.match(/^\/\/ @feature (\{[\s\S]*?\})\n([\s\S]*)$/);
    if (!match) continue;
    let header;
    try {
      header = JSON.parse(match[1]);
    } catch {
      continue;
    }
    if (!header.id) continue;
    features.push({
      id: header.id,
      featureId: header.id,
      type: header.type || "feature",
      featureType: header.type || "feature",
      name: header.name || header.type || "Feature",
      suppressed: Boolean(header.suppressed),
      namespace: header.ns && header.ns !== "-" ? header.ns : "",
      toolTabName: header.toolTabName || "",
      raw: chunk.trim(),
      parameters: parametersFromBody(match[2]),
    });
  }
  return features;
}

function parametersFromBody(body) {
  const params = {};
  const re = /"([^"]+)"\s*:\s*("(?:\\.|[^"\\])*"|true|false|-?\d+(?:\.\d+)?)/g;
  let match;
  while ((match = re.exec(body))) {
    try {
      params[match[1]] = JSON.parse(match[2]);
    } catch {
      params[match[1]] = match[2];
    }
  }
  return params;
}

function asFeatures(input) {
  if (typeof input === "string") return parseShow(input);
  if (Array.isArray(input)) {
    return input.map((feature) => ({
      ...feature,
      id: feature.id || feature.featureId,
      featureId: feature.featureId || feature.id,
      type: feature.type || feature.featureType,
      featureType: feature.featureType || feature.type,
      raw: feature.raw || "",
      name: feature.name || feature.featureType || "Feature",
    }));
  }
  if (input && Array.isArray(input.features)) return asFeatures(input.features);
  return [];
}

function isSketch(feature) {
  return SKETCH_TYPES.has(feature.type) || /sketch\(/i.test(feature.raw || "");
}

function isJob(feature) {
  return JOB_TYPES.has(feature.type) || /job settings/i.test(feature.name || "");
}

function isRoom(feature) {
  return ROOM_TYPES.has(feature.type) || /^room$/i.test(String(feature.name || "").trim());
}

function isVariable(feature) {
  return feature.type === "assignVariable" || /assignVariable\(/.test(feature.raw || "");
}

function isRoot(feature) {
  return feature.type === "cabinetShape" && !feature.suppressed;
}

function plainCopyable(feature) {
  const type = feature?.type || feature?.featureType || "";
  const name = feature?.name || type || "Feature";
  if (DERIVED_TYPES.has(type)) {
    return { ok: false, why: "a derived or imported part cannot be copied into a preset" };
  }
  if (PLAIN_TYPES.has(type)) return { ok: true };
  if (!feature?.namespace && !TABLES.featureTabs[type] && !isSketch(feature) && !isVariable(feature) && !isJob(feature) && !isRoom(feature) && !isRoot(feature)) {
    return { ok: false, why: `${name} is a Part Studio feature the preset cannot rebuild` };
  }
  return { ok: true };
}

function idsMentioned(feature, known) {
  const found = new Set();
  const text = feature.raw || "";
  const ordered = [...known].sort((a, b) => b.length - a.length);
  for (const id of ordered) {
    if (id === feature.id) continue;
    let from = 0;
    while (from <= text.length) {
      const at = text.indexOf(id, from);
      if (at < 0) break;
      const before = at === 0 ? "" : text[at - 1];
      const after = text[at + id.length] || "";
      if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) found.add(id);
      from = at + Math.max(id.length, 1);
    }
  }
  return found;
}

function variableName(feature) {
  const fromParam = feature.parameters?.variableName || feature.parameters?.name;
  if (typeof fromParam === "string" && fromParam) return fromParam.replace(/^#/, "");
  const match = String(feature.raw || "").match(/"variableName"\s*:\s*"([^"]+)"/);
  if (match) return match[1].replace(/^#/, "");
  const named = String(feature.name || "").replace(/^#/, "");
  return named || "";
}

function variableValue(feature) {
  if (feature.parameters && "value" in feature.parameters && feature.parameters.variableName) {
    return feature.parameters.value;
  }
  const match = String(feature.raw || "").match(/"value"\s*:\s*("(?:\\.|[^"\\])*"|true|false|-?\d+(?:\.\d+)?)/);
  if (!match) return "";
  try {
    return JSON.parse(match[1]);
  } catch {
    return match[1];
  }
}

function readsVariable(feature, name) {
  if (!name) return false;
  const text = feature.raw || "";
  return text.includes(`#${name}`) || text.includes(`"${name}"`);
}

function cabinetNumber(root, ordinal) {
  if (root.parameters?.overrideNumber === true || root.parameters?.overrideNumber === "true") {
    const typed = String(root.parameters.cabinetNumber || "").trim();
    if (typed) return typed;
  }
  return String(ordinal);
}

function cabinetTitle(root) {
  return String(root.parameters?.cabinetName || root.name || "Cabinet").trim() || "Cabinet";
}

function groupCabinets(input) {
  const features = asFeatures(input).filter((feature) => feature.id && !feature.suppressed);
  const byId = new Map(features.map((feature) => [feature.id, feature]));
  const known = new Set(byId.keys());
  const refs = new Map();
  for (const feature of features) refs.set(feature.id, idsMentioned(feature, known));

  const roots = features.filter(isRoot);
  const owners = new Map();
  for (const feature of features) owners.set(feature.id, new Set());
  for (const root of roots) owners.get(root.id).add(root.id);

  let moved = true;
  while (moved) {
    moved = false;
    for (const feature of features) {
      if (isSketch(feature) || isJob(feature) || isRoom(feature) || isVariable(feature) || isRoot(feature)) continue;
      const mine = owners.get(feature.id);
      for (const ref of refs.get(feature.id) || []) {
        for (const rootId of owners.get(ref) || []) {
          if (!mine.has(rootId)) {
            mine.add(rootId);
            moved = true;
          }
        }
      }
    }
  }

  const warnings = [];
  for (const feature of features) {
    if (isSketch(feature) || isJob(feature) || isRoom(feature) || isVariable(feature) || isRoot(feature)) continue;
    const mine = owners.get(feature.id);
    if (mine.size === 1) continue;
    warnings.push({
      featureId: feature.id,
      name: feature.name,
      reason: mine.size > 1
        ? `${feature.name} is tied to more than one cabinet, so it was left out of every preset.`
        : `${feature.name} is not tied to a cabinet, so it was left out.`,
    });
  }

  const sketchUsers = new Map();
  for (const sketch of features.filter(isSketch)) sketchUsers.set(sketch.id, new Set());
  for (const feature of features) {
    if (isSketch(feature)) continue;
    const mine = [...(owners.get(feature.id) || [])];
    if (mine.length !== 1) continue;
    for (const ref of refs.get(feature.id) || []) {
      if (sketchUsers.has(ref)) sketchUsers.get(ref).add(mine[0]);
    }
  }

  const cabinets = roots.map((root, index) => {
    const ordinal = index + 1;
    const number = cabinetNumber(root, ordinal);
    const name = cabinetTitle(root);
    const members = features.filter((feature) => {
      if (isJob(feature) || isRoom(feature) || isSketch(feature) || isVariable(feature)) return false;
      return owners.get(feature.id)?.size === 1 && owners.get(feature.id).has(root.id);
    });
    const sketchIds = [];
    for (const [sketchId, users] of sketchUsers) {
      if (users.has(root.id)) sketchIds.push(sketchId);
    }
    const shared = sketchIds.filter((id) => sketchUsers.get(id).size > 1);
    const notes = [];
    if (shared.length) {
      notes.push(`Shares ${shared.length} sketch${shared.length === 1 ? "" : "es"} with another cabinet; the preset draws its own copy.`);
    }
    const firstIndex = features.findIndex((feature) => feature.id === root.id);
    const varFeatures = features.filter(isVariable);
    const chosenVars = [];
    if (roots.length === 1) {
      chosenVars.push(...varFeatures);
    } else {
      const needed = new Set();
      const consider = [...members, ...sketchIds.map((id) => byId.get(id))];
      for (const feature of consider) {
        if (!feature) continue;
        for (const variable of varFeatures) {
          const varName = variableName(variable);
          if (readsVariable(feature, varName)) needed.add(varName);
        }
      }
      let grew = true;
      while (grew) {
        grew = false;
        for (const variable of varFeatures) {
          const varName = variableName(variable);
          if (!needed.has(varName)) continue;
          for (const other of varFeatures) {
            const otherName = variableName(other);
            if (needed.has(otherName)) continue;
            if (readsVariable(variable, otherName) || String(variableValue(variable)).includes(`#${otherName}`)) {
              needed.add(otherName);
              grew = true;
            }
          }
        }
      }
      const above = varFeatures.filter((variable) => features.indexOf(variable) < firstIndex);
      const unread = above.filter((variable) => !needed.has(variableName(variable))).map(variableName).filter(Boolean);
      if (unread.length) notes.push(`Variables set above this cabinet and not used by it: ${unread.join(", ")}.`);
      for (const variable of above) {
        if (needed.has(variableName(variable))) chosenVars.push(variable);
      }
    }

    return {
      id: root.id,
      ordinal,
      number,
      name,
      label: `Cab ${number} — ${name}`,
      featureIds: members.map((feature) => feature.id),
      features: members,
      sketchIds,
      variableIds: chosenVars.map((feature) => feature.id),
      notes,
      native: members.filter((feature) => PLAIN_TYPES.has(feature.type)).map((feature) => {
        const check = plainCopyable(feature);
        return { id: feature.id, name: feature.name, type: feature.type, copy: Boolean(check.ok), why: check.why || "" };
      }),
      sharedSketchCount: shared.length,
    };
  });

  if (!roots.length) {
    warnings.push({ featureId: null, name: "", reason: "No Cabinet Shape. Tick the features by hand." });
  }

  return {
    cabinets,
    warnings,
    jobSettingsId: features.find(isJob)?.id || null,
    features,
  };
}

function defaultInclude(feature) {
  if (!feature || feature.suppressed) return false;
  if (isJob(feature) || isRoom(feature) || isSketch(feature)) return false;
  if (isVariable(feature)) return false;
  return true;
}

function includeFor(source, group, cabinetId) {
  const grouped = group || groupCabinets(source);
  const cabinet = grouped.cabinets.find((item) => item.id === cabinetId);
  if (!cabinet) return { features: [], text: "", notes: [`No cabinet ${cabinetId}.`], cabinet: null };
  const all = grouped.features || asFeatures(source);
  const byId = new Map(all.map((feature) => [feature.id, feature]));
  const wanted = new Set([...cabinet.featureIds, ...cabinet.sketchIds, ...cabinet.variableIds]);
  const features = all.filter((feature) => wanted.has(feature.id) && byId.has(feature.id));
  return {
    features,
    text: features.map((feature) => feature.raw).filter(Boolean).join("\n\n"),
    notes: [...cabinet.notes],
    cabinet,
  };
}

function quantityLike(value) {
  return typeof value === "string" && /^-?\d+(\.\d+)?\s*(deg|degree|in|inch|mm|cm|m|ft)$/i.test(value.trim());
}

function enumLike(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_ ]*\.[A-Za-z0-9_]+$/.test(value);
}

function boxFor(id, value) {
  if (typeof value === "boolean") return { id, type: "boolean", default: value };
  if (Array.isArray(value)) return { id, type: "array", default: value };
  if (enumLike(value)) {
    const [enumName, enumValue] = value.split(".");
    return { id, type: "enum", enumName, default: enumValue, options: [enumValue] };
  }
  if (quantityLike(value)) return { id, type: "quantity", default: value.trim() };
  if (typeof value === "number") return { id, type: "quantity", default: `${value} in` };
  return { id, type: "string", default: value == null ? "" : String(value) };
}

function buildManifest(fnName, typeName, features) {
  const root = features.find((feature) => feature.type === "cabinetShape") || null;
  const parameters = [
    { id: "planTarget", type: "query", default: [] },
    { id: "planPlane", type: "query", default: [] },
    { id: "planAngle", type: "quantity", default: "0 deg" },
    { id: "planMirror", type: "boolean", default: false },
    { id: "sizePrefix", type: "string", default: "" },
    { id: "room", type: "string", default: "" },
  ];
  const skip = new Set(["plan", "faces", "endSketch", "faceSketch", "sketchPlane"]);
  if (root) {
    for (const [id, value] of Object.entries(root.parameters || {})) {
      if (skip.has(id)) continue;
      if (typeof value === "string" && /query=qCompressed|qNothing\(/.test(value)) continue;
      parameters.push(boxFor(id, value));
    }
  }
  const rooms = [];
  const roomFeature = features.find(isRoom);
  if (roomFeature?.name && !/^room$/i.test(roomFeature.name)) rooms.push(roomFeature.name);
  const width = root?.parameters?.width || root?.parameters?.cabinetWidth;
  const depth = root?.parameters?.depth || root?.parameters?.cabinetDepth;
  const height = root?.parameters?.height || root?.parameters?.cabinetHeight;
  const sizeLabel = [width, depth, height].every((item) => item != null && item !== "")
    ? `${width} × ${depth} × ${height}`
    : (root ? String(root.parameters?.cabinetName || root.name || "") : "");
  return {
    v: 1,
    featureType: fnName,
    typeName: typeName || fnName,
    parameters,
    rooms,
    notesVariable: `${fnName}Notes`,
    stdVersion: TABLES.stdVersion,
    sizeLabel,
  };
}

function generate(opts) {
  const features = opts.features?.length ? asFeatures(opts.features) : parseShow(opts.show || opts.text || "");
  const name = opts.name || "Preset";
  const typeName = opts.typeName || name;
  const fnName = camel(name);
  const notes = [...(opts.notes || [])];
  const plainCopied = [];
  const plainLeftOut = [];
  const body = [];
  let needsGeometry = false;
  for (const feature of features) {
    if (isJob(feature) || isRoom(feature)) continue;
    if (PLAIN_TYPES.has(feature.type)) {
      const check = plainCopyable(feature);
      if (!check.ok) {
        const line = `NOT COPIED: ${feature.name} — ${check.why}`;
        notes.push(line);
        plainLeftOut.push({ name: feature.name, why: check.why });
        continue;
      }
      needsGeometry = true;
      plainCopied.push(feature.name);
      body.push(feature.raw);
      continue;
    }
    if (DERIVED_TYPES.has(feature.type)) {
      const why = plainCopyable(feature).why;
      notes.push(`NOT COPIED: ${feature.name} — ${why}`);
      plainLeftOut.push({ name: feature.name, why });
      continue;
    }
    for (const value of Object.values(feature.parameters || {})) {
      if (typeof value === "string" && value.startsWith("PROBLEM ")) notes.push(value);
    }
    if (feature.namespace && TABLES.featureTabs[feature.type]) {
      const parsed = parseNs(feature.namespace);
      const mapped = parsed && opts.toolImports ? opts.toolImports[parsed.elementId] : null;
      if (parsed && !mapped) notes.push(`PROBLEM The tool tab ${tabNameForFeature(feature) || parsed.elementId} is not in the tools document.`);
    }
    body.push(feature.raw);
  }
  const imports = [];
  if (needsGeometry) imports.push('import(path : "onshape/std/geometry.fs", version : "2678.0");');
  const seen = new Set();
  for (const feature of features) {
    const parsed = parseNs(feature.namespace);
    if (!parsed?.elementId || !opts.toolImports) continue;
    const mapped = opts.toolImports[parsed.elementId];
    if (!mapped) continue;
    const path = presetNamespace({
      documentId: mapped.documentId,
      versionId: mapped.versionId,
      elementId: mapped.elementId,
      microversion: mapped.microversion,
    });
    if (seen.has(path)) continue;
    seen.add(path);
    imports.push(`import(path : "${path}", version : "${mapped.versionId}");`);
  }
  const manifest = buildManifest(fnName, typeName, features);
  manifest.notes = notes.filter((note) => !String(note).startsWith("PROBLEM"));
  const code = [
    ...imports,
    "",
    `annotation { "Feature Type Name" : ${JSON.stringify(typeName)} }`,
    `export const ${fnName} = defineFeature(function(context is Context, id is Id, definition is map)`,
    "precondition",
    "{",
    manifest.parameters.map((param) => `  ${param.id} is ${param.type};`).join("\n"),
    "}",
    "{",
    `  var ${fnName}Notes = "";`,
    ...body.map((block) => block.split("\n").map((line) => `  ${line}`).join("\n")),
    "});",
    `// PRESET-MANIFEST v1 ${JSON.stringify(manifest)}`,
    "",
  ].join("\n");
  return { code, notes, fnName, manifest, plainCopied, plainLeftOut };
}

function presetManifest(code) {
  const matches = [...String(code || "").matchAll(/\/\/ PRESET-MANIFEST v1 (\{.*\})\s*$/gm)];
  if (!matches.length) return null;
  return JSON.parse(matches[matches.length - 1][1]);
}

function readManifests(code) {
  return [...String(code || "").matchAll(/\/\/ PRESET-MANIFEST v1 (\{.*\})\s*$/gm)].map((match) => JSON.parse(match[1]));
}

function queryParameter(param, value) {
  const ids = Array.isArray(value?.deterministicIds) ? value.deterministicIds.filter(Boolean) : [];
  const queries = ids.length
    ? [{ btType: "BTMIndividualQuery-138", deterministicIds: ids }]
    : [];
  return { btType: "BTMParameterQueryList-148", parameterId: param.id, queries };
}

function apiParameters(man, { namespace, values } = {}) {
  const manifest = man || { parameters: [] };
  const chosen = values || {};
  const problems = [];
  const known = new Set((manifest.parameters || []).map((param) => param.id));
  for (const key of Object.keys(chosen)) {
    if (!known.has(key)) problems.push(`${key} is not a box on this preset.`);
  }
  const parameters = [];
  for (const param of manifest.parameters || []) {
    const value = keyOr(chosen, param.id, param.default);
    if (param.type === "query") {
      parameters.push(queryParameter(param, value));
      continue;
    }
    if (param.type === "boolean") {
      if (typeof value !== "boolean") problems.push(`${param.id} has to be on or off.`);
      parameters.push({ btType: "BTMParameterBoolean-144", parameterId: param.id, value: Boolean(value) });
      continue;
    }
    if (param.type === "quantity") {
      if (typeof value !== "string" || !value.trim()) problems.push(`${param.id} has to be a size, such as 90 deg.`);
      parameters.push({ btType: "BTMParameterQuantity-147", parameterId: param.id, expression: String(value || ""), isInteger: false });
      continue;
    }
    if (param.type === "enum") {
      const text = value == null ? "" : String(value);
      if (param.options && !param.options.includes(text)) problems.push(`${param.id} cannot be ${text}.`);
      parameters.push({
        btType: "BTMParameterEnum-145",
        parameterId: param.id,
        enumName: param.enumName || param.id,
        value: text,
        namespace: namespace || "",
      });
      continue;
    }
    if (param.type === "array") {
      parameters.push({ btType: "BTMParameterArray-2025", parameterId: param.id, items: Array.isArray(value) ? value : [] });
      continue;
    }
    parameters.push({ btType: "BTMParameterString-149", parameterId: param.id, value: value == null ? "" : String(value) });
  }
  return { parameters, problems };
}

function keyOr(values, id, fallback) {
  if (values && Object.prototype.hasOwnProperty.call(values, id)) return values[id];
  return fallback;
}

function apiFeatureBody(man, { namespace, name, values } = {}) {
  const built = apiParameters(man, { namespace, values });
  return {
    btType: "BTFeatureDefinitionCall-1406",
    feature: {
      btType: "BTMFeature-134",
      featureType: man.featureType,
      name: name || man.typeName || man.featureType,
      namespace: namespace || "",
      parameters: built.parameters,
      suppressed: false,
    },
    problems: built.problems,
  };
}

function packPresets(codes) {
  const problems = [];
  const presets = [];
  const imports = [];
  const seen = new Set();
  const bodies = [];
  let geometry = false;
  for (const code of codes || []) {
    const manifest = presetManifest(code);
    if (!manifest) {
      problems.push("A preset is missing its manifest.");
      continue;
    }
    presets.push(manifest);
    if ((manifest.notes || []).some((note) => String(note).startsWith("PROBLEM"))) {
      problems.push(...manifest.notes.filter((note) => String(note).startsWith("PROBLEM")));
    }
    if (String(code).includes('onshape/std/geometry.fs')) geometry = true;
    for (const line of String(code).split("\n")) {
      if (!line.startsWith("import(")) continue;
      if (line.includes("common.fs")) continue;
      if (line.includes("geometry.fs")) continue;
      if (seen.has(line)) continue;
      seen.add(line);
      imports.push(line);
    }
    const body = String(code).split("\n").filter((line) => !line.startsWith("import(") && !line.startsWith("// PRESET-MANIFEST")).join("\n").trim();
    bodies.push(body);
    bodies.push(`// PRESET-MANIFEST v1 ${JSON.stringify(manifest)}`);
  }
  const head = [];
  if (geometry) head.push('import(path : "onshape/std/geometry.fs", version : "2678.0");');
  head.push(...imports);
  return { code: [...head, "", ...bodies, ""].join("\n"), presets, problems };
}

module.exports = {
  TABLES,
  STD_VERSION: TABLES.stdVersion,
  camel,
  presetNamespace,
  parseNs,
  tabNameForFeature,
  parseShow,
  groupCabinets,
  defaultInclude,
  includeFor,
  plainCopyable,
  generate,
  presetManifest,
  readManifests,
  apiParameters,
  apiFeatureBody,
  packPresets,
};
/* END SOURCE */
export default module.exports;
