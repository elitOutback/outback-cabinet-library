// round 55fix: offline check for generated FeatureScript. Round 55vars went red in Onshape because the preset called lowerCase(), which is not in the
// FeatureScript standard library, and used a lambda in a map literal and a call through a map element. Nothing offline caught it. This check fails on
//   - a call to a name that is not (a) defined in the generated file, (b) exported by onshape/std/common.fs (data/fs_std_names.json, built from the
//     std library mirror) or (c) one of the cabinet tools the preset imports (extra names),
//   - an anonymous function (lambda) anywhere, and
//   - a call through a map element or a variable (x.y(...), x[i](...), f(...)(...), or calling a local variable).
// It reads text only: 0 Onshape calls.
import { readFileSync } from 'node:fs';
const STD = new Set(JSON.parse(readFileSync(new URL('../fixtures/fs_std_names.json', import.meta.url), 'utf8')));
// language words that may be followed by "(" and are not calls
const WORDS = new Set(['if', 'for', 'while', 'switch', 'return', 'throw', 'catch', 'try', 'silent', 'else', 'function', 'predicate', 'const', 'var', 'in', 'is', 'as', 'returns', 'case', 'new', 'defineFeature', 'precondition', 'definition', 'annotation', 'export', 'import', 'type', 'enum', 'typeof']);
// FeatureScript built-in names (not in a module): the std library wraps these with @, so none are called directly except the language words above.

function strip(src) {
  let out = '', i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '"' || c === "'") { const q = c; out += q; i++; while (i < n && src[i] !== q) { if (src[i] === '\\') i++; if (src[i] === '\n') out += '\n'; i++; } out += q; i++; continue; }
    out += c; i++;
  }
  return out;
}

function check(code, opts) {
  opts = opts || {};
  const extra = new Set(opts.extraNames || []);
  const src = strip(code);
  const problems = [];
  const lineOf = (idx) => src.slice(0, idx).split('\n').length;
  const defined = new Set();
  let m;
  const defRe = /\b(?:function|predicate)\s+([A-Za-z_]\w*)\s*\(/g;
  while ((m = defRe.exec(src)) !== null) defined.add(m[1]);
  // lambdas: function(  with no name. Allowed only as an argument of defineFeature or of a std function that takes a function (sort, mapArray ...),
  // never inside a map literal { ... } or stored in a variable.
  const LAMBDA_OK = new Set(['defineFeature', 'sort', 'mapArray', 'filter', 'reduce', 'foldArray']);
  const lamRe = /\bfunction\s*\(/g;
  while ((m = lamRe.exec(src)) !== null) {
    let d = 0, k = m.index - 1, open = -1;
    for (; k >= 0; k--) { const ch = src[k]; if (ch === ')' || ch === ']' || ch === '}') d++; else if (ch === '(' || ch === '[' || ch === '{') { if (d === 0) { open = k; break; } d--; } }
    const w = open >= 0 && src[open] === '(' ? /([A-Za-z_]\w*)\s*$/.exec(src.slice(0, open)) : null;
    if (w && LAMBDA_OK.has(w[1])) continue;
    problems.push({ line: lineOf(m.index), kind: 'lambda', text: 'anonymous function (lambda) ' + (open >= 0 && src[open] === '{' ? 'inside a map literal' : 'outside defineFeature / sort') + ' - not allowed in generated code' });
  }
  // calls
  const callRe = /(^|[^\w@])((?:[A-Za-z_]\w*::)*)([A-Za-z_]\w*)\s*\(/g;
  while ((m = callRe.exec(src)) !== null) {
    const name = m[3], at = m.index + m[1].length;
    if (m[2]) continue; // ns::name tool call (namespaced import)
    if (WORDS.has(name)) continue;
    const before = src.slice(Math.max(0, at - 2), at).replace(/\s+$/, '');
    // x.y( : a call through a map element
    if (/\.\s*$/.test(src.slice(0, at))) { problems.push({ line: lineOf(at), kind: 'map-element-call', text: 'call through a map element: .' + name + '(' }); continue; }
    // declaration of a function name (function NAME( ) is not a call
    if (/\b(?:function|predicate)\s+$/.test(src.slice(Math.max(0, at - 14), at))) continue;
    if (defined.has(name) || STD.has(name) || extra.has(name)) continue;
    // a type name used as a type check/cast is part of std too; anything else is unknown
    problems.push({ line: lineOf(at), kind: 'unknown-function', text: name + '( is not defined in the generated file or in the FeatureScript standard library' });
  }
  // x[i](...) or f(...)(...)
  const chainRe = /[\]\)]\s*\(/g;
  while ((m = chainRe.exec(src)) !== null) {
    // exclude if(...) (...)? never written that way; exclude "(a)(b)" only when preceded by a word like "if"/"while"
    const pre = src.slice(Math.max(0, m.index - 40), m.index + 1);
    const open = (() => { let d = 0; for (let k = m.index; k >= 0; k--) { const ch = src[k]; if (ch === ')' || ch === ']') d++; else if (ch === '(' || ch === '[') { d--; if (d === 0) return k; } } return -1; })();
    if (open > 0 && src[m.index] === ')') { const w = /([A-Za-z_]\w*)\s*$/.exec(src.slice(0, open)); if (w && WORDS.has(w[1])) continue; }
    problems.push({ line: lineOf(m.index), kind: 'indirect-call', text: 'call through an element or a result: ' + pre.replace(/\s+/g, ' ').slice(-30) });
  }
  return problems;
}

function toolNames(tables) { return Object.keys((tables && tables.toolStudio) || {}); }
export { check, strip, toolNames, STD };
