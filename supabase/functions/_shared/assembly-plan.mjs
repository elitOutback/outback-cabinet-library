/**
 * Full-assembly insert: the pieces the server needs to build a cabinet's
 * assemblies and drawing after its parts are in the Part Studio. Nothing here
 * calls Onshape, so it is unit-testable.
 *
 * What was checked live in the test doc (2026-11-30):
 * - Tab folders are not in the public Documents API, so tabs are named
 *   "Cab N - Box", "Cab N - Drawer 1", ... and sit together in the tab list.
 * - A composite part goes into an assembly by its partId (POST .../transformedinstances,
 *   one call per assembly for any number of instances). The assembly definition only
 *   lists composite instances with includeNonSolids=true.
 * - Part Studio mate connectors made by the cabinet tools are referenced in a mate as
 *   BTMPartStudioMateConnectorQuery-1324 with featureId = the connector's operation id
 *   (e.g. "Fxxx_4.unit0.mc") and path = [subassembly instance, part instance].
 * - Mate limits: revolute uses limitAxialZMin / limitAxialZMax, slider uses
 *   limitZMin / limitZMax (read back from a mate Eli made in Assembly 1).
 * - POST /drawings/.../create takes the assembly and a .dwt template blob in one call.
 */

export const JOB_ASSEMBLY_NAME = "Job";
export const DEFAULT_TEMPLATE_NAME = /landscape letter/i;

const PAIR = /^(.*) (Hinge|Slide|Center)( Opening)?$/;

/**
 * Pair the cabinet's tool-made connectors: "Cab 13 Drawer 1 Slide" (on the drawer)
 * with "Cab 13 Drawer 1 Slide Opening" (on the cabinet box).
 * connectors: [{ id, name }] where id is the assembly featureId.
 */
export function unitsFromConnectors(connectors) {
  const byName = new Map();
  for (const item of connectors || []) {
    if (item?.name && item?.id && !byName.has(item.name)) byName.set(item.name, item);
  }
  const units = new Map();
  for (const [name, item] of byName) {
    const match = name.match(PAIR);
    if (!match || match[3] || !match[1]) continue;
    const opening = byName.get(`${name} Opening`);
    if (!opening) continue;
    const unitName = match[1];
    const kind = match[2] === "Hinge" ? "revolute" : match[2] === "Slide" ? "slider" : "fastened";
    if (!units.has(unitName)) units.set(unitName, { name: unitName, pairs: [] });
    units.get(unitName).pairs.push({ kind, unitSide: item, boxSide: opening });
  }
  return [...units.values()].map((unit) => ({
    ...unit,
    role: /rollout/i.test(unit.name) ? "rollout" : /drawer/i.test(unit.name) ? "drawer" : "door",
  }));
}

/** "Cab 13 Drawer 1 Slide" -> "13" */
export function cabinetNumberFromConnectors(connectors) {
  for (const item of connectors || []) {
    const match = String(item?.name || "").match(/^Cab (\S+) (Door|Drawer|Rollout)\b/i);
    if (match) return match[1];
  }
  return null;
}

export function tabName(number, role, unitName) {
  const prefix = `Cab ${number}`;
  if (role === "box") return `${prefix} - Box`;
  if (role === "cabinet") return prefix;
  if (role === "drawing") return `${prefix} - Drawing`;
  const word = role === "rollout" ? "Rollout" : role === "drawer" ? "Drawer" : "Door";
  const index = String(unitName || "").match(/(\d+)\s*$/)?.[1] || "1";
  return `${prefix} - ${word} ${index}`;
}

/** Box composite: "Kitchen Base (#13)". Unit composite: "Cab 13 Drawer 1". */
export function compositesFor(parts, number, units) {
  const composites = (parts || []).filter((part) => String(part.bodyType || "").toLowerCase() === "composite");
  const box = composites.find((part) => String(part.name || "").trim().endsWith(`(#${number})`)) || null;
  const unitParts = new Map();
  for (const unit of units) {
    const part = composites.find((item) => String(item.name || "").trim().toLowerCase() === unit.name.toLowerCase());
    if (part) unitParts.set(unit.name, part);
  }
  return { box, unitParts };
}

/**
 * The Onshape calls a full-assembly build makes after the parts are posted:
 * 4 reads (connectors, parts, properties, tabs), one create per assembly,
 * one instance call per assembly, one mate per connector pair, one drawing.
 */
