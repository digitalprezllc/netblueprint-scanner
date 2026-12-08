// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// A small JSON Schema checker for the tests, covering the keywords the scan file's schema uses
// (type, const, enum, required, properties, additionalProperties, unevaluatedProperties with
// allOf, items, maxItems, minLength, maxLength, pattern, minimum, maximum, oneOf, $ref within the
// document). The scanner itself has no dependency, so neither do its tests.

const typeOk = (type, value) =>
  type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
  : type === 'array' ? Array.isArray(value)
  : type === 'integer' ? Number.isInteger(value)
  : type === 'number' ? typeof value === 'number'
  : typeof value === type;

/** @returns {string[]} the problems found, empty when the value is valid */
export function check(schema, value) {
  const root = schema;
  const problems = [];
  const resolve = (s) => (s.$ref ? s.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], root) : s);

  /** @returns {Set<string>} the property names this schema evaluated */
  function walk(s0, v, where, report = problems) {
    const s = resolve(s0);
    const seen = new Set();
    if (s.$ref) for (const k of walk(s, v, where, report)) seen.add(k);
    if (s.type && !typeOk(s.type, v)) {
      report.push(`${where}: not ${s.type}`);
      return seen;
    }
    if ('const' in s && v !== s.const) report.push(`${where}: not ${JSON.stringify(s.const)}`);
    if (s.enum && !s.enum.includes(v)) report.push(`${where}: ${JSON.stringify(v)} not in enum`);
    if (typeof v === 'string') {
      if (s.maxLength !== undefined && v.length > s.maxLength) report.push(`${where}: longer than ${s.maxLength}`);
      if (s.minLength !== undefined && v.length < s.minLength) report.push(`${where}: shorter than ${s.minLength}`);
      if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) report.push(`${where}: does not match ${s.pattern}`);
    }
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) report.push(`${where}: below ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) report.push(`${where}: above ${s.maximum}`);
    }
    if (Array.isArray(v)) {
      if (s.maxItems !== undefined && v.length > s.maxItems) report.push(`${where}: more than ${s.maxItems} items`);
      if (s.items) v.forEach((item, i) => walk(s.items, item, `${where}[${i}]`, report));
    }
    for (const sub of s.allOf ?? []) for (const k of walk(sub, v, where, report)) seen.add(k);
    if (s.oneOf) {
      const passing = s.oneOf.filter((sub) => {
        const own = [];
        walk(sub, v, where, own);
        return own.length === 0;
      });
      if (passing.length !== 1) report.push(`${where}: matches ${passing.length} of oneOf`);
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of s.required ?? []) if (!(k in v)) report.push(`${where}: missing ${k}`);
      for (const [k, sub] of Object.entries(s.properties ?? {})) {
        seen.add(k);
        if (k in v) walk(sub, v[k], `${where}.${k}`, report);
      }
      if (s.additionalProperties === false) for (const k of Object.keys(v)) if (!(k in (s.properties ?? {}))) report.push(`${where}: unexpected ${k}`);
      if (s.unevaluatedProperties === false) for (const k of Object.keys(v)) if (!seen.has(k)) report.push(`${where}: unexpected ${k}`);
    }
    return seen;
  }
  walk(schema, value, '$');
  return problems;
}
