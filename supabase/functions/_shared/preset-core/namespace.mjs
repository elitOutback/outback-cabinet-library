/** Feature Studio namespaces. Same two shapes Onshape stores on a feature. */

const LOCAL = /^e([0-9a-f]{24})::m([0-9a-f]{24})$/i;
const EXTERNAL = /^d([0-9a-f]{24})::v([0-9a-f]{24})::e([0-9a-f]{24})::m([0-9a-f]{24})$/i;

export function parseNs(namespace) {
  if (typeof namespace !== "string" || !namespace || namespace === "-") return null;
  let match = namespace.match(LOCAL);
  if (match) return { kind: "local", elementId: match[1], microversionId: match[2] };
  match = namespace.match(EXTERNAL);
  if (match) {
    return {
      kind: "external",
      documentId: match[1],
      versionId: match[2],
      elementId: match[3],
      microversionId: match[4],
    };
  }
  return { kind: "other", raw: namespace };
}
