/**
 * Onshape sends messageName "SELECTION" whenever the user selects something, once the panel has
 * sent applicationInit. The item shape matches requestSelectionHighlight in the client-messaging
 * docs: { selectionType: "ENTITY", selectionId: "JHO", entityType: "VERTEX" }. The reply to
 * requestSelection is not documented, so the same fields are read from it too, plus the older
 * names (id, entityId). Returns "cleared" for an empty SELECTION.
 */

const ID_KEYS = ["selectionId", "id", "entityId"];

export function extractSelection(message) {
  if (!message || typeof message !== "object") return null;
  const name = message.messageName || message.message_name || "";
  if (name === "selectItemDialogClosed" || name === "viewerImage") return null;
  const status = String(message.statusCode || message.status || "").toUpperCase();
  if (status === "PENDING" || status === "STOPPED") return null;

  const buckets = [];
  if (Array.isArray(message.selections)) buckets.push(message.selections);
  if (Array.isArray(message.selection)) buckets.push(message.selection);
  if (message.selection && !Array.isArray(message.selection) && typeof message.selection === "object") buckets.push([message.selection]);
  if (Array.isArray(message.selectedItems)) buckets.push(message.selectedItems);

  let sawEmpty = false;
  for (const bucket of buckets) {
    if (!bucket.length) sawEmpty = true;
    // last picked first: Onshape lists selections in the order they were made
    for (const item of [...bucket].reverse()) {
      if (!item || typeof item !== "object") continue;
      for (const key of ID_KEYS) {
        if (typeof item[key] === "string" && item[key]) {
          const entityType = item.entityType || item.type || null;
          return { id: item[key], entityType: entityType ? String(entityType).toUpperCase() : null, messageName: name || null };
        }
      }
    }
  }
  if (name === "SELECTION" && (sawEmpty || !buckets.length)) return "cleared";
  return null;
}
