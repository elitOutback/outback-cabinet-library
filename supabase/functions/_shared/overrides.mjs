/**
 * "Styles and types to keep" on Save: only the choices Eli changed from the tool's default.
 *
 * Defaults, labels and show/hide rules come from the Feature Studio's feature specs
 * (GET /featurestudios/.../featurespecs). A choice that is hidden in the dialog (its show rule is
 * off) is not offered. Like choices are grouped: "Door / Drawer: Door style = Slab (2 of 5)".
 * Unchecking a group puts those choices back to the tool default in the saved copy.
 */

const CHOICE_TYPES = /BTMParameter(Enum|Boolean)/;
/** Choices that are part of what the cabinet is, not a style; never offered and never reset. */
const NOT_A_STYLE = new Set(["cabinetType", "overrideNumber", "useJobSize", "overrideScribes", "changeHeights", "extraScribe"]);

export function specIndex(specsPayloads) {
  const byType = new Map();
  for (const payload of specsPayloads || []) {
    for (const spec of payload?.featureSpecs || []) {
      if (spec?.featureType) byType.set(spec.featureType, spec);
    }
  }
  return byType;
}

function paramMap(feature) {
  const out = new Map();
  for (const param of feature?.parameters || []) if (param?.parameterId) out.set(param.parameterId, param);
  return out;
}

function currentValue(param) {
  if (!param) return undefined;
  if ("value" in param) return param.value;
  return param.expression;
}

function defaultValue(spec) {
  const value = spec?.defaultValue;
  if (!value) return undefined;
  if ("value" in value) return value.value;
  return value.expression;
}

/** Evaluate a BTParameterVisibility* rule against the feature's current values. */
export function isVisible(condition, values) {
  if (!condition) return true;
  const bt = String(condition.btType || "");
  if (/OnEqual/.test(bt)) {
    const current = values.get(condition.parameterId);
    return String(current) === String(condition.value);
  }
  if (/Logical/.test(bt)) {
    const children = condition.children || [];
    const op = String(condition.operation || "AND").toUpperCase();
    if (op === "NOT") return !isVisible(children[0], values);
    if (op === "OR") return children.some((child) => isVisible(child, values));
    return children.every((child) => isVisible(child, values));
  }
  return true;
}

function optionLabel(spec, value) {
  if (typeof value === "boolean") return value ? "On" : "Off";
  const index = (spec?.options || []).indexOf(value);
  if (index >= 0 && spec.optionNames?.[index]) return spec.optionNames[index];
  return String(value);
}

function shortTypeName(spec, feature) {
  const name = String(spec?.featureTypeName || feature?.featureType || "Feature");
  return name.replace(/^\d+\s+/, "");
}

/**
 * Overrides on a cabinet's features.
 * Returns { groups: [{ key, label, keys: [featureId:parameterId], count, of }], specsFound }.
 */
export function listOverrides(features, specsByType) {
  const rows = [];
  const countsByType = new Map();
  let specsFound = false;
  for (const feature of features || []) {
    const spec = specsByType.get(feature?.featureType);
    if (!spec) continue;
    specsFound = true;
    countsByType.set(feature.featureType, (countsByType.get(feature.featureType) || 0) + 1);
    const params = paramMap(feature);
    const values = new Map([...params].map(([id, param]) => [id, currentValue(param)]));
    for (const paramSpec of spec.parameters || []) {
      const id = paramSpec.parameterId;
      if (!id || NOT_A_STYLE.has(id)) continue;
      const param = params.get(id);
      if (!param || !CHOICE_TYPES.test(String(param.btType || ""))) continue;
      if (!isVisible(paramSpec.visibilityCondition, values)) continue;
      const value = currentValue(param);
      const fallback = defaultValue(paramSpec);
      if (fallback === undefined || String(value) === String(fallback)) continue;
      rows.push({
        featureId: feature.featureId,
        featureType: feature.featureType,
        typeName: shortTypeName(spec, feature),
        parameterId: id,
        label: String(paramSpec.parameterName || id),
        value,
        valueLabel: optionLabel(paramSpec, value),
        defaultLabel: optionLabel(paramSpec, fallback),
      });
    }
  }
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.featureType}|${row.parameterId}|${String(row.value)}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        featureType: row.featureType,
        typeName: row.typeName,
        label: `${row.label}: ${row.valueLabel}`,
        defaultLabel: row.defaultLabel,
        keys: [],
      });
    }
    groups.get(key).keys.push(`${row.featureId}:${row.parameterId}`);
  }
  const out = [...groups.values()].map((group) => ({
    ...group,
    count: group.keys.length,
    of: countsByType.get(group.featureType) || group.keys.length,
  }));
  return { groups: out, specsFound };
}

/** Put every override that is not in keepKeys back to its default. Mutates features. */
export function resetOverrides(features, specsByType, keepKeys) {
  const keep = new Set(keepKeys || []);
  const { groups } = listOverrides(features, specsByType);
  const reset = [];
  for (const group of groups) {
    for (const key of group.keys) {
      if (keep.has(key)) continue;
      const [featureId, parameterId] = key.split(":");
      const feature = features.find((item) => item.featureId === featureId);
      const spec = specsByType.get(feature?.featureType);
      const paramSpec = spec?.parameters?.find((item) => item.parameterId === parameterId);
      const param = feature?.parameters?.find((item) => item.parameterId === parameterId);
      if (!param || !paramSpec) continue;
      param.value = defaultValue(paramSpec);
      reset.push(key);
    }
  }
  return reset;
}

/** Keep only what the panel needs from a featurespecs payload (they are ~0.5 MB each). */
export function trimSpecs(payload) {
  return {
    featureSpecs: (payload?.featureSpecs || []).map((spec) => ({
      featureType: spec.featureType,
      featureTypeName: spec.featureTypeName,
      parameters: (spec.parameters || []).map((item) => ({
        parameterId: item.parameterId,
        parameterName: item.parameterName,
        btType: item.btType,
        defaultValue: item.defaultValue
          ? { value: item.defaultValue.value, expression: item.defaultValue.expression }
          : null,
        visibilityCondition: item.visibilityCondition || null,
        options: item.options || undefined,
        optionNames: item.optionNames || undefined,
      })),
    })),
  };
}