export function assemblyCallCount({ unitCount, pairCount = unitCount, createJob = true, drawing = true }) {
  const assemblies = 2 + unitCount + (createJob ? 1 : 0);
  const instanceCalls = 1 + unitCount + 1 + 1;
  // + 1 to copy Title 1-3 onto the cabinet assembly for the drawing's title block.
  return 4 + assemblies + instanceCalls + pairCount + 1 + (drawing ? 1 : 0);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Body for POST .../transformedinstances: every instance at its Part Studio spot. */
export function instancesBody(instances) {
  return { transformGroups: [{ transform: IDENTITY, instances }] };
}

export function partInstance(documentId, elementId, partId) {
  return { documentId, elementId, partId, isAssembly: false, isWholePartStudio: false };
}

export function assemblyInstance(documentId, elementId) {
  return { documentId, elementId, isAssembly: true };
}

/** Path of each new instance, in the order sent. */
export function insertedPaths(response) {
  return (response?.insertResponses || []).map((row) => row?.path || []);
}

function quantity(value, unit) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/[a-z]/i.test(text)) return text;
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0) return null;
  return `${number} ${unit}`;
}

/** Limit for a pair, from the unit composite's Hinge Angle / Drawer Extension. */
export function limitFor(kind, properties) {
  if (kind === "revolute") return quantity(properties?.["Hinge Angle"], "deg") || "110 deg";
  if (kind === "slider") return quantity(properties?.["Drawer Extension"], "in");
  return null;
}

/** GET /metadata/.../p -> { partId: { "Hinge Angle": "110", ... } } */
export function propertiesByPart(metadata) {
  const out = {};
  for (const item of metadata?.items || []) {
    if (!item?.partId) continue;
    const props = {};
    for (const property of item.properties || []) {
      if (property?.name) props[property.name] = property.value;
    }
    out[item.partId] = props;
  }
  return out;
}

/**
 * Onshape's standard property ids (the same on parts and assemblies, read live).
 * Eli's Cabinet Drawings templates fill the title block from the sheet's model
 * Title 1 / Title 2 / Title 3, so the cabinet assembly gets the box composite's values.
 */
export const TITLE_PROPERTY_IDS = {
  "Title 1": "57f3fb8efa3416c06701d616",
  "Title 2": "57f3fb8efa3416c06701d617",
  "Title 3": "57f3fb8efa3416c06701d618",
  Project: "57f3fb8efa3416c06701d613",
  Description: "57f3fb8efa3416c06701d60e",
};

/** Body for POST /metadata/d/.../e/{assembly}: copy the title fields that have a value. */
export function titleMetadataBody(boxProperties) {
  const properties = [];
  for (const [name, propertyId] of Object.entries(TITLE_PROPERTY_IDS)) {
    const value = boxProperties?.[name];
    if (value != null && String(value).trim() !== "") properties.push({ propertyId, value: String(value) });
  }
  return properties.length ? { properties } : null;
}

function connectorQuery(featureId, path) {
  return { btType: "BTMPartStudioMateConnectorQuery-1324", featureId, queryData: "", path };
}

/**
 * Mate between the unit's connector and the box's "... Opening" connector.
 * Revolute: 0 to Hinge Angle about Z. Slider: 0 to Drawer Extension along Z.
 */
export function mateFeature({ name, kind, unitSide, boxSide, limitExpression }) {
  const value = kind === "slider" ? "SLIDER" : kind === "revolute" ? "REVOLUTE" : "FASTENED";
  const parameters = [
    { btType: "BTMParameterEnum-145", parameterId: "mateType", enumName: "Mate type", value, namespace: "" },
    {
      btType: "BTMParameterQueryWithOccurrenceList-67",
      parameterId: "mateConnectorsQuery",
      queries: [connectorQuery(unitSide.featureId, unitSide.path), connectorQuery(boxSide.featureId, boxSide.path)],
    },
  ];
  if (kind !== "fastened" && limitExpression) {
    const [min, max, zero] = kind === "slider" ? ["limitZMin", "limitZMax", "0 in"] : ["limitAxialZMin", "limitAxialZMax", "0 deg"];
    parameters.push({ btType: "BTMParameterBoolean-144", parameterId: "limitsEnabled", value: true });
    parameters.push({ btType: "BTMParameterNullableQuantity-807", parameterId: min, expression: zero, isNull: false });
    parameters.push({ btType: "BTMParameterNullableQuantity-807", parameterId: max, expression: limitExpression, isNull: false });
  }
  return {
    btType: "BTFeatureDefinitionCall-1406",
    feature: {
      btType: "BTMMate-64",
      featureType: "mate",
      name,
      suppressed: false,
      namespace: "",
      parameters,
    },
  };
}

