import test from "node:test";
import assert from "node:assert/strict";
import { language, spans, colorPieces } from "../syntax.js";

function colours(path, line, expected) {
  const grammar = language(path);
  assert.ok(grammar, path);
  const pieces = colorPieces(line, [], spans(line, grammar));
  assert.equal(pieces.map(p => p.text).join(""), line);
  for (const [text, tone] of Object.entries(expected)) {
    assert.ok(pieces.some(p => p.text === text && p.tone === tone), `${path}: ${text} should be ${tone}`);
  }
}

test("Java annotations, types and methods stand out alongside literals and comments", () => {
  colours("src/Users.java", "@Override public User load(String name) { return users.findById(42); } // ok", {
    "@Override": "annotation", public: "keyword", User: "type", load: "function",
    findById: "function", 42: "number", "// ok": "comment",
  });
});

for (const [file, line, expected] of [
  ["lib.rs", "pub fn parse(input: &str) -> Option<User> { Some(User::new(true)) }",
    {"parse": "function", "Option": "type", "new": "function", "true": "constant"}],
  ["App.TS", "const flag: boolean = await load<User>(\"name\", MAX_SIZE);",
    {"boolean": "type", "load": "function", "User": "type", "MAX_SIZE": "constant"}],
  ["app.mjs", "const title = `hello ${getName(user)}`; // hi",
    {"hello ": "string", "getName": "function", "// hi": "comment"}],
  ["view.tsx", "const row = <Card name=\"Hello\" />;",
    {"Card": "type", "name": "property", "\"Hello\"": "string"}],
  ["flake.nix", "let cfg = lib.mkIf config.enabled { enable = true; packages = [ pkgs.git ]; }; in cfg",
    {"let": "keyword", "mkIf": "function", "packages": "property", "true": "constant"}],
  ["main.go", "func add(x int) int { return x + 2 }",
    {"2": "number", "func": "keyword", "add": "function", "int": "type"}],
  ["lib.py", "def hello(name: str): return f\"hi {name}\"",
    {"hello": "function", "str": "type", "return": "keyword"}],
  ["build.sh", "if [[ -f \"$file\" ]]; then echo \"ok\"; fi",
    {"if": "keyword", "$file": "variable", "echo": "function"}],
  ["data.json", "{\"name\": \"ok\", \"active\": true}",
    {"\"name\"": "property", "\"ok\"": "string", "true": "constant"}],
  ["config.yml", "enabled: true # yes",
    {"enabled": "property", "true": "constant", "# yes": "comment"}],
]) {
  test(`language-specific colours for ${file}`, () => colours(file, line, expected));
}

test("type annotations differ from control flow in Java, Rust and TypeScript", () => {
  colours("A.java", "public int size() { return 1; }", { int: "type", return: "keyword" });
  colours("main.rs", "let size: usize = 1;", { let: "keyword", usize: "type" });
  colours("view.ts", "function show(value: User): Result {", { User: "type", Result: "type" });
});

test("nested Nix expressions don't turn the entire string into code", () => {
  colours("shell.nix", '"hi ${builtins.toString 2}"', { '"hi ': "string", toString: "function", 2: "number" });
});

test("other languages retain their existing colours or plain text", () => {
  colours("query.sql", "SELECT 1 -- hi", { SELECT: "keyword", 1: "number", "-- hi": "comment" });
  assert.equal(language("notes.txt"), null);
  assert.deepEqual(spans("plain", null), []);
});

for (const [file, line, expected] of [
  ["Cargo.toml", '[profile.release]',
    { "profile.release": "type" }],
  ["config.toml", 'server.port = 8080 # local',
    { "8080": "number", "server.port": "property", "# local": "comment" }],
  ["meta.toml", 'build = { date = 2026-12-01, debug = false, name = "A#B" }',
    { date: "property", "2026-12-01": "number", false: "constant", '"A#B"': "string" }],
  ["index.html", '<button class="cta" style="color: #abc">A &amp; B</button>',
    { button: "type", class: "property", '"cta"': "string", style: "property", color: "property", "#abc": "constant", "&amp;": "constant" }],
  ["index.htm", '<style>.box { padding: 4px; }</style>',
    { "4": "number", ".box": "type", padding: "property", px: "constant" }],
  ["theme.css", '.card:hover { color: var(--accent, #bada55) !important; }',
    { ".card": "type", ":hover": "keyword", color: "property", var: "function", "--accent": "variable", "#bada55": "constant", "!important": "keyword" }],
  ["base.css", 'button { color: inherit; background: transparent; }',
    { button: "type", inherit: "keyword", transparent: "constant" }],
  ["app.css", '@media (min-width: 32rem) {',
    { "32": "number", "@media": "keyword", "min-width": "property", rem: "constant" }],
]) {
  test(`syntax colours in ${file}`, () => colours(file, line, expected));
}
