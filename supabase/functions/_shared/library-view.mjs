import { TOOL_STUDIO_NAMES } from "./constants.mjs";
import { displayFeatureName, groupCabinets, isCabinetRoot, isSketchFeature, mainFaceEdge } from "./cabinet-graph.mjs";
import { cabinetViewMatrix, formatCabinetSize, frontNormal } from "./sketch-placement.mjs";
import { roomOf } from "./feature-copy.mjs";
import { namedConnectorsOf } from "./connectors.mjs";

/**
 * Tab folders from GET /documents/d/{did}/w/{wid}/contents ("folders" is a tree of
 * BTElementGroup nodes, each with groupName and groups; leaves are BTDocumentElementReference
 * with elementId). Returns elementId -> { path: [folder names], order } in tab order.
 */
export function folderIndex(tree) {
  const index = new Map();
  let order = 0;
  const walk = (node, path) => {
    if (!node || typeof node !== "object") return;
    const type = String(node.btType || "");
    if (type.startsWith("BTDocumentElementReference") || (node.elementId && !node.groups)) {
      if (node.elementId) index.set(node.elementId, { path, order: order++ });
      return;
    }
    const name = String(node.groupName || "").trim();
    const next = name ? [...path, name] : path;
    for (const child of node.groups || []) walk(child, next);
  };
  walk(tree, []);
  return index;
}

function elementType(element) {
  return element?.elementType || element?.type || "";
}

function sizeOf(cabinet) {
  const byId = new Map(cabinet.features.map((feature) => [feature.featureId, feature]));
  const sketch = byId.get(cabinet.baseSketchIds?.[0]) || cabinet.features.find(isSketchFeature);
  return formatCabinetSize(sketch, cabinet.features.filter(isCabinetRoot));
}

/** View for the cabinet's picture: from its front (main face edge), a little from the side and above. */
function viewOf(cabinet) {
  const root = cabinet.features.find(isCabinetRoot);
  const face = mainFaceEdge(root);
  const sketch = face ? cabinet.features.find((feature) => feature.featureId === face.sketchFeatureId) : null;
  return cabinetViewMatrix(sketch ? frontNormal(sketch, face.entityId) : null);
}

function summary(cabinet) {
  return {
    viewMatrix: viewOf(cabinet),
    id: cabinet.id,
    name: cabinet.name,
    label: cabinet.label,
    typeWord: cabinet.typeWord,
    sizeLabel: sizeOf(cabinet),
    featureCount: cabinet.features.length,
    hasDrawersOrDoors: cabinet.features.some((feature) => feature.featureType === "cabinetDoorOrDrawer"),
    room: roomOf(cabinet.features.find(isCabinetRoot) || {}),
    connectors: namedConnectorsOf(cabinet),
  };
}

export function buildLibraryPayload({ elements, featuresByElementId, folders = null }) {
  const categories = [];
  const index = folderIndex(folders);
  for (const element of elements || []) {
    const type = String(elementType(element)).toUpperCase();
    const name = element?.name || "Untitled";
    const elementId = element?.id || element?.elementId;
    if (!elementId || type !== "PARTSTUDIO" || TOOL_STUDIO_NAMES.includes(name)) continue;
    const grouped = groupCabinets(featuresByElementId?.[elementId] || []);
    categories.push({
      elementId,
      name,
      folderPath: index.get(elementId)?.path || [],
      tabOrder: index.get(elementId)?.order ?? 100000 + categories.length,
      jobSettingsFeatureId: grouped.jobSettingsFeatureId,
      cabinets: grouped.cabinets.filter((cabinet) => !cabinet.features.find(isCabinetRoot)?.suppressed).map((cabinet) => ({ ...cabinet, ...summary(cabinet) })),
    });
  }
  categories.sort((a, b) => a.tabOrder - b.tabOrder);
  return { categories, toolStudios: [], hasFolders: categories.some((category) => category.folderPath.length) };
}

export function publicLibrary(payload) {
  return {
    documentId: payload.documentId,
    workspaceId: payload.workspaceId,
    microversion: payload.microversion,
    fromCache: Boolean(payload.fromCache),
    hasFolders: Boolean(payload.hasFolders),
    categories: (payload.categories || []).map((category) => ({
      elementId: category.elementId,
      name: category.name,
      folderPath: category.folderPath || [],
      cabinetCount: category.cabinets.length,
      cabinets: category.cabinets.map((cabinet) => ({
        id: cabinet.id,
        name: cabinet.name,
        typeWord: cabinet.typeWord,
        sizeLabel: cabinet.sizeLabel,
        featureCount: cabinet.featureCount,
        hasDrawersOrDoors: cabinet.hasDrawersOrDoors,
        room: cabinet.room || "",
        connectors: cabinet.connectors || [],
      })),
    })),
  };
}

/** Save tab: the cabinets in the open Part Studio, each with its own name and its overrides. */
export function publicJob(features, overridesFor, statuses = null) {
  const grouped = groupCabinets(features || []);
  return {
    jobSettingsFeatureId: grouped.jobSettingsFeatureId,
    cabinets: grouped.cabinets.map((cabinet) => {
      const required = new Set([cabinet.rootId, ...(cabinet.baseSketchIds || [])]);
      return {
        ...summary(cabinet),
        label: cabinet.label,
        features: cabinet.features.map((feature) => ({
          featureId: feature.featureId,
          name: displayFeatureName(feature, cabinet.label),
          featureType: feature.featureType || null,
          sketch: isSketchFeature(feature),
          required: required.has(feature.featureId),
          needs: cabinet.refs?.[feature.featureId] || [],
          suppressed: Boolean(feature.suppressed),
          status: statuses?.[feature.featureId]?.type || null,
          message: statuses?.[feature.featureId]?.message || null,
        })),
        overrides: overridesFor ? overridesFor(cabinet) : { groups: [], specsFound: false },
      };
    }),
  };
}

export function findCategory(payload, elementId) {
  return (payload?.categories || []).find((category) => category.elementId === elementId) || null;
}

export function findCabinet(category, cabinetId) {
  return (category?.cabinets || []).find((cabinet) => cabinet.id === cabinetId) || null;
}
