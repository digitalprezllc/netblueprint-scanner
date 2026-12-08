// Copyright (c) 1998-2026 DigitalPrez, LLC. All rights reserved.
// Reads the part of YAML that Kubernetes manifests and CloudFormation templates are written in:
// block mappings and sequences, flow collections, plain and quoted scalars, literal and folded
// blocks, comments, several documents in one file, and CloudFormation's short tags (!Ref, !Sub,
// !GetAtt and the rest, read as the long form). It does not follow aliases: an alias is how a
// small file becomes a very large value, so a file that uses one is refused with a sentence that
// says so. Anything else it cannot follow is refused too, never guessed.

import { ScanProblem as ImportProblem, LIMITS } from './problem.mjs';

const refuse = (line, why) => new ImportProblem('bad_yaml', `The file is not YAML this import reads (line ${line + 1}): ${why}.`);

/** `!Ref x` is `{ Ref: x }`; every other short tag is `{ "Fn::Name": value }`. Standard tags (`!!str`) change nothing. */
function tagged(tag, value) {
  if (!tag || tag.startsWith('!!')) return value;
  const name = tag.slice(1);
  if (!name) return value;
  if (name === 'Ref' || name === 'Condition') return { [name]: value };
  if (name === 'GetAtt' && typeof value === 'string') return { 'Fn::GetAtt': value.split('.') };
  return { [`Fn::${name}`]: value };
}

