/**
 * The element right panel documents the requestSelection call, including
 * VERTEX, but it does not document the reply fields. Accept the id under
 * the names used elsewhere in the client-messaging docs (selectionId, id,
 * entityId) and ignore messages that are still pending.
 */

const ID_KEYS = ["selectionId", "id", "entityId"];

export function extractSelection(message) {
  if (!message || typeof message !== "object") return null;
  const name = message.messageName || message.message_name || "";
  if (name === "selectItemDialogClosed") return null;
  const status = String(message.statusCode || message.status || "").toUpperCase();
  if (status === "PENDING" || status === "STOPPED") return null;

  const buckets = [];
  if (Array.isArray(message.selections)) buckets.push(message.selections);
  if (Array.isArray(message.selection)) buckets.push(message.selection);
  if (message.selection && !Array.isArray(message.selection)) buckets.push([message.selection]);

  for (const bucket of buckets) {
    for (const item of bucket) {
      if (!item || typeof item !== "object") continue;
      for (const key of ID_KEYS) {
        if (typeof item[key] === "string" && item[key]) {
          return {
            id: item[key],
            entityType: item.entityType || item.type || null,
            messageName: name || null,
          };
        }
      }
    }
  }
  return null;
}