/** One call: drawing of the assembly on the chosen template (verified live). */
export function drawingCreateBody({ name, documentId, workspaceId, assemblyElementId, template }) {
  const body = {
    drawingName: name,
    documentId,
    workspaceId,
    elementId: assemblyElementId,
    modelType: "assembly",
    referenceType: 2,
    views: "one",
  };
  if (template?.documentId && template?.elementId) {
    body.templateDocumentId = template.documentId;
    if (template.versionId) body.templateVersionId = template.versionId;
    else body.templateWorkspaceId = template.workspaceId;
    body.templateElementId = template.elementId;
  }
  return body;
}

/** Template tabs of the Cabinet Drawings document: .dwt / .dwg files and drawings. */
export function templatesFrom(elements, documentId, workspaceId) {
  return (Array.isArray(elements) ? elements : [])
    .filter((element) => {
      const type = String(element.elementType || element.type || "").toUpperCase();
      if (type === "DRAWING") return true;
      if (type === "APPLICATION") return /drawing/i.test(String(element.dataType || ""));
      if (type === "BLOB") return /\.dw[tg]$/i.test(String(element.name || ""));
      return false;
    })
    .map((element) => ({
      name: String(element.name || "").replace(/\.dw[tg]$/i, ""),
      documentId,
      workspaceId,
      elementId: element.id || element.elementId,
    }))
    .sort((a, b) => Number(DEFAULT_TEMPLATE_NAME.test(b.name)) - Number(DEFAULT_TEMPLATE_NAME.test(a.name)) || a.name.localeCompare(b.name));
}

/**
 * FeatureScript: the mate connectors the given features made, as
 * [assembly featureId, name] pairs. Ids are checked before they go in.
 */
export function connectorIdsScript(featureIds) {
  const ids = (featureIds || []).filter((id) => /^[A-Za-z0-9_]{1,40}$/.test(id));
  const list = ids.map((id) => `"${id}"`).join(", ");
  return `function(context is Context, queries) {
  var out = [];
  for (var fid in [${list}]) {
    for (var mc in evaluateQuery(context, qBodyType(qCreatedBy(makeId(fid), EntityType.BODY), BodyType.MATE_CONNECTOR))) {
      var opId = lastModifyingOperationId(context, mc);
      var parts = [];
      for (var i = 0; i < size(opId); i += 1) {
        if (opId[i] != "mateConnectorOp") parts = append(parts, opId[i]);
      }
      var s = "";
      for (var i = 0; i < size(parts); i += 1) s = s ~ (i == 0 ? "" : ".") ~ parts[i];
      out = append(out, [s, getProperty(context, { "entity" : mc, "propertyType" : PropertyType.NAME })]);
    }
  }
  return out;
}`;
}

/* ---------------- Build all assemblies (one batch for the whole job) ---------------- */

/** Eli's company custom properties (Company settings > Custom properties), override with env. */
export const DEFAULT_CUSTOM_PROPERTY_IDS = {
  "Drawer Extension": "6b0dd0df9a1a4f71276c491a",
  "Hinge Angle": "6b0dd0fd68c73aa5f731fd16",
};

const SCAN_FIELDS = ["Title 1", "Title 2", "Title 3", "Project", "Description"];
const SCAN_TYPES = ["TITLE_1", "TITLE_2", "TITLE_3", "PROJECT", "DESCRIPTION"];

/**
 * One FeatureScript call that reads everything the build needs from a Part Studio:
 * the tool-made door/drawer connectors ([assembly featureId, name]) and every composite
 * part ([partId, name, Title 1-3, Project, Description, Drawer Extension, Hinge Angle]).
 * Replaces the connector script, GET parts and GET part metadata (checked live 2026-11-30).
 */
export function jobScanScript(customIds = DEFAULT_CUSTOM_PROPERTY_IDS) {
  const id = (name) => String(customIds?.[name] || "").replace(/[^0-9a-f]/gi, "");
  const reads = SCAN_TYPES.map((type, index) => `try silent { v[${index}] = getProperty(context, { "entity" : c, "propertyType" : PropertyType.${type} }); }`).join("\n      ");
  const custom = ["Drawer Extension", "Hinge Angle"].map((name, index) => (id(name)
    ? `try silent { v[${SCAN_TYPES.length + index}] = getProperty(context, { "entity" : c, "propertyType" : PropertyType.CUSTOM, "customPropertyId" : "${id(name)}" }); }`
    : "")).join("\n      ");
  return `function(context is Context, queries) {
  var mcs = [];
  for (var mc in evaluateQuery(context, qBodyType(qEverything(EntityType.BODY), BodyType.MATE_CONNECTOR))) {
    var name = undefined;
    try silent { name = getProperty(context, { "entity" : mc, "propertyType" : PropertyType.NAME }); }
    if (!(name is string) || !match(name, "^Cab \\\\S+ (Door|Drawer|Rollout).*").hasMatch) continue;
    var opId = lastModifyingOperationId(context, mc);
    var s = "";
    var first = true;
    for (var i = 0; i < size(opId); i += 1) {
      if (opId[i] == "mateConnectorOp") continue;
      s = s ~ (first ? "" : ".") ~ opId[i];
      first = false;
    }
    mcs = append(mcs, [s, name]);
  }
  var comps = [];
  for (var c in evaluateQuery(context, qCompositePartsContaining(qEverything(EntityType.BODY)))) {
    var v = [undefined, undefined, undefined, undefined, undefined, undefined, undefined];
    ${reads}
    ${custom}
    comps = append(comps, concatenateArrays([[transientQueriesToStrings(c), getProperty(context, { "entity" : c, "propertyType" : PropertyType.NAME })], v]));
  }
  return [mcs, comps];
}`;
}

