/**
 * The boxes each cabinet tool asks for, with their defaults, per tools version.
 *
 * Onshape does not fill dialog defaults for a feature called from a preset, so a box the tool needs that the preset
 * does not send stops the tool (Dec 17 2026: Storage Console went red because the Dec 15 tools added "Switch face"
 * to Angle butt corner rows). Before a preset is written, every box the tool declares and the preset leaves out is
 * filled with the tool's default: inside list items through the core's own item filling, and at the top of each
 * tool call here.
 *
 * Where the box list comes from, cheapest first:
 *   1. the library cache, one entry per tools version and tab (0 calls)
 *   2. preset_tables.json, when it was built from that tools version (boxesToolsVersions) (0 calls)
 *   3. GET featurespecs of each tab the presets use (1 call per tab, once per tools version, then cached)
 * If the featurespecs read fails, the tables are used and nothing is cached, so the next run tries again.
 */
import { presetTables } from "./preset-core/preset_core.mjs";

const UNITS = {
  inch: ["len", 1],
  millimeter: ["len", 1 / 25.4],
  centimeter: ["len", 1 / 2.54],
  meter: ["len", 1 / 0.0254],
  foot: ["len", 12],
  yard: ["len", 36],
  degree: ["ang", 1],
  radian: ["ang", 180 / Math.PI],
};

function round9(value) {
  return Math.round(value * 1e9) / 1e9;
}

/** One featurespecs parameter -> { t, v, e } (same shape as preset_tables.json), or null when it has no usable default. */
export function specDefault(parameter) {
  const bt = String(parameter?.btType || "");
  if (bt.startsWith("BTParameterSpecQuery")) return { t: "query" };
  const dv = parameter?.defaultValue || {};
  if (!("value" in dv)) return null;
  if (bt.startsWith("BTParameterSpecQuantity")) {
    if (dv.isInteger) return { t: "int", v: dv.value };
    const unit = UNITS[dv.units || ""];
    return unit ? { t: unit[0], v: round9(dv.value * unit[1]) } : { t: "num", v: dv.value };
  }
  if (bt.startsWith("BTParameterSpecBoolean")) return { t: "bool", v: Boolean(dv.value) };
  if (bt.startsWith("BTParameterSpecString")) return { t: "str", v: String(dv.value ?? "") };
  if (bt.startsWith("BTParameterSpecEnum")) {
    const e = parameter.enumName || dv.enumName || "";
    return e ? { t: "enum", v: dv.value, e } : null;
  }
  return null;
}

/** featurespecs reply -> { tool: { top: { key: default }, items: { list: { key: default } } } } */
export function boxesFromSpecs(payload) {
  const out = {};
  for (const spec of payload?.featureSpecs || []) {
    const tool = spec?.featureType;
    if (!tool) continue;
    const entry = { top: {}, items: {} };
    for (const parameter of spec.parameters || []) {
      const id = parameter?.parameterId;
      if (!id) continue;
      if (String(parameter.btType || "").startsWith("BTParameterSpecArray")) {
        const items = {};
        for (const item of parameter.parameters || []) {
          const d = specDefault(item);
          if (d && item.parameterId) items[item.parameterId] = d;
        }
        entry.items[id] = items;
        continue;
      }
      const d = specDefault(parameter);
      if (d) entry.top[id] = d;
    }
    out[tool] = entry;
  }
  return out;
}

/** The box list as preset_tables.json has it (built offline from the Feature Studio sources). */
export function boxesFromTables(tables = presetTables) {
  const out = {};
  const tools = new Set([...Object.keys(tables.boxes || {}), ...Object.keys(tables.itemDefaults || {})]);
  for (const tool of tools) {
    out[tool] = { top: { ...(tables.boxes?.[tool] || {}) }, items: structuredClone(tables.itemDefaults?.[tool] || {}) };
  }
  return out;
}

/** b wins over a, key by key. */
export function mergeBoxes(a, b) {
  const out = structuredClone(a || {});
  for (const [tool, entry] of Object.entries(b || {})) {
    const into = out[tool] || (out[tool] = { top: {}, items: {} });
    Object.assign(into.top, entry.top || {});
    for (const [list, items] of Object.entries(entry.items || {})) into.items[list] = { ...(into.items[list] || {}), ...items };
  }
  return out;
}

function studioTabs(tools, toolNames, tables) {
  const elements = tools.elements || [];
  const tabs = new Map();
  for (const tool of toolNames) {
    const file = tables.toolStudio?.[tool];
    const id = file && tables.studios?.[file];
    if (!id) continue;
    const label = String(file).replace(/^\d+_/, "").replace(/\.fs$/, "").replace(/_/g, " ");
    const tab = elements.find((row) => row.id === id)
      || elements.find((row) => {
        const name = String(row.name || "").toLowerCase();
        return name === label || name.endsWith(label);
      });
    if (tab) tabs.set(tab.id, tab);
  }
  return [...tabs.values()];
}

