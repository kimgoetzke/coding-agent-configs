// Launchers, not processes. Detecting an IDE must never start it.
const tools = [
  ["IntelliJ IDEA", "idea", "idea64"],
  ["Rider", "rider", "rider64"],
  ["WebStorm", "webstorm", "webstorm64"],
  ["PyCharm", "pycharm", "pycharm64"],
  ["GoLand", "goland", "goland64"],
  ["CLion", "clion", "clion64"],
  ["RustRover", "rustrover", "rustrover64"],
  ["PhpStorm", "phpstorm", "phpstorm64"],
  ["Android Studio", "studio", "studio64"],
  ["Visual Studio Code", "code"],
  ["VSCodium", "codium"],
  ["Cursor", "cursor"],
  ["Zed", "zed", "zeditor"],
  ["Sublime Text", "subl"],
];

const scanUnix = `
platform=$1; shift
while [ "$#" -gt 0 ]; do
  name=$1; shift; found=no
  for cmd in "$1" "$2"; do
    [ -n "$cmd" ] || continue
    path=$(command -v "$cmd") && [ -f "$path" ] && [ -x "$path" ] || continue
    printf '%s\\t%s\\n' "$name" "$cmd"
    found=yes; break
  done
  if [ "$platform" = macos ] && [ "$found" = no ]; then
    for app in "/Applications/$name.app" "$HOME/Applications/$name.app"; do
      if [ -d "$app" ]; then printf '%s\\t%s\\n' "$name" "$app"; break; fi
    done
  fi
  shift 2
done`;

const ps = (script) => ["-NoProfile", "-NonInteractive", "-Command",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; " + script];

// Windows GUI installs often put only a .cmd shim in bin on PATH.
// Prefer the actual executable, including for names typed by hand.
const resolveWindows = String.raw`
function Find-Editor($cmd) {
  if ([IO.Path]::IsPathRooted($cmd)) {
    $path = $cmd
  } else {
    $path = (Get-Command -Name ([System.Management.Automation.WildcardPattern]::Escape($cmd)) -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  }
  if ($path -and $path -match '\.(cmd|bat)$') {
    $path = Join-Path (Split-Path $path) ('..\' + [IO.Path]::GetFileNameWithoutExtension($path) + '.exe')
  }
  if ($path -and $path -match '\.exe$' -and (Test-Path -LiteralPath $path -PathType Leaf)) {
    return [IO.Path]::GetFullPath($path)
  }
}`;

const scanWindows = resolveWindows + "\n" + tools.map(([name, cmd, alt]) =>
  `$p = Find-Editor '${alt ?? cmd}'; if (!$p) { $p = Find-Editor '${cmd}' }; if ($p) { Write-Output ('${name}' + [char]9 + $p) }`
).join("\n");

export function validExecutable(platform, name) {
  if (!name || name.startsWith("-") || /[\r\n\0]/.test(name)) return false;
  if (!/[\\/:]/.test(name)) return name !== "." && name !== "..";
  return platform === "windows" ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\)/i.test(name) : name.startsWith("/");
}

async function checked(exec, cmd, args) {
  const r = await exec(cmd, args, { timeout: 10000 });
  if (r.code !== 0) throw new Error(r.stderr?.trim() || `${cmd} failed (${r.code})`);
  return r.stdout;
}

export async function discover(exec, platform, saved) {
  const output = platform === "windows"
    ? await checked(exec, "powershell.exe", ps(scanWindows))
    : await checked(exec, "sh", ["-c", scanUnix, "scan", platform, ...tools.flatMap(([name, cmd, alt]) => [name, cmd, alt ?? ""])]);
  const editors = [...saved];
  for (const line of output.split(/\r?\n/)) {
    const [name, executable] = line.split("\t");
    if (!executable || editors.some(e => e.name === name || e.executable === executable)) continue;
    editors.push({ name, executable, args: [], enabled: false });
  }
  return editors;
}

// Do not run an IDE from the repository directory or interpolate user paths into shell code.
// Herdr waits for child processes and times them out, so release all three streams.
const startUnix = `
program=$(command -v "$1") && [ -f "$program" ] && [ -x "$program" ] || {
  printf 'Cannot find executable: %s\\n' "$1" >&2; exit 1;
}
shift
nohup "$program" "$@" </dev/null >/dev/null 2>&1 &`;

// Start-Process joins ArgumentList with spaces. Supply a single Windows command line,
// doubling backslashes before quotes and at the closing quote of each argument.
function quoteWindows(value) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"';
}

const literal = value => `[Uri]::UnescapeDataString('${encodeURIComponent(value).replaceAll("'", "%27")}')`;

async function project(exec, cwd) {
  const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 10000 });
  if (!result.code && result.stdout) return result.stdout.replace(/\r?\n$/, "");
  if (/not a git repository/i.test(result.stderr)) return cwd;
  throw new Error(result.stderr || "Cannot locate checkout");
}

export async function launch(exec, platform, editor, target) {
  if (target.on || !(target.root || target.cwd)) throw new Error("Choose a local folder");
  const { executable, args } = editor;
  if (!validExecutable(platform, executable)) throw new Error("Choose a command on PATH or an absolute path.");
  const root = target.root || await project(exec, target.cwd);
  if (platform === "macos" && /\.app\/?$/i.test(executable)) {
    const extra = args.filter(a => a !== "{project}");
    return checked(exec, "open", ["-a", executable, root, ...(extra.length ? ["--args", ...extra] : [])]);
  }
  const argv = args.map(a => a === "{project}" ? root : a);
  if (!args.includes("{project}")) argv.push(root);
  if (platform === "windows") {
    const line = argv.map(quoteWindows).join(" ");
    return checked(exec, "powershell.exe", ps(resolveWindows + `
$exe = Find-Editor (${literal(executable)})
if (!$exe) { throw 'Select an installed .exe or a command on PATH.' }
Start-Process -FilePath $exe -ArgumentList (${literal(line)})`));
  }
  return checked(exec, "sh", ["-c", startUnix, "ide", executable, ...argv]);
}
