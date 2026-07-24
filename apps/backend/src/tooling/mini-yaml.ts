/**
 * A tiny, dependency-free YAML subset parser for validating our OWN GitHub
 * Actions workflow files in tests. It is NOT a general YAML implementation — it
 * supports exactly the constructs we author: nested block mappings, block
 * sequences, plain/quoted scalars, inline flow sequences (`[a, b]`) and block
 * scalars (`|`, `>` and their chomping variants). Keys are kept verbatim (so
 * the `on:` key is never coerced to the boolean `true`, unlike YAML 1.1).
 *
 * Using a structural parser — rather than raw regex over the file text — lets
 * the workflow security tests assert on the parsed shape (permissions, job
 * timeouts, step `run` bodies) instead of brittle string matching.
 */

export type YamlValue =
  string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue };

interface Line {
  indent: number;
  content: string;
  lineNo: number;
}

function stripComment(s: string): string {
  // Remove a trailing `#` comment that is not inside quotes.
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (
      c === '#' &&
      !inSingle &&
      !inDouble &&
      (i === 0 || s[i - 1] === ' ')
    ) {
      return s.slice(0, i);
    }
  }
  return s;
}

function scalar(raw: string): YamlValue {
  const t = raw.trim();
  if (t === '') return '';
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1);
  }
  if (t.startsWith('[') && t.endsWith(']')) {
    const inner = t.slice(1, -1).trim();
    if (inner === '') return [];
    return inner.split(',').map((x) => scalar(x.trim()));
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null' || t === '~') return null;
  if (/^-?\d+$/.test(t)) return Number(t);
  return t;
}

/** Prepare content lines, preserving raw text for block-scalar capture. */
function toLines(text: string): { rawLines: string[] } {
  return { rawLines: text.split(/\r?\n/) };
}

function indentOf(s: string): number {
  return s.length - s.trimStart().length;
}

function parseBlockScalar(
  rawLines: string[],
  start: number,
  parentIndent: number,
): { value: string; next: number } {
  const collected: string[] = [];
  let i = start;
  let baseIndent = -1;
  for (; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    if (raw.trim() === '') {
      collected.push('');
      continue;
    }
    const ind = indentOf(raw);
    if (ind <= parentIndent) break;
    if (baseIndent === -1) baseIndent = ind;
    collected.push(raw.slice(baseIndent));
  }
  // Drop trailing blank lines captured past the block.
  while (collected.length && collected[collected.length - 1] === '')
    collected.pop();
  return { value: collected.join('\n'), next: i };
}

interface Cursor {
  rawLines: string[];
  i: number;
}

function nextMeaningful(cursor: Cursor): Line | null {
  while (cursor.i < cursor.rawLines.length) {
    const raw = cursor.rawLines[cursor.i];
    const withoutComment = stripComment(raw);
    if (withoutComment.trim() === '') {
      cursor.i += 1;
      continue;
    }
    return {
      indent: indentOf(withoutComment),
      content: withoutComment.trimEnd(),
      lineNo: cursor.i + 1,
    };
  }
  return null;
}

function parseNode(cursor: Cursor, minIndent: number): YamlValue {
  const first = nextMeaningful(cursor);
  if (!first || first.indent < minIndent) return null;
  const indent = first.indent;
  const trimmed = first.content.trim();

  // Sequence?
  if (trimmed.startsWith('- ') || trimmed === '-') {
    const arr: YamlValue[] = [];
    for (;;) {
      const line = nextMeaningful(cursor);
      if (!line || line.indent !== indent) break;
      const t = line.content.trim();
      if (!(t.startsWith('- ') || t === '-')) break;
      cursor.i += 1;
      const rest = t === '-' ? '' : t.slice(2);
      if (rest === '') {
        arr.push(parseNode(cursor, indent + 1));
      } else if (/^[^\s:]+:(\s|$)/.test(rest) || rest.includes(': ')) {
        // Inline map entry starting on the `-` line: reconstruct as a map by
        // treating the `- ` prefix width as extra indentation.
        const mapIndent = indent + 2;
        const synthetic: Cursor = { rawLines: [], i: 0 };
        synthetic.rawLines.push(' '.repeat(mapIndent) + rest);
        // Pull in following deeper lines that belong to this list item.
        while (cursor.i < cursor.rawLines.length) {
          const raw = cursor.rawLines[cursor.i];
          if (stripComment(raw).trim() === '') {
            synthetic.rawLines.push(raw);
            cursor.i += 1;
            continue;
          }
          if (indentOf(stripComment(raw)) >= mapIndent) {
            synthetic.rawLines.push(raw);
            cursor.i += 1;
          } else break;
        }
        arr.push(parseNode(synthetic, mapIndent));
      } else {
        arr.push(scalar(rest));
      }
    }
    return arr;
  }

  // Mapping.
  const map: { [k: string]: YamlValue } = {};
  for (;;) {
    const line = nextMeaningful(cursor);
    if (!line || line.indent !== indent) break;
    const t = line.content.trim();
    const colon = findKeyColon(t);
    if (colon === -1) break;
    const key = t
      .slice(0, colon)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    const valuePart = t.slice(colon + 1).trim();
    cursor.i += 1;
    if (
      valuePart === '|' ||
      valuePart === '>' ||
      /^[|>][+-]?$/.test(valuePart)
    ) {
      const { value, next } = parseBlockScalar(
        cursor.rawLines,
        cursor.i,
        indent,
      );
      cursor.i = next;
      map[key] = value;
    } else if (valuePart === '') {
      const child = parseNode(cursor, indent + 1);
      map[key] = child;
    } else {
      map[key] = scalar(valuePart);
    }
  }
  return map;
}

/** True `:` that separates a key from its value (not inside quotes/flow). */
function findKeyColon(s: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (c === '[' || c === '{') depth += 1;
      else if (c === ']' || c === '}') depth -= 1;
      else if (
        c === ':' &&
        depth === 0 &&
        (i + 1 === s.length || s[i + 1] === ' ')
      ) {
        return i;
      }
    }
  }
  return -1;
}

/** Parse a YAML-subset document into a JS value. */
export function parseYaml(text: string): YamlValue {
  const { rawLines } = toLines(text);
  const cursor: Cursor = { rawLines, i: 0 };
  const result = parseNode(cursor, 0);
  return result ?? {};
}

/** Collect every `run:` block scalar string across all jobs/steps. */
export function collectRunScripts(workflow: YamlValue): string[] {
  const scripts: string[] = [];
  const walk = (node: YamlValue): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node !== null && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (k === 'run' && typeof v === 'string') scripts.push(v);
        else walk(v);
      }
    }
  };
  walk(workflow);
  return scripts;
}