/**
 * The box list for the tools the presets call, at this tools version.
 * Returns { boxes, source: "cache" | "tables" | "featurespecs" | "tables (featurespecs failed)" }.
 */
export async function toolBoxes(ctx, tools, toolNames, tables = presetTables) {
  const base = boxesFromTables(tables);
  if ((tables.boxesToolsVersions || []).includes(tools.versionId)) return { boxes: base, source: "tables" };
  let boxes = base;
  let source = "cache";
  let failed = false;
  for (const tab of studioTabs(tools, toolNames, tables)) {
    const key = "tool-boxes:" + tools.documentId + ":" + tools.versionId + ":" + tab.id;
    const saved = await ctx.db.cacheGet(key);
    if (saved?.payload?.boxes) {
      boxes = mergeBoxes(boxes, saved.payload.boxes);
      continue;
    }
    try {
      const payload = await ctx.onshapeJson("/featurestudios/d/" + tools.documentId + "/v/" + tools.versionId + "/e/" + tab.id + "/featurespecs");
      const read = boxesFromSpecs(payload);
      await ctx.db.cachePut(key, tools.versionId, { boxes: read });
      boxes = mergeBoxes(boxes, read);
      source = "featurespecs";
    } catch {
      failed = true;
    }
  }
  return { boxes, source: failed ? "tables (featurespecs failed)" : source };
}

/** preset_tables.json with the box list's list-item defaults added, for the core's own item filling. */
export function tablesWithBoxes(boxes, tables = presetTables) {
  const itemDefaults = structuredClone(tables.itemDefaults || {});
  for (const [tool, entry] of Object.entries(boxes || {})) {
    for (const [list, items] of Object.entries(entry.items || {})) {
      const into = (itemDefaults[tool] ||= {});
      // the live box list wins; keys only the tables know stay
      into[list] = { ...(into[list] || {}), ...items };
    }
  }
  return { ...tables, itemDefaults };
}

/** A default as FeatureScript text, or null when it cannot be written. */
export function defaultText(d) {
  if (!d) return null;
  if (d.t === "query") return "qNothing()";
  if (d.t === "bool") return d.v ? "true" : "false";
  if (d.t === "str") return JSON.stringify(String(d.v ?? ""));
  if (d.t === "len") return d.v + " * inch";
  if (d.t === "ang") return d.v + " * degree";
  if (d.t === "enum") return d.e && d.v ? d.e + "." + d.v : null;
  if (d.t === "int" || d.t === "num") return Number.isFinite(Number(d.v)) ? String(d.v) : null;
  return null;
}

function skipString(text, i) {
  const quote = text[i];
  let j = i + 1;
  while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
  return j;
}

/** End of the map that opens at text[open] ("{"), and its top-level keys. */
function mapExtent(text, open) {
  const keys = new Set();
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const end = skipString(text, i);
      if (depth === 1 && ch === '"' && /^\s*:(?!:)/.test(text.slice(end + 1, end + 4))) keys.add(text.slice(i + 1, end));
      i = end;
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")") {
      depth -= 1;
      if (depth === 0) return { close: i, keys };
    }
  }
  return null;
}

/**
 * Every call of a cabinet tool in the preset code (toolName(context, id + "...", { ... })) gets the boxes it leaves out,
 * at the tool's default. Returns { code, filled: ["cabinetShape.skipCleatEdges", ...] }.
 */
export function fillMissingBoxes(code, boxes) {
  const pattern = /\b(\w+)\(context, id \+ "[^"]*", \{/g;
  const edits = [];
  let match;
  while ((match = pattern.exec(code))) {
    const tool = match[1];
    const top = boxes?.[tool]?.top;
    if (!top) continue;
    const open = match.index + match[0].length - 1;
    const extent = mapExtent(code, open);
    if (!extent) continue;
    const add = [];
    for (const [key, d] of Object.entries(top)) {
      if (extent.keys.has(key)) continue;
      const text = defaultText(d);
      if (text != null) add.push([key, text]);
    }
    if (add.length) edits.push({ tool, close: extent.close, add, empty: extent.keys.size === 0 });
  }
  let out = code;
  const filled = [];
  for (const edit of edits.sort((a, b) => b.close - a.close)) {
    let at = edit.close;
    while (at > 0 && /\s/.test(out[at - 1])) at -= 1;
    const body = edit.add.map(([key, text]) => '"' + key + '" : ' + text).join(", ");
    out = out.slice(0, at) + (edit.empty ? " " : ", ") + body + out.slice(at);
    for (const [key] of edit.add) filled.push(edit.tool + "." + key);
  }
  return { code: out, filled };
}
