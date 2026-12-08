/**
 * Feature ids inside Onshape query strings, including qCompressed bodies.
 * Moved here from the old copy-flow codec. The preset adapter and the
 * cabinet grouper both need it; nothing else should.
 */
import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";

const COMPRESSED = /query=qCompressed\(1\.0,"([\s\S]*?)",id\);/g;
const HEX = "0123456789abcdef";

export function splitCompressed(queryString) {
  if (typeof queryString !== "string") return null;
  const match = queryString.match(/^query=qCompressed\(1\.0,"([\s\S]*)",id\);$/);
  if (!match) return null;
  const inner = match[1];
  if (inner.startsWith("%")) return { body: inner, deflated: false };
  const amp = inner.match(/^&([0-9a-f]+)\$([\s\S]*)$/);
  if (!amp) return null;
  try {
    const raw = inflateSync(Buffer.from(amp[2], "base64")).toString("utf8");
    if (raw.length !== parseInt(amp[1], 16) || !raw.startsWith("%")) return null;
    return { body: raw, deflated: true };
  } catch {
    return null;
  }
}

function tokenize(body) {
  if (typeof body !== "string" || !body.startsWith("%")) return null;
  const tokens = [];
  let i = 1;
  while (i < body.length) {
    const kind = body[i];
    i += 1;
    if (kind === "S") {
      const end = body.indexOf("$", i);
      if (end < 0) return null;
      const header = body.slice(i, end).split(".");
      i = end + 1;
      const parts = [];
      for (const piece of header) {
        if (!/^-?[0-9a-f]+$/.test(piece)) return null;
        if (piece.startsWith("-")) {
          parts.push({ ref: piece });
          continue;
        }
        const length = parseInt(piece, 16);
        if (i + length > body.length) return null;
        parts.push({ text: body.slice(i, i + length) });
        i += length;
      }
      tokens.push({ kind, parts });
    } else if (kind === "B") {
      const end = body.indexOf("$", i);
      if (end < 0) return null;
      const lengthText = body.slice(i, end);
      if (!/^[0-9a-f]+$/.test(lengthText)) return null;
      const length = parseInt(lengthText, 16);
      const text = body.slice(end + 1, end + 1 + length);
      if (text.length !== length) return null;
      tokens.push({ kind, text });
      i = end + 1 + length;
    } else if ("MARCDTF".includes(kind)) {
      let j = i;
      while (j < body.length && (HEX.includes(body[j]) || body[j] === "-" || body[j] === ".")) j += 1;
      tokens.push({ kind, raw: body.slice(i, j) });
      i = j;
    } else {
      return null;
    }
  }
  return tokens;
}

function partsOf(body) {
  const tokens = tokenize(body);
  if (!tokens) return null;
  const parts = [];
  for (const token of tokens) {
    if (token.kind !== "S") continue;
    for (const part of token.parts) if (part.text != null) parts.push(part.text);
  }
  return parts;
}

/** Every known feature id that appears in text, including inside qCompressed bodies. */
export function idsInText(text, knownIds) {
  const found = new Set();
  const list = [...knownIds].sort((a, b) => b.length - a.length);
  if (!text || !list.length) return found;
  const chunks = [String(text)];
  for (const match of String(text).matchAll(COMPRESSED)) {
    const split = splitCompressed(`query=qCompressed(1.0,"${match[1]}",id);`);
    if (split?.body) chunks.push(split.body);
  }
  const blob = chunks.join("\n");
  for (const id of list) {
    let from = 0;
    while (from <= blob.length) {
      const at = blob.indexOf(id, from);
      if (at < 0) break;
      const before = at === 0 ? "" : blob[at - 1];
      const after = blob[at + id.length] || "";
      if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) found.add(id);
      from = at + id.length;
    }
  }
  return found;
}

export function queryParts(queryString) {
  const split = splitCompressed(queryString);
  if (!split) return null;
  return partsOf(split.body);
}
