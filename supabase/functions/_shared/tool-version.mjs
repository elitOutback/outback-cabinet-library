/**
 * Custom-feature namespace strings.
 *
 * The features guide documents this shape for a referenced studio:
 *   e{elementId}::m{microversionId}
 * https://onshape-public.github.io/docs/api-adv/featureaccess/
 * (decal example: keep the e prefix and the ::m separator)
 *
 * An Onshape employee also described the namespace as containing the
 * document id, version id, and element id when the feature is copied to
 * another document (forum, June 2022). This module does not invent that
 * longer form. It only replaces the 24-hex id after ::m inside a namespace
 * Onshape already stored, and only when the element id is one of the known
 * tool Feature Studios.
 */

const NAMED = /^(.*\be)([0-9a-f]{24})::m([0-9a-f]{24})$/i;

export function parseNamespace(namespace) {
  if (typeof namespace !== "string") return null;
  const match = namespace.match(NAMED);
  if (!match) return null;
  return {
    elementId: match[2],
    microversionId: match[3],
    prefix: `${match[1]}${match[2]}::m`,
  };
}

export function retargetNamespace(namespace, { elementIds, nextMicroversion }) {
  const parsed = parseNamespace(namespace);
  if (!parsed) {
    return { namespace, updated: false, reason: "unrecognized" };
  }
  const known = new Set((elementIds || []).map((id) => id.toLowerCase()));
  if (!known.has(parsed.elementId.toLowerCase())) {
    return { namespace, updated: false, reason: "not-a-tool-studio" };
  }
  if (!nextMicroversion || !/^[0-9a-f]{24}$/i.test(nextMicroversion)) {
    return { namespace, updated: false, reason: "no-current-microversion" };
  }
  if (parsed.microversionId.toLowerCase() === nextMicroversion.toLowerCase()) {
    return { namespace, updated: false, reason: "already-current" };
  }
  return {
    namespace: `${parsed.prefix}${nextMicroversion}`,
    updated: true,
    reason: "microversion-replaced",
    from: parsed.microversionId,
    elementId: parsed.elementId,
  };
}

/**
 * Pick the version snapshot to treat as "current tools".
 * getDocumentVersions returns microversion and id. createdAt is not in the
 * guide's sample, so when it is missing we use the last entry.
 * https://onshape-public.github.io/docs/api-adv/documents/
 */
export function pickLatestVersion(versions) {
  const list = Array.isArray(versions) ? versions : versions?.items || versions?.versions || versions?.results || [];
  if (!list.length) return null;
  const dated = list.filter((row) => row && (row.createdAt || row.timestamp));
  const pool = dated.length ? dated : list;
  const sorted = [...pool].sort((a, b) => {
    const ad = Date.parse(a.createdAt || a.timestamp || 0);
    const bd = Date.parse(b.createdAt || b.timestamp || 0);
    if (Number.isFinite(ad) && Number.isFinite(bd) && ad !== bd) return ad - bd;
    return 0;
  });
  const chosen = dated.length ? sorted[sorted.length - 1] : list[list.length - 1];
  return {
    id: chosen.id || chosen.versionId || null,
    name: chosen.name || null,
    microversion: chosen.microversion || chosen.microversionId || null,
  };
}

export function collectToolStamp(features) {
  const namespaces = {};
  for (const feature of features || []) {
    if (!feature?.namespace || !feature.featureType) continue;
    namespaces[feature.featureType] = feature.namespace;
  }
  return { v: 1, namespaces };
}

export function readToolStamp(sketch) {
  const params = sketch?.parameters || [];
  const stamp = params.find((param) => param?.parameterId === "outbackToolStamp");
  if (!stamp || typeof stamp.value !== "string") return null;
  try {
    const parsed = JSON.parse(stamp.value);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function upsertToolStamp(sketch, stamp) {
  const copy = structuredClone(sketch);
  copy.parameters = Array.isArray(copy.parameters) ? copy.parameters : [];
  const value = JSON.stringify(stamp);
  const existing = copy.parameters.find((param) => param?.parameterId === "outbackToolStamp");
  if (existing) {
    existing.btType = existing.btType || "BTMParameterString-149";
    existing.value = value;
  } else {
    copy.parameters.push({
      btType: "BTMParameterString-149",
      parameterId: "outbackToolStamp",
      value,
    });
  }
  return copy;
}
