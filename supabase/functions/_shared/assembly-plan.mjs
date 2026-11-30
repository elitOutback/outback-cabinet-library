/**
 * Full-assembly insert, as a list of Onshape calls. The server runs the list.
 * Nothing here calls Onshape, so the call count is testable.
 *
 * Document tab folders are not in the public Documents API (the generated client
 * has no create-folder method; a 2025 Onshape forum answer says the same).
 * Tabs are named "Cab N - ..." instead. GET /documents/.../contents can read
 * folders that already exist; it does not create them.
 */

export const JOB_ASSEMBLY_NAME = "Job";
export const LANDSCAPE_LETTER = "A";

const PAIR = /^(.*) (Hinge|Slide|Center)$/;

export function unitsFromConnectors(connectorNames) {
  const names = new Set(connectorNames || []);
  const units = new Map();
  for (const name of names) {
    const match = String(name).match(PAIR);
    if (!match || match[1] === "") continue;
    const opening = `${match[1]} ${match[2]} Opening`;
    if (!names.has(opening)) continue;
    if (!units.has(match[1])) units.set(match[1], { name: match[1], pairs: [] });
    const kind = match[2] === "Hinge" ? "revolute" : match[2] === "Slide" ? "slider" : "fastened";
    units.get(match[1]).pairs.push({ kind, a: name, b: opening });
  }
  return [...units.values()].map((unit) => ({
    ...unit,
    role: /rollout/i.test(unit.name) ? "rollout" : /drawer/i.test(unit.name) ? "drawer" : "door",
  }));
}

function tabName(number, role, unitName) {
  const prefix = `Cab ${number}`;
  if (role === "box") return `${prefix} - Box`;
  if (role === "cabinet") return prefix;
  if (role === "drawing") return `${prefix} - Drawing`;
  const word = role === "rollout" ? "Rollout" : role === "drawer" ? "Drawer" : "Door";
  const index = String(unitName || "").match(/(\d+)\s*$/)?.[1] || "1";
  return `${prefix} - ${word} ${index}`;
}

/**
 * Minimum Onshape calls for one full-assembly insert after the parts are in
 * the Part Studio. Retries add more and are counted when they happen.
 */
export function assemblyPlan({
  cabinetNumber,
  connectorNames = [],
  elementNames = [],
  template = null,
}) {
  const units = unitsFromConnectors(connectorNames);
  const createJob = !elementNames.includes(JOB_ASSEMBLY_NAME);
  const steps = [
    { op: "parts" },
    { op: "metadata" },
    { op: "elements" },
  ];
  steps.push({ op: "createAssembly", name: tabName(cabinetNumber, "box"), role: "box" });
  for (const unit of units) {
    steps.push({ op: "createAssembly", name: tabName(cabinetNumber, unit.role, unit.name), role: unit.role, unit: unit.name });
  }
  steps.push({ op: "createAssembly", name: tabName(cabinetNumber, "cabinet"), role: "cabinet" });
  if (createJob) steps.push({ op: "createAssembly", name: JOB_ASSEMBLY_NAME, role: "job" });
  steps.push({ op: "instance", into: "box" });
  for (const unit of units) steps.push({ op: "instance", into: unit.name });
  steps.push({ op: "instance", into: "cabinet", what: "box" });
  for (const unit of units) steps.push({ op: "instance", into: "cabinet", what: unit.name });
  steps.push({ op: "instance", into: "job", what: "cabinet" });
  steps.push({ op: "definition", assembly: "cabinet" });
  for (const unit of units) {
    for (const pair of unit.pairs) steps.push({ op: "mate", kind: pair.kind, unit: unit.name });
  }
  steps.push({ op: "drawing", template: Boolean(template) });
  steps.push({ op: "sheet", size: LANDSCAPE_LETTER });
  return {
    cabinetNumber: String(cabinetNumber),
    units,
    createJob,
    folders: "name-prefix",
    names: {
      box: tabName(cabinetNumber, "box"),
      cabinet: tabName(cabinetNumber, "cabinet"),
      drawing: tabName(cabinetNumber, "drawing"),
      job: JOB_ASSEMBLY_NAME,
      units: units.map((unit) => tabName(cabinetNumber, unit.role, unit.name)),
    },
    steps,
    calls: steps.length,
  };
}

/** Parts-only insert once the library listing is warm. */
export function partsOnlyInsertCalls({ featureCount, usesConnector = true, toolLookup = false }) {
  return 1 + (usesConnector ? 1 : 0) + 1 + (toolLookup ? 1 : 0) + featureCount;
}

/**
 * Mate feature. Limits use the parameter ids an Onshape employee showed on a
 * limited revolute mate (limitsEnabled, limitAxialZMin, limitAxialZMax).
 * Slider uses those same ids with an inch expression. That slider mapping is
 * not a separate example in the assemblies guide.
 */
export function mateFeature({ name, kind, featureIdA, featureIdB, limitExpression }) {
  const value = kind === "slider" ? "SLIDER" : kind === "revolute" ? "REVOLUTE" : "FASTENED";
  const parameters = [
    { btType: "BTMParameterEnum-145", parameterId: "mateType", enumName: "Mate type", value, namespace: "" },
    {
      btType: "BTMParameterQueryWithOccurrenceList-67",
      parameterId: "mateConnectorsQuery",
      queries: [featureIdA, featureIdB].map((featureId) => ({
        btType: "BTMFeatureQueryWithOccurrence-157",
        path: [],
        featureId,
        queryData: "",
      })),
    },
  ];
  if (kind !== "fastened" && limitExpression) {
    parameters.push({ btType: "BTMParameterBoolean-144", parameterId: "limitsEnabled", value: true });
    parameters.push({ btType: "BTMParameterNullableQuantity-807", parameterId: "limitAxialZMin", expression: kind === "slider" ? "0 in" : "0 deg", isNull: false });
    parameters.push({ btType: "BTMParameterNullableQuantity-807", parameterId: "limitAxialZMax", expression: limitExpression, isNull: false });
  }
  return {
    btType: "BTFeatureDefinitionCall-1406",
    feature: {
      btType: "BTMMate-64",
      featureType: "mate",
      name,
      suppressed: false,
      namespace: "",
      version: 2,
      returnAfterSubfeatures: false,
      subFeatures: [],
      parameters,
    },
  };
}

/**
 * Drawing create body. The drawings guide shows a template drawing and an
 * assembly drawing as two different examples. Both sets of fields are sent
 * together here. Whether Onshape accepts that combination was not called
 * from this environment.
 */
export function drawingCreateBody({ name, assemblyElementId, template }) {
  const body = {
    drawingName: name,
    elementId: assemblyElementId,
    views: "one",
  };
  if (template?.documentId) {
    body.templateDocumentId = template.documentId;
    body.templateWorkspaceId = template.workspaceId;
    body.templateElementId = template.elementId;
  }
  return body;
}

export function landscapeLetterEdit(logicalId = "1") {
  return {
    description: "Landscape letter",
    jsonRequests: [
      {
        messageName: "onshapeEditSheets",
        formatVersion: "2021-01-01",
        sheets: [{ logicalId, size: LANDSCAPE_LETTER }],
      },
    ],
  };
}

export function limitFor(kind, properties) {
  if (kind === "revolute") return properties?.hingeAngle || "110 deg";
  if (kind === "slider") return properties?.drawerExtension || null;
  return null;
}
