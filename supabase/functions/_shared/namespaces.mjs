/**
 * Feature Studio namespaces on custom features and their enum parameters.
 *
 * Seen in Eli's documents (Nov 2026):
 *   same document:      e<elementId>::m<elementMicroversionId>
 *   another document:   d<documentId>::v<versionId>::e<elementId>::m<elementMicroversionId>
 * The CABINET LIBRARY "Kitchen Base" tab uses the second form, pointing at a version of the tools
 * document. A feature copied into another document with the first form fails with
 * "Invalid reference <element>@<microversion>: element does not exist in this document" (the Save bug).
 */

const LOCAL = /^e([0-9a-f]{24})::m([0-9a-f]{24})$/i;
const EXTERNAL = /^d([0-9a-f]{24})::v([0-9a-f]{24})::e([0-9a-f]{24})::m([0-9a-f]{24})$/i;

export function parseNs(namespace) {
  if (typeof namespace !== "string" || !namespace) return null;
  let match = namespace.match(LOCAL);
  if (match) return { kind: "local", elementId: match[1], microversionId: match[2] };
  match = namespace.match(EXTERNAL);
  if (match) {
    return { kind: "external", documentId: match[1], versionId: match[2], elementId: match[3], microversionId: match[4] };
  }
  return { kind: "other", raw: namespace };
}

export function localNs(elementId, microversionId) {
  return `e${elementId}::m${microversionId}`;
}

export function externalNs(documentId, versionId, elementId, microversionId) {
  return `d${documentId}::v${versionId}::e${elementId}::m${microversionId}`;
}

/** Every non-empty namespace string anywhere inside the features (feature and enum parameters). */
export function collectNamespaces(features) {
  const found = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "namespace" && typeof child === "string" && child) found.add(child);
      else walk(child);
    }
  };
  walk(features);
  return found;
}

/** Replace namespaces with mapper(ns) (return the same string to keep it). Mutates and returns value. */
export function rewriteNamespaces(value, mapper) {
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if (key === "namespace" && typeof child === "string" && child) {
        const next = mapper(child);
        if (typeof next === "string") node[key] = next;
      } else {
        walk(child);
      }
    }
  };
  walk(value);
  return value;
}

/** Element ids of the Feature Studios the features use, by document ("" = the features' own doc). */
export function studiosUsed(features) {
  const out = [];
  for (const ns of collectNamespaces(features)) {
    const parsed = parseNs(ns);
    if (parsed && parsed.kind !== "other") out.push({ ns, ...parsed });
  }
  return out;
}
