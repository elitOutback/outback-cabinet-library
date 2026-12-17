/**
 * Browse list built from preset rows. No Onshape reads.
 * Categories keep the folder-picker shape the panel already uses:
 * folderPath, name, elementId, cabinets.
 */

function slug(folderPath, category) {
  const text = `${(folderPath || []).join("/")}/${category || ""}`;
  let hash = 0;
  for (const char of text) hash = (hash * 33 + char.charCodeAt(0)) >>> 0;
  return `preset-${hash.toString(16)}`;
}

/** the earlier version Use previous version would bring back (the last one that went in without an error first) */
function fallbackOf(row) {
  const ref = row.source_ref || {};
  if (ref.lastGood?.namespace && ref.lastGood.namespace !== row.namespace) return ref.lastGood;
  if (ref.previous?.namespace && ref.previous.namespace !== row.namespace) return ref.previous;
  return null;
}

function card(row) {
  const manifest = row.manifest || {};
  return {
    id: row.id,
    shortId: row.short_id,
    name: row.name,
    featureType: row.feature_type,
    sizeLabel: manifest.sizeLabel || "",
    featureCount: (manifest.params || manifest.parameters || []).length,
    status: row.status || "ready",
    thumbnailSvg: row.thumbnail_svg || "",
    namespace: row.namespace || "",
    rooms: manifest.rooms || [],
    groupNotes: row.group_notes || [],
    toolsVersionId: row.tools_version_id || "",
    problems: row.problems || [],
    hasFallback: Boolean(fallbackOf(row)),
    fallbackAt: fallbackOf(row)?.at || "",
  };
}

export function publicLibrary(rows, { documentId = null } = {}) {
  const groups = new Map();
  for (const row of rows || []) {
    const folderPath = Array.isArray(row.folder_path) ? row.folder_path : [];
    const category = row.category || "Cabinets";
    const key = `${folderPath.join("\u0001")}\u0000${category}`;
    if (!groups.has(key)) groups.set(key, { folderPath, category, presets: [] });
    groups.get(key).presets.push(row);
  }
  const categories = [...groups.values()].map((group) => ({
    elementId: slug(group.folderPath, group.category),
    name: group.category,
    folderPath: group.folderPath,
    cabinetCount: group.presets.length,
    cabinets: group.presets.map(card),
  }));
  return {
    documentId,
    workspaceId: null,
    microversion: null,
    fromCache: false,
    hasFolders: categories.some((category) => category.folderPath.length > 0),
    categories,
  };
}
