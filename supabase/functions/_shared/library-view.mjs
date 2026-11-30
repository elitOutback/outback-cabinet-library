import { TOOL_STUDIO_NAMES } from "./constants.mjs";
import { displayFeatureName, groupCabinets, isCabinetRoot, isSketchFeature } from "./cabinet-graph.mjs";
import { formatCabinetSize } from "./sketch-placement.mjs";
import { roomOf } from "./feature-copy.mjs";

function elementType(element) {
  return element?.elementType || element?.type || "";
}

function sizeOf(cabinet) {
  const byId = new Map(cabinet.features.map((feature) => [feature.featureId, feature]));
  const sketch = byId.get(cabinet.baseSketchIds?.[0]) || cabinet.features.find(isSketchFeature);
  return formatCabinetSize(sketch, cabinet.features.filter(isCabinetRoot));
}

function summary(cabinet) {
  return {
    id: cabinet.id,
    name: cabinet.name,
    label: cabinet.label,
    typeWord: cabinet.typeWord,
    sizeLabel: sizeOf(cabinet),
    featureCount: cabinet.features.length,
    hasDrawersOrDoors: cabinet.features.some((feature) => feature.featureType === "cabinetDoorOrDrawer"),
    room: roomOf(cabinet.features.find(isCabinetRoot) || {}),
  };
}

export function buildLibraryPayload({ elements, featuresByElementId }) {
  const categories = [];
  for (const element of elements || []) {
    const type = String(elementType(element)).toUpperCase();
    const name = element?.name || "Untitled";
    const elementId = element?.id || element?.elementId;
    if (!elementId || type !== "PARTSTUDIO" || TOOL_STUDIO_NAMES.includes(name)) continue;
    const grouped = groupCabinets(featuresByElementId?.[elementId] || []);
    categories.push({
      elementId,
      name,
      jobSettingsFeatureId: grouped.jobSettingsFeatureId,
      cabinets: grouped.cabinets.filter((cabinet) => !cabinet.features.find(isCabinetRoot)?.suppressed).map((cabinet) => ({ ...cabinet, ...summary(cabinet) })),
    });
  }
  return { categories, toolStudios: [] };
}

export function publicLibrary(payload) {
  return {
    documentId: payload.documentId,
    workspaceId: payload.workspaceId,
    microversion: payload.microversion,
    fromCache: Boolean(payload.fromCache),
    categories: (payload.categories || []).map((category) => ({
      elementId: category.elementId,
      name: category.name,
      cabinetCount: category.cabinets.length,
      cabinets: category.cabinets.map((cabinet) => ({
        id: cabinet.id,
        name: cabinet.name,
        typeWord: cabinet.typeWord,
        sizeLabel: cabinet.sizeLabel,
        featureCount: cabinet.featureCount,
        hasDrawersOrDoors: cabinet.hasDrawersOrDoors,
        room: cabinet.room || "",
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
