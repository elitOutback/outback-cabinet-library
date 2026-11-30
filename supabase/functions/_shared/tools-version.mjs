/**
 * Keep cabinets on the newest cabinet tools. Saved and inserted cabinets point at a version of the
 * tools document ("d<tools>::v<version>::e<studio>::m<mv>"). These helpers move only references to
 * the tools document onto its newest version; any other reference is left as it is.
 */
import { collectNamespaces, externalNs, parseNs, rewriteNamespaces } from "./namespaces.mjs";

/**
 * latest = { id, name, elements: Map(elementId -> microversion at that version) }.
 * Returns the new namespace, the same one when it is not a tools reference or already newest,
 * or null when the Feature Studio is not in the newest version (then it should be kept).
 */
export function retargetNs(ns, toolsDocumentId, latest) {
  const parsed = parseNs(ns);
  if (!latest || parsed?.kind !== "external" || parsed.documentId !== toolsDocumentId) return ns;
  const mv = latest.elements.get(parsed.elementId);
  if (!mv) return null;
  return externalNs(toolsDocumentId, latest.id, parsed.elementId, mv);
}

/**
 * Which features of a Part Studio need re-pointing. Returns
 * [{ feature, updated, fromVersions: [versionId], missing: boolean }] for features that change
 * (or would, but a Feature Studio is missing from the newest version).
 */
export function retargetPlan(features, toolsDocumentId, latest) {
  const out = [];
  for (const feature of features || []) {
    const fromVersions = new Set();
    const refs = new Map();
    let changes = false;
    let missing = false;
    for (const ns of collectNamespaces([feature])) {
      const next = retargetNs(ns, toolsDocumentId, latest);
      if (next === null) missing = true;
      else if (next !== ns) {
        changes = true;
        const parsed = parseNs(ns);
        fromVersions.add(parsed.versionId);
        refs.set(`${parsed.elementId}:${parsed.versionId}`, { elementId: parsed.elementId, versionId: parsed.versionId });
      }
    }
    if (!changes && !missing) continue;
    const updated = missing
      ? null
      : rewriteNamespaces(structuredClone(feature), (ns) => retargetNs(ns, toolsDocumentId, latest) ?? ns);
    out.push({ feature, updated, fromVersions: [...fromVersions], refs: [...refs.values()], missing });
  }
  return out;
}

/**
 * Body for Onshape's "update references" call (POST /elements/.../updatereferences): for each
 * Feature Studio, the features (by nodeId) to point at a version. Onshape won't take a changed
 * namespace through the feature update call ("Feature does not match"), so this is how a feature
 * moves to another tools version. direction "forward" = to the newest version, "back" = to the
 * version each feature had before.
 */
export function referenceUpdates(changes, toolsDocumentId, latestVersionId, direction = "forward") {
  const groups = new Map();
  for (const change of changes) {
    if (!change.feature?.nodeId) continue;
    for (const ref of change.refs || []) {
      const versionId = direction === "forward" ? latestVersionId : ref.versionId;
      const key = `${ref.elementId}:${versionId}`;
      if (!groups.has(key)) groups.set(key, { elementId: ref.elementId, versionId, ids: new Set() });
      groups.get(key).ids.add(change.feature.nodeId);
    }
  }
  return {
    referenceUpdates: [...groups.values()].map((group) => ({
      toReference: { documentId: toolsDocumentId, versionId: group.versionId, elementId: group.elementId, elementType: "FEATURESTUDIO" },
      idsToUpdate: [...group.ids],
    })),
  };
}