/** Scan result -> { connectors: [{id, name}], composites: [{ partId, name, properties }] } */
export function parseScan(value) {
  const [mcs, comps] = Array.isArray(value) ? value : [[], []];
  const connectors = (Array.isArray(mcs) ? mcs : [])
    .filter((row) => Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string")
    .map(([id, name]) => ({ id, name }));
  const names = [...SCAN_FIELDS, "Drawer Extension", "Hinge Angle"];
  const composites = (Array.isArray(comps) ? comps : [])
    .filter((row) => Array.isArray(row) && typeof row[0] === "string")
    .map((row) => {
      const properties = {};
      names.forEach((name, index) => {
        const value = row[2 + index];
        if (value != null && String(value).trim() !== "") properties[name] = String(value);
      });
      return { partId: row[0], name: String(row[1] || ""), bodyType: "composite", properties };
    });
  return { connectors, composites };
}

/**
 * Cabinets ready to build from one or more scans: every "Cab N ..." connector pair,
 * with its box composite "(#N)" and unit composites, and where they live.
 * sources: [{ elementId, scan }]
 */
export function cabinetsFromScans(sources) {
  const byNumber = new Map();
  for (const { elementId, scan } of sources || []) {
    const groups = new Map();
    for (const connector of scan.connectors) {
      const number = cabinetNumberFromConnectors([connector]);
      if (!number) continue;
      if (!groups.has(number)) groups.set(number, []);
      groups.get(number).push(connector);
    }
    for (const [number, connectors] of groups) {
      if (byNumber.has(number)) continue;
      const units = unitsFromConnectors(connectors);
      const { box, unitParts } = compositesFor(scan.composites, number, units);
      byNumber.set(number, {
        number,
        elementId,
        box,
        units: units.filter((unit) => unitParts.has(unit.name)).map((unit) => ({ ...unit, part: unitParts.get(unit.name) })),
        missing: units.filter((unit) => !unitParts.has(unit.name)).map((unit) => unit.name),
      });
    }
    // A cabinet with no doors, drawers or rollouts still gets Cab N (box only) and its drawing.
    for (const part of scan.composites) {
      const number = String(part.name || "").trim().match(/\(#(\S+)\)$/)?.[1];
      if (!number || byNumber.has(number)) continue;
      byNumber.set(number, { number, elementId, box: part, units: [], missing: [] });
    }
  }
  return [...byNumber.values()].sort((a, b) => Number(a.number) - Number(b.number) || String(a.number).localeCompare(String(b.number)));
}

/**
 * Calls for Build all assemblies: one scan per Part Studio, one tab list, then per cabinet
 * create + insert + one mate per door/drawer connector pair + drawing, then one call for
 * every title block, and the Job assembly (create once, one insert for all cabinets).
 */
export function buildCallCount({ partStudios = 1, cabinets = [], drawings = true, createJob = true }) {
  const perCabinet = cabinets.reduce((sum, cab) => sum + 2 + (cab.pairs ?? 0) + (cab.drawing === false || !drawings ? 0 : 1), 0);
  return partStudios + 1 + perCabinet + (cabinets.length ? 1 + 1 + (createJob ? 1 : 0) : 0);
}

/** One POST /metadata/d/{d}/w/{w} for many tabs: [{ elementId, properties }]. */
export function bulkMetadataBody(server, documentId, workspaceId, rows) {
  return {
    items: rows
      .filter((row) => row?.properties?.length)
      .map((row) => ({ href: `${server}/api/metadata/d/${documentId}/w/${workspaceId}/e/${row.elementId}`, properties: row.properties })),
  };
}

export const NAME_PROPERTY_ID = "57f3fb8efa3416c06701d60d";