function plain(text) {
  if (text === '' || text === '~' || /^(null|Null|NULL)$/.test(text)) return null;
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  if (/^[-+]?(0|[1-9][0-9]*)$/.test(text)) {
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : text;
  }
  if (/^[-+]?([0-9]+\.[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?$/.test(text)) return Number(text);
  return text;
}

const ESCAPES = { 0: '\0', a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: String.fromCharCode(0x85), _: String.fromCharCode(0xa0) };

/** Where a comment starts in a line that is not inside a quoted scalar: at ` #`, or at the start. */
function stripComment(text) {
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === '\\' && quote === '"') i += 1;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      // A quote only opens a scalar at the start of a value.
      if (i === 0 || /[\s[{,:]/.test(text[i - 1])) quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

/**
 * @param {string} source
 * @returns {unknown[]} one value per document; an empty document is left out
 */
export function parseYaml(source) {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const raw = text.split(/\r\n|\n|\r/);
  let values = 0;
  const count = (line) => {
    values += 1;
    if (values > LIMITS.yamlValues) throw new ImportProblem('too_large', `The file holds more values than this import reads (line ${line + 1}).`);
  };

  /** Lines that carry content: their indent, their text without a comment, and their number. */
  const lines = [];
  for (let n = 0; n < raw.length; n += 1) {
    const whole = raw[n];
    const indent = whole.length - whole.trimStart().length;
    if (/\t/.test(whole.slice(0, indent))) throw refuse(n, 'it is indented with a tab');
    lines.push({ n, indent, whole });
  }

  let at = 0; // index into lines
  const content = (line) => stripComment(line.whole.slice(line.indent)).trimEnd();
  const blank = (line) => content(line) === '';
  const skipBlank = () => {
    while (at < lines.length && blank(lines[at])) at += 1;
  };
  const isDocumentMark = (line) => line.indent === 0 && /^(---|\.\.\.)(\s|$)/.test(line.whole);

  // ---- scalars ------------------------------------------------------------------------------
  function quoted(textIn, start, lineNumber) {
    const q = textIn[start];
    let out = '';
    let i = start + 1;
    for (; i < textIn.length; i += 1) {
      const c = textIn[i];
      if (q === "'") {
        if (c === "'") {
          if (textIn[i + 1] === "'") {
            out += "'";
            i += 1;
          } else break;
        } else out += c;
      } else if (c === '\\') {
        const e = textIn[i + 1];
        if (e === 'x' || e === 'u' || e === 'U') {
          const size = e === 'x' ? 2 : e === 'u' ? 4 : 8;
          const hex = textIn.slice(i + 2, i + 2 + size);
          if (!new RegExp(`^[0-9a-fA-F]{${size}}$`).test(hex)) throw refuse(lineNumber, 'a quoted value has an escape it cannot read');
          const code = parseInt(hex, 16);
          out += code <= 0x10ffff ? String.fromCodePoint(code) : '';
          i += 1 + size;
        } else if (e !== undefined && Object.hasOwn(ESCAPES, e)) {
          out += ESCAPES[e];
          i += 1;
        } else throw refuse(lineNumber, 'a quoted value has an escape it cannot read');
      } else if (c === '"') break;
      else out += c;
    }
    if (i >= textIn.length) return null; // not closed on this line
    return { value: out, end: i + 1 };
  }

  /** A flow collection or scalar starting at `i` of `s`; may read further lines when a bracket is still open. */
  function flow(state, depth) {
    if (depth > LIMITS.depth) throw new ImportProblem('too_large', 'The file is nested more deeply than this import reads.');
    const more = () => {
      // The collection continues on the next line.
      at += 1;
      skipBlank();
      if (at >= lines.length || isDocumentMark(lines[at])) throw refuse(state.n, 'a bracket is not closed');
      state.s = content(lines[at]);
      state.i = 0;
      state.n = lines[at].n;
    };
    const space = () => {
      for (;;) {
        while (state.i < state.s.length && /\s/.test(state.s[state.i])) state.i += 1;
        if (state.i < state.s.length) return;
        more();
      }
    };
    space();
    let tag = '';
    if (state.s[state.i] === '!') {
      const m = /^![^\s,\]}[{]*/.exec(state.s.slice(state.i));
      tag = m[0];
      state.i += tag.length;
      space();
    }
    const c = state.s[state.i];
    count(state.n);
    if (c === '*') throw new ImportProblem('yaml_alias', `The file uses a YAML alias (line ${state.n + 1}), which this import does not follow. Write the value out where the alias is used and choose the file again.`);
    if (c === '[') {
      state.i += 1;
      const out = [];
      for (;;) {
        space();
        if (state.s[state.i] === ']') {
          state.i += 1;
          return tagged(tag, out);
        }
        out.push(flow(state, depth + 1));
        space();
        if (state.s[state.i] === ',') state.i += 1;
        else if (state.s[state.i] !== ']') throw refuse(state.n, 'a list in brackets is not separated by commas');
      }
    }
    if (c === '{') {
      state.i += 1;
      const out = {};
      for (;;) {
        space();
        if (state.s[state.i] === '}') {
          state.i += 1;
          return tagged(tag, out);
        }
        const key = flow(state, depth + 1);
        space();
        let value = null;
        if (state.s[state.i] === ':') {
          state.i += 1;
          space();
          if (state.s[state.i] !== ',' && state.s[state.i] !== '}') value = flow(state, depth + 1);
        }
        setKey(out, key, value, state.n);
        space();
        if (state.s[state.i] === ',') state.i += 1;
        else if (state.s[state.i] !== '}') throw refuse(state.n, 'a mapping in braces is not separated by commas');
      }
    }
    if (c === '"' || c === "'") {
      const q = quoted(state.s, state.i, state.n);
      if (!q) throw refuse(state.n, 'a quoted value inside brackets runs over the end of its line');
      state.i = q.end;
      return tagged(tag, q.value);
    }
    // A plain scalar inside a flow collection ends at a comma, a closing bracket, or ": ".
    let end = state.i;
    while (end < state.s.length) {
      const ch = state.s[end];
      if (ch === ',' || ch === ']' || ch === '}') break;
      if (ch === ':' && (end + 1 >= state.s.length || /[\s,\]}]/.test(state.s[end + 1]))) break;
      end += 1;
    }
    const word = state.s.slice(state.i, end).trim();
    state.i = end;
    return tagged(tag, plain(word));
  }

  function setKey(map, key, value, lineNumber) {
    const name = key === null ? 'null' : typeof key === 'object' ? JSON.stringify(key) : String(key);
    if (name === '<<') throw new ImportProblem('yaml_alias', `The file uses a YAML merge key (line ${lineNumber + 1}), which this import does not follow. Write the values out and choose the file again.`);
    if (name === '__proto__') return;
    if (!Object.hasOwn(map, name)) map[name] = value; // the first statement of a key stands
  }

  /** A literal (|) or folded (>) block scalar whose header is on the current line. */
  function blockScalar(header, parentIndent, lineNumber) {
    const m = /^([|>])([-+]?)([1-9]?)([-+]?)\s*$/.exec(header);
    if (!m) throw refuse(lineNumber, 'a block value has a header it cannot read');
    const folded = m[1] === '>';
    const chomp = m[2] || m[4];
    let indent = m[3] ? parentIndent + Number(m[3]) : -1;
    const kept = [];
    at += 1;
    for (; at < lines.length; at += 1) {
      const line = lines[at];
      const empty = line.whole.trim() === '';
      if (indent < 0 && !empty) {
        if (line.indent <= parentIndent) break;
        indent = line.indent;
      }
      if (!empty && line.indent < indent) break;
      if (!empty && isDocumentMark(line)) break;
      kept.push(empty ? '' : line.whole.slice(indent));
    }
    while (kept.length && kept[kept.length - 1] === '') kept.pop();
    let body;
    if (folded) {
      body = '';
      for (let i = 0; i < kept.length; i += 1) {
        const line = kept[i];
        if (i === 0) body = line;
        else if (line === '' || kept[i - 1] === '') body += line === '' ? '\n' : line;
        else if (/^\s/.test(line) || /^\s/.test(kept[i - 1])) body += `\n${line}`;
        else body += ` ${line}`;
      }
    } else {
      body = kept.join('\n');
    }
    count(lineNumber);
    return chomp === '-' ? body : `${body}\n`;
  }

  /** The value that starts with `text` on the current line (already positioned past any key). */
  function inline(textIn, parentIndent, depth) {
    const line = lines[at];
    let s = textIn.trim();
    let tag = '';
    let anchor = false;
    for (;;) {
      if (s.startsWith('&')) {
        s = s.replace(/^&\S+\s*/, '');
        anchor = true;
      } else if (/^![^\s]*/.test(s) && !s.startsWith('!=')) {
        tag = /^![^\s]*/.exec(s)[0];
        s = s.slice(tag.length).trim();
      } else break;
    }
    void anchor;
    if (s === '') {
      // The value is the block that follows, or nothing.
      at += 1;
      skipBlank();
      if (at < lines.length && !isDocumentMark(lines[at])) {
        const next = lines[at];
        if (next.indent > parentIndent) return tagged(tag, block(next.indent, depth + 1));
        // A sequence may sit at the same indent as the key that owns it.
        if (next.indent === parentIndent && /^-(\s|$)/.test(content(next))) return tagged(tag, sequence(next.indent, depth + 1));
      }
      count(line.n);
      return tagged(tag, null);
    }
    if (s.startsWith('*')) throw new ImportProblem('yaml_alias', `The file uses a YAML alias (line ${line.n + 1}), which this import does not follow. Write the value out where the alias is used and choose the file again.`);
    if (s[0] === '|' || s[0] === '>') return tagged(tag, blockScalar(s, parentIndent, line.n));
    if (s[0] === '[' || s[0] === '{') {
      const state = { s, i: 0, n: line.n };
      const value = flow(state, depth + 1);
      if (state.s.slice(state.i).trim() !== '') throw refuse(state.n, 'there is text after a closing bracket');
      at += 1;
      return tagged(tag, value);
    }
    if (s[0] === '"' || s[0] === "'") {
      const q = quoted(s, 0, line.n);
      if (!q) throw refuse(line.n, 'a quoted value runs over the end of its line');
      if (s.slice(q.end).trim() !== '') throw refuse(line.n, 'there is text after a closing quote');
      at += 1;
      count(line.n);
      return tagged(tag, q.value);
    }
    // A plain scalar, which may continue on more-indented lines.
    let word = s;
    at += 1;
    while (at < lines.length) {
      const next = lines[at];
      if (blank(next)) {
        // Look past the whole run of blank lines once, not once for each of them (security audit 2026-12-07).
        let past = at + 1;
        while (past < lines.length && blank(lines[past])) past += 1;
        const after = lines[past];
        if (!after || after.indent <= parentIndent || isDocumentMark(after)) break;
        at = past;
        continue;
      }
      if (next.indent <= parentIndent || isDocumentMark(next)) break;
      const c = content(next);
      if (/^-(\s|$)/.test(c) || keyOf(c)) throw refuse(next.n, 'a value is followed by a more-indented line that is not part of it');
      word += ` ${c.trim()}`;
      at += 1;
    }
    count(line.n);
    return tagged(tag, tag && !tag.startsWith('!!') ? word : plain(word));
  }

  /** Splits `key: rest` at the first ": " (or a trailing ":") outside quotes; null when the text is not a mapping entry. */
  function keyOf(c) {
    if (c[0] === '"' || c[0] === "'") {
      const q = quoted(c, 0, 0);
      if (!q) return null;
      const rest = c.slice(q.end);
      const m = /^\s*:(\s|$)/.exec(rest);
      return m ? { key: q.value, rest: rest.slice(m[0].length) } : null;
    }
    if (c[0] === '[' || c[0] === '{' || c[0] === '|' || c[0] === '>' || c[0] === '!' || c[0] === '&' || c[0] === '*') return null;
    if (c.startsWith('? ')) return null;
    for (let i = 0; i < c.length; i += 1) {
      if (c[i] === ':' && (i + 1 === c.length || /\s/.test(c[i + 1]))) return { key: plain(c.slice(0, i).trim()), rest: c.slice(i + 1) };
    }
    return null;
  }

  function sequence(indent, depth) {
    if (depth > LIMITS.depth) throw new ImportProblem('too_large', 'The file is nested more deeply than this import reads.');
    const out = [];
    for (;;) {
      skipBlank();
      if (at >= lines.length) break;
      const line = lines[at];
      if (line.indent !== indent || isDocumentMark(line)) break;
      const c = content(line);
      if (!/^-(\s|$)/.test(c)) break;
      count(line.n);
      const rest = c.slice(1);
      const inner = rest.length - rest.trimStart().length + 1; // where the item's own content starts
      const body = rest.trim();
      if (body === '') {
        at += 1;
        skipBlank();
        if (at < lines.length && lines[at].indent > indent && !isDocumentMark(lines[at])) out.push(block(lines[at].indent, depth + 1));
        else out.push(null);
        continue;
      }
      const entry = keyOf(body);
      if (entry || /^-(\s|$)/.test(body)) {
        // "- key: value" or "- - x": the item is a block that starts in the middle of this line.
        // Read it as if the dash were spaces.
        const column = indent + inner;
        lines[at] = { n: line.n, indent: column, whole: `${' '.repeat(column)}${line.whole.slice(line.indent + inner)}` };
        out.push(block(column, depth + 1));
      } else {
        out.push(inline(body, indent, depth));
      }
    }
    return out;
  }

  function mapping(indent, depth) {
    if (depth > LIMITS.depth) throw new ImportProblem('too_large', 'The file is nested more deeply than this import reads.');
    const out = {};
    for (;;) {
      skipBlank();
      if (at >= lines.length) break;
      const line = lines[at];
      if (line.indent < indent || isDocumentMark(line)) break;
      if (line.indent > indent) throw refuse(line.n, 'a line is indented more than the lines around it');
      const c = content(line);
      if (c.startsWith('? ')) throw refuse(line.n, 'it uses a complex key');
      const entry = keyOf(c);
      if (!entry) {
        if (/^-(\s|$)/.test(c)) break;
        throw refuse(line.n, 'a line is neither "key: value" nor a list item');
      }
      count(line.n);
      setKey(out, entry.key, inline(entry.rest, indent, depth), line.n);
    }
    return out;
  }

  function block(indent, depth) {
    const c = content(lines[at]);
    if (/^-(\s|$)/.test(c)) return sequence(indent, depth);
    if (keyOf(c)) return mapping(indent, depth);
    return inline(c, indent - 1, depth);
  }

  // ---- documents ----------------------------------------------------------------------------
  const documents = [];
  while (at < lines.length) {
    skipBlank();
    if (at >= lines.length) break;
    const line = lines[at];
    if (/^%/.test(line.whole)) {
      at += 1;
      continue;
    }
    if (isDocumentMark(line)) {
      const rest = stripComment(line.whole.slice(3)).trim();
      if (line.whole.startsWith('---') && rest !== '') {
        // "--- value" on one line.
        lines[at] = { n: line.n, indent: 4, whole: `    ${rest}` };
        documents.push(block(4, 0));
      } else {
        at += 1;
      }
      continue;
    }
    documents.push(block(line.indent, 0));
    skipBlank();
    if (at < lines.length && !isDocumentMark(lines[at])) throw refuse(lines[at].n, 'a line does not belong to the value before it');
  }
  return documents.filter((d) => d !== null && d !== undefined);
}
