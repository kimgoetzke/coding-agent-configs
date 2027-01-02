// Modified for this fork: use Prism for supported file types and keep the
// original line-based highlighter as a fallback for other languages.
import Prism from "./prism.js";
import { alignStyleCuts } from "./wrap.js";

const SLASH = String.raw`\/\/.*|\/\*.*?(?:\*\/|$)`;
const HASH = "#.*";
const STRING = String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'` + '|`(?:\\\\.|[^`\\\\])*`';
const NUMBER = String.raw`\b(?:0[xob][0-9a-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d[\d_]*)?)\b`;
const IDENTIFIER = "[a-z_][a-z0-9_]*";
const COMMON = "as break case catch class const continue default do else enum export extends false finally for foreach from function if import in let new null private public return static super switch this throw true try type undefined var void while yield";

function grammar(comments, keywords) {
  return {
    pattern: new RegExp("(" + comments + ")|(" + STRING + ")|(" + NUMBER + ")|(" + IDENTIFIER + ")", "gi"),
    words: new Set(keywords.split(" ")),
  };
}

const slash = grammar(SLASH, COMMON + " async await interface implements instanceof of readonly require use namespace struct fn func go defer mut pub use match impl self");
const php = grammar(SLASH + "|#(?!\\[).*", COMMON + " abstract array echo endif final isset namespace null parent self unset use");
const hash = grammar(HASH, COMMON + " and async await def elif end except fi lambda None not or pass print raise require then with");
const css = grammar(String.raw`\/\*.*?(?:\*\/|$)`, "important inherit initial revert unset");
const data = grammar(HASH, "true false null yes no");
const sql = grammar(String.raw`--.*|\/\*.*?(?:\*\/|$)`, "alter and as by create delete distinct drop exists from group insert into join limit not null on order select table union update values where");

const langs = Prism.languages;
// Distinguish primitive types from the keywords Prism groups them with.
langs.insertBefore("java", "keyword", {
  primitive: /\b(?:boolean|byte|char|double|float|int|long|short|void)\b/,
});
langs.insertBefore("rust", "keyword", {
  primitive: /\b(?:bool|char|str|[iu](?:8|16|32|64|128|size)|f32|f64)\b/,
});
for (const id of ["typescript", "tsx"]) {
  langs.insertBefore(id, "operator", {
    "named-type": { pattern: /(:\s*)[A-Z][\w$]*(?:\.[A-Z][\w$]*)*/, lookbehind: true },
  });
}
// Keep CSS-wide values highlighted without matching parts of custom properties.
langs.insertBefore("css", "function", {
  keyword: { pattern: /(^|[^\w-])(?:inherit|initial|revert(?:-layer)?|unset)(?![\w-])/i, lookbehind: true },
});
// Prism knows Nix builtins but not attribute assignments or lib calls.
langs.insertBefore("nix", "function", {
  property: /\b[a-zA-Z_][\w'-]*(?=\s*=(?!=))/,
  "lib-call": { pattern: /(\blib\.)[\w'-]+(?=\s+[\w"{[(])/, lookbehind: true },
});

const suffixes = new Map();
for (const [kind, endings] of [
  [langs.java, "java"], [langs.rust, "rs"], [langs.nix, "nix"], [langs.go, "go"],
  [langs.javascript, "js mjs cjs"], [langs.typescript, "ts mts cts"],
  [langs.jsx, "jsx"], [langs.tsx, "tsx"], [langs.python, "py pyi"],
  [langs.bash, "sh bash bashrc bash_profile"], [langs.yaml, "yaml yml"],
  [langs.json, "json jsonc"], [langs.toml, "toml"],
  [langs.markup, "html htm xml svg"], [langs.css, "css"],
  [slash, "kt cs c cc cpp h hpp swift dart vue svelte"],
  [php, "php phtml"], [hash, "rb zsh fish pl"], [css, "scss less"],
  [data, "ini"], [sql, "sql"],
]) {
  for (const ending of endings.split(" ")) suffixes.set(ending, kind);
}

export function language(path) {
  return suffixes.get(path.split(".").pop().toLowerCase()) ?? null;
}

// Use Prism offsets, not HTML: a diff mark can cut through a token. Don't
// split comments or annotations into their internal punctuation and names.
const tones = {
  annotation: "annotation", decorator: "annotation", attribute: "annotation",
  "class-name": "type", "type-definition": "type", builtin: "type", primitive: "type", "named-type": "type",
  function: "function", "function-definition": "function", "lib-call": "function", macro: "function",
  keyword: "keyword", string: "string", char: "string", regex: "string", url: "string",
  "string-property": "property", "triple-quoted-string": "string", "attr-value": "string",
  comment: "comment", number: "number", boolean: "constant", constant: "constant", null: "constant",
  key: "property", property: "property", "literal-property": "property", "attr-name": "property",
  variable: "variable", "template-punctuation": "string",
  table: "type", date: "number", entity: "constant", doctype: "keyword",
  class: "type", id: "type", "pseudo-class": "keyword", "pseudo-element": "keyword",
  rule: "keyword", important: "keyword", hexcode: "constant", color: "constant", unit: "constant",
};

function tokenTone(token, parent, grammar) {
  if (typeof token === "string") {
    if (parent === "string") return "string";
    if ((parent === "generic" || parent === "tag" || parent === "selector") && token.trim()) return "type";
    return null;
  }
  if (token.type === "builtin" && grammar === langs.bash) return "function";
  // Prism nests CSS and event handlers inside special HTML attributes.
  if (token.type === "attr-value" && parent === "special-attr") return null;
  if (token.type === "color" && Array.isArray(token.content)) return null;
  // Descend into shell and Nix strings to colour interpolated code.
  if (token.type === "string" && Array.isArray(token.content)) return null;
  return tones[token.type];
}

function prismSpans(text, grammar) {
  const result = [];
  function visit(tokens, start, parent) {
    for (const token of tokens) {
      const end = start + token.length;
      const tone = tokenTone(token, parent, grammar);
      // JSX and HTML include the equals sign in the attribute value.
      if (tone && token.type === "attr-value" && text[start] === "=") start++;
      if (tone && end > start) result.push({ start, end, tone });
      else if (Array.isArray(token.content)) visit(token.content, start, token.type);
      start = end;
    }
  }
  visit(Prism.tokenize(text, grammar), 0);
  return result;
}

export function spans(text, kind) {
  if (!kind) return [];
  if (!kind.pattern) {
    // A malformed or deeply nested fragment must not prevent diff rendering.
    try { return prismSpans(text, kind); }
    catch { return []; }
  }
  const result = [];
  for (const match of text.matchAll(kind.pattern)) {
    const tone = match[1] ? "comment" : match[2] ? "string" : match[3] ? "number"
      : kind.words.has(match[0]) || (kind === sql && kind.words.has(match[0].toLowerCase())) ? "keyword" : null;
    if (tone) result.push({ start: match.index, end: match.index + match[0].length, tone });
  }
  return result;
}

// Overlay token colors and word-change marks without losing any spaces.
export function colorPieces(text, marks, colors) {
  if (!colors.length && !marks?.length) return null;
  const boundaries = new Set([0, text.length]);
  for (const [start, end] of marks ?? []) { boundaries.add(start); boundaries.add(end); }
  for (const { start, end } of colors) { boundaries.add(start); boundaries.add(end); }
  alignStyleCuts(text, boundaries);
  const cuts = Array.from(boundaries).sort((a, b) => a - b);
  let color = 0, mark = 0;
  const out = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const start = cuts[i], end = cuts[i + 1];
    while (colors[color]?.end <= start) color++;
    while (marks?.[mark]?.[1] <= start) mark++;
    out.push({
      text: text.slice(start, end),
      tone: colors[color]?.start <= start ? colors[color].tone : null,
      marked: marks?.[mark]?.[0] < end,
    });
  }
  return out;
}
