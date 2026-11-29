import { TOOL_STUDIO_NAMES } from "./constants.mjs";
import {
  cabinetDisplayName,
  groupCabinets,
  isSketchFeature,
  listStyleChoices,
  summarizeCabinet,
} from "./feature-copy.mjs";
import { formatCabinetSize } from "./sketch-placement.mjs";

function elementType(element) {
  return element?.elementType || element?.type || "";
}

export function buildLibraryPayload({ elements, featuresByElementId }) {
  const categories = [];
  const toolStudios = [];
  for (const element of elements || []) {
    const type = elementType(element);
    const name = element?.name || "Untitled";
    const elementId = element?.id || element?.elementId;
    if (!elementId) continue;
    if (String(type).toUpperCase() === "FEATURESTUDIO") {
      if (TOOL_STUDIO_NAMES.includes(name)) toolStudios.push({ elementId, name });
      continue;
    }
    if (String(type).toUpperCase() !== "PARTSTUDIO") continue;
    if (TOOL_STUDIO_NAMES.includes(name)) continue;
    const features = featuresByElementId?.[elementId] || [];
    const grouped = groupCabinets(features);
    const cabinets = grouped.cabinets.map((cabinet) => {
      const sketch = cabinet.features.find(isSketchFeature);
      const sizeLabel = formatCabinetSize(sketch, cabinet.features);
      return {
        ...summarizeCabinet(cabinet, sizeLabel),
        features: cabinet.features,
      };
    });
    categories.push({
      elementId,
      name,
      jobSettingsFeatureId: grouped.jobSettingsFeatureId,
      planeFaces: null,
      cabinets,
    });
  }
  return { categories, toolStudios };
}

export function publicLibrary(payload) {
  return {
    documentId: payload.documentId,
    workspaceId: payload.workspaceId,
    microversion: payload.microversion,
    fromCache: Boolean(payload.fromCache),
    toolStudios: payload.toolStudios || [],
    categories: (payload.categories || []).map((category) => ({
      elementId: category.elementId,
      name: category.name,
      cabinetCount: category.cabinets.length,
      cabinets: category.cabinets.map((cabinet) => ({
        id: cabinet.id,
        name: cabinet.name,
        sizeLabel: cabinet.sizeLabel,
        featureCount: cabinet.featureCount,
        hasNamedBackLeft: cabinet.hasNamedBackLeft,
        toolStamp: cabinet.toolStamp,
      })),
    })),
  };
}

export function publicJob(features) {
  const grouped = groupCabinets(features || []);
  return {
    jobSettingsFeatureId: grouped.jobSettingsFeatureId,
    cabinets: grouped.cabinets.map((cabinet) => {
      const sketch = cabinet.features.find(isSketchFeature);
      const summary = summarizeCabinet(cabinet, formatCabinetSize(sketch, cabinet.features));
      return {
        ...summary,
        features: cabinet.features.map((feature) => ({
          featureId: feature.featureId,
          name: feature.name || feature.featureType || "Feature",
          featureType: feature.featureType || null,
          sketch: isSketchFeature(feature),
        })),
        styles: listStyleChoices(cabinet.features),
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

export function displayNameOf(cabinet) {
  return cabinet?.name || cabinetDisplayName(cabinet);
}
