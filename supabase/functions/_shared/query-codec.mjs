/**
 * Read and rewrite the feature ids inside Onshape query strings.
 *
 * Onshape stores most picks as
 *   query=qCompressed(1.0,"<body>",id);
 * where <body> is either the plain form "%..." or "&<hexLength>$<base64 zlib of the plain form>".
 *
 * The plain form is a token stream (worked out from Eli's Part Studios, every query string in the
 * test document round-trips through this tokenizer unchanged):
 *   B<hex>$<text>      a type name of <hex> characters
 *   S<h1>.<h2>...$<..> one string made of parts; a positive h is a new part of that many characters,
 *                      a negative -h is a back-reference to an earlier part (no characters follow)
 *   M<hex> A<hex> R<hex> C<hex>   map / array / string reference / type reference
 *   D<number> T F      number, true, false
 * An operation id such as "Fz8Fe6fhjq2D2kp_1.wireOp" is written as S11.6$Fz8Fe6fhjq2D2kp_1wireOp,
 * so a feature id is always one whole part. Changing a feature id only means swapping that part and
 * writing its new length; back-references keep their index because the number of parts is unchanged.
 *
 * Any query string that does not tokenize is left exactly as it was and reported, never guessed at.
 */
import { Buffer } from "node:buffer";
import { inflateSync } from "node:zlib";

const COMPRESSED = /^query=qCompressed\(1\.0,"([\s\S]*)",id\);$/;
const HEX = "0123456789abcdef";

export function splitCompressed(queryString) {
  if (typeof queryString !== "string") return null;
  const match = queryString.match(COMPRESSED);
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

export function joinCompressed(body) {
  return `query=qCompressed(1.0,"${body}",id);`;
}

/** Tokenize a plain-form body. Returns null when the body does not follow the grammar above. */
export function tokenize(body) {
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

export function untokenize(tokens) {
  let out = "%";
  for (const token of tokens) {
    if (token.kind === "S") {
      const header = token.parts.map((part) => (part.ref ? part.ref : part.text.length.toString(16)));
      out += `S${header.join(".")}$${token.parts.map((part) => part.text || "").join("")}`;
    } else if (token.kind === "B") {
      out += `B${token.text.length.toString(16)}$${token.text}`;
    } else {
      out += `${token.kind}${token.raw}`;
    }
  }
  return out;
}

/** Every string part in a body (feature ids, entity ids, words). */
export function bodyParts(body) {
  const tokens = tokenize(body);
  if (!tokens) return null;
  const parts = [];
  for (const token of tokens) {
    if (token.kind !== "S") continue;
    for (const part of token.parts) if (part.text != null) parts.push(part.text);
  }
  return parts;
}

/** Feature ids (from `ids`) that a query string points at. */
export function idsInQueryString(queryString, ids) {
  const found = new Set();
  if (typeof queryString !== "string" || !queryString) return found;
  const split = splitCompressed(queryString);
  if (split) {
    const parts = bodyParts(split.body);
    if (parts) {
      for (const part of parts) if (ids.has(part)) found.add(part);
      return found;
    }
    for (const id of ids) if (split.body.includes(id)) found.add(id);
    return found;
  }
  for (const id of ids) if (queryString.includes(`"${id}"`)) found.add(id);
  return found;
}

/**
 * Swap feature ids inside one query string.
 * Returns { queryString, changed, ok } where ok=false means the string could not be read and was kept.
 */
export function remapQueryString(queryString, idMap) {
  if (typeof queryString !== "string" || !queryString || !idMap.size) {
    return { queryString, changed: false, ok: true };
  }
  const split = splitCompressed(queryString);
  if (split) {
    const tokens = tokenize(split.body);
    if (!tokens) {
      const touches = [...idMap.keys()].some((id) => split.body.includes(id));
      return { queryString, changed: false, ok: !touches };
    }
    let changed = false;
    for (const token of tokens) {
      if (token.kind !== "S") continue;
      for (const part of token.parts) {
        if (part.text != null && idMap.has(part.text)) {
          part.text = idMap.get(part.text);
          changed = true;
        }
      }
    }
    if (!changed) return { queryString, changed: false, ok: true };
    return { queryString: joinCompressed(untokenize(tokens)), changed: true, ok: true };
  }
  let next = queryString;
  for (const [from, to] of idMap) {
    next = next.split(`"${from}"`).join(`"${to}"`);
  }
  return { queryString: next, changed: next !== queryString, ok: true };
}

/**
 * The sketch entity a query picks, as the sketch stores it ("LHFykp1kIBbD.0"), plus the sketch
 * feature id. Used to find the main face edge of a Cabinet Shape.
 */
export function sketchEntityOfQuery(queryString) {
  const split = splitCompressed(queryString);
  if (!split) return null;
  const tokens = tokenize(split.body);
  if (!tokens) return null;
  const strings = [];
  const table = [];
  for (const token of tokens) {
    if (token.kind !== "S") continue;
    const pieces = [];
    for (const part of token.parts) {
      if (part.text != null) {
        table.push(part.text);
        pieces.push(part.text);
      } else {
        pieces.push(table[parseInt(part.ref.slice(1), 16)] ?? "");
      }
    }
    strings.push(pieces);
  }
  const keyAt = strings.findIndex((pieces) => pieces.join("") === "sketchEntityId");
  if (keyAt < 0 || !strings[keyAt + 1]) return null;
  const opAt = strings.findIndex((pieces) => pieces.length >= 2 && pieces[pieces.length - 1] === "wireOp");
  return {
    entityId: strings[keyAt + 1].join("."),
    sketchFeatureId: opAt >= 0 ? strings[opAt][0] : null,
  };
}
