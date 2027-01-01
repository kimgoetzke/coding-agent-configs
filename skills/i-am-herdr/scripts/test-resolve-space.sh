#!/bin/sh
# Run with sh, or pass another resolver command to exercise the same contract.
set -eu
cd "$(dirname "$0")"
if [ "$#" -eq 0 ]; then set -- sh "$PWD/resolve-space.sh"; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export PATH="$tmp:$PATH" HC_TERMINAL_ID=t4 HERDR_ENV="" LAYOUT
repo="$tmp/vidimuga"
other="$tmp/coding agent configs"
checkout_fixture() {
    mkdir -p "$1/.git/objects" "$1/.git/refs"
    printf 'ref: refs/heads/main\n' > "$1/.git/HEAD"
}
checkout_fixture "$repo"
checkout_fixture "$other"
mkdir -p "$repo/src"
cat > "$tmp/herdr-app" <<'EOF'
#!/bin/sh
[ "$*" = ls ] && printf '%s\n' "$LAYOUT"
EOF
cat > "$tmp/hc" <<'EOF'
#!/bin/sh
[ "$1" = get ] && [ "$3" = --json ] && cat "$2.json"
EOF
chmod +x "$tmp/hc" "$tmp/herdr-app"
cd "$tmp"
live() {
  printf '{"address":"%s","state":"live","foreground":{"cwd":"%s"}}\n' "$1" "$2" > "$1.json"
}
space() {
  printf '{"id":"%s","folder":"%s","machine":null,"tabs":[' "$1" "$2"
  shift 2
  sep=
  for term do
    printf '%s{"terminals":[{"terminal":"%s"}]}' "$sep" "$term"
    sep=,
  done
  printf ']}'
}
expect() {
  want=$1
  shift
  got=$("$@") || { echo "Expected $want, resolver failed" >&2; exit 1; }
  [ "$got" = "$want" ] || { echo "Expected $want, got $got" >&2; exit 1; }
  echo "ok: $got"
}
live t4 "$repo/src"
live t17 "$repo"
LAYOUT="{\"spaces\":[$(space v "$other" t4),$(space cac "$repo" t17)]}"
expect '{"action":"tab","space":"v","reason":"caller"}' "$@" "$repo"

mkdir -p "$repo/.git/worktrees/worker" "$tmp/shared worker"
cp "$repo/.git/HEAD" "$repo/.git/worktrees/worker/HEAD"
printf 'gitdir: ../vidimuga/.git/worktrees/worker\n' > "$tmp/shared worker/.git"
printf '../..\n' > "$repo/.git/worktrees/worker/commondir"
live t4 "$tmp/shared worker"
expect '{"action":"tab","space":"v","reason":"caller"}' "$@" "$repo"

live t17 "$other"
live t45 "$other"
LAYOUT="{\"spaces\":[$(space v "$other" t4 t45),$(space cac "$repo" t17)]}"
expect '{"action":"tab","space":"cac","reason":"first"}' "$@" "$other"

live shell "$tmp"
live t31 "$other"
remote='{"id":"remote","machine":"server","tabs":[{"terminals":[{"terminal":"server/t1"}]}]}'
LAYOUT="{\"spaces\":[$(space v "$other" t4),$(space cac "$repo" shell t17 t31),$remote]}"
expect '{"action":"tab","space":"cac","reason":"other"}' "$@" "$other"

live t2 "$other"
live shell2 "$tmp"
for prefix in '' shell; do
    LAYOUT="{\"spaces\":[$(space v "$other" t4),$(space cac "$repo" $prefix t17),$(space second "$other" ${prefix:+shell2} t2)]}"
    expect '{"action":"ask","reason":"ambiguous","candidates":["cac","second"]}' "$@" "$other"
done

checkout_fixture "$repo/nested"
live t4 "$repo/nested"
LAYOUT="{\"spaces\":[$(space v "$other" t4),$(space cac "$repo" t17)]}"
expect '{"action":"ask","reason":"unmatched"}' "$@" "$repo"

stop() {
    if "$@" > result 2> error || [ -s result ]; then
        echo "Expected failure without a routing decision: $LAYOUT" >&2
        exit 1
    fi
    echo 'ok: stopped'
}
live t4 ""
stop "$@" "$other"
live t4 "$repo"
for bad in "$(space duplicate "$repo" t4)" "$(space lost "$repo" missing)" "$(space "" "$repo" t17)" '{"id":"x","tabs":[]}'; do
    LAYOUT="{\"spaces\":[$(space v "$other" t4),$bad]}"
    stop "$@" "$other"
done

for bad in '{"id":"x","machine":"","tabs":[]}' '{"id":"x","machine":null,"tabs":null}' '{"id":"x","machine":null,"tabs":[{"terminals":null}]}'; do
    LAYOUT="{\"spaces\":[$(space v "$other" t4),$bad]}"
    stop "$@" "$other"
done

# Regression: Git accepts CRLF and a final line without a newline.
mkdir -p "$repo/.git/worktrees/linked" "$tmp/linked"
cp "$repo/.git/HEAD" "$repo/.git/worktrees/linked/HEAD"
live t4 "$tmp/linked"
LAYOUT="{\"spaces\":[$(space v "$other" t4)]}"
for eol in '\r\n' ''; do
    printf 'gitdir: %s/.git/worktrees/linked%b' "$repo" "$eol" > "$tmp/linked/.git"
    printf '../..%b' "$eol" > "$repo/.git/worktrees/linked/commondir"
    expect '{"action":"tab","space":"v","reason":"caller"}' "$@" "$repo"
done

# Regression: a broken linked checkout or unknown caller is not a different repo.
mkdir -p "$repo/.git/worktrees/broken" "$tmp/broken"
printf 'gitdir: %s/.git/worktrees/broken\n' "$repo" > "$tmp/broken/.git"
printf 'ref: refs/heads/broken\n' > "$repo/.git/worktrees/broken/HEAD"
live t4 "$tmp/broken"
LAYOUT="{\"spaces\":[$(space v "$other" t4)]}"
stop "$@" "$repo"
live t4 "$tmp"
stop "$@" "$repo"

# Regression: aliases of a checkout or its subdirectory still belong to the caller.
ln -s "$repo" "$tmp/alias"
ln -s "vidimuga/src" "$tmp/source alias"
live t17 "$repo"
LAYOUT="{\"spaces\":[$(space v "$other" t4),$(space cac "$repo" t17)]}"
for path in "$tmp/alias/src" "$tmp/source alias"; do
    live t4 "$path"
    expect '{"action":"tab","space":"v","reason":"caller"}' "$@" "$repo"
done

# Regression: incomplete pane inventories and coerced fields cannot justify a route.
live t4 "$repo"
live t17 "$repo"
for tab in '{"panes":1,"terminals":[]}' '{"panes":2,"terminals":[{"terminal":"t17"}]}'; do
    LAYOUT="{\"spaces\":[$(space v "$other" t4),{\"id\":\"partial\",\"machine\":null,\"tabs\":[$tab]}]}"
    stop "$@" "$other"
done
LAYOUT="{\"spaces\":[$(space v "$other" t4)]}"
printf '{"address":true,"state":true,"foreground":{"cwd":"%s"}}\n' "$repo" > t4.json
stop "$@" "$repo"

# Regression: rank live panes only. A finished caller or unknown state still stops.
live t4 "$repo"
live t17 "$other"
live t45 "$other"
LAYOUT="{\"spaces\":[$(space v "$repo" t4 t45),$(space cac "$other" "done" t17)]}"
for state in finished exited; do
    printf '{"address":"done","state":"%s"}\n' "$state" > done.json
    expect '{"action":"tab","space":"cac","reason":"first"}' "$@" "$other"
done
printf '{"address":"done","state":"unknown"}\n' > done.json
stop "$@" "$other"
printf '{"address":"t4","state":"finished"}\n' > t4.json
stop "$@" "$repo"

# Regression: a terminal moves spaces or changes checkout during the scan.
live t4 "$repo"
live t17 "$other"
live t31 "$repo"
LAYOUT="{\"spaces\":[$(space v "$repo" t4),$(space old "$other" t17),$(space new "$repo" t31)]}"
printf '%s\n' "{\"spaces\":[$(space v "$repo" t4),$(space old "$other" t31),$(space new "$repo" t17)]}" > next
cat > herdr-app <<'EOF'
#!/bin/sh
if [ -f moved ]; then cat next; else printf '%s\n' "$LAYOUT"; fi
EOF
cat > hc <<'EOF'
#!/bin/sh
cat "$2.json" || exit 1
if [ "$2" = t17 ]; then
    if [ -f next ]; then touch moved; else cp changed t17.json; fi
fi
EOF
stop "$@" "$other"
mv moved previous
mv next previous-layout
printf '{"address":"t17","state":"live","foreground":{"cwd":"%s"}}\n' "$repo" > changed
stop "$@" "$other"

# Regression: malformed pointers and truncated HEAD must not identify a checkout.
mkdir -p "$tmp/damaged" "$repo/.git/worktrees/damaged"
live t4 "$tmp/damaged"
LAYOUT="{\"spaces\":[$(space v "$repo" t4)]}"
printf 'gitdir: %s/.git\nextra\n' "$repo" > "$tmp/damaged/.git"
stop "$@" "$repo"
printf 'GITDIR: %s/.git\n' "$repo" > "$tmp/damaged/.git"
stop "$@" "$repo"
meta="$repo/.git/worktrees/damaged"
printf 'gitdir: %s\n' "$meta" > "$tmp/damaged/.git"
cp "$repo/.git/HEAD" "$meta/HEAD"
printf '../..\nextra\n' > "$meta/commondir"
stop "$@" "$repo"
printf '../..\n' > "$meta/commondir"
printf 'truncated' > "$meta/HEAD"
stop "$@" "$repo"
printf '0123456789abcdef0123456789abcdef01234567' > "$meta/HEAD"
expect '{"action":"tab","space":"v","reason":"caller"}' "$@" "$repo"

# Regression: ambiguous or array-shaped foreground data is not a live directory.
LAYOUT="{\"spaces\":[$(space v "$repo" t4)]}"
printf '{"address":"t4","state":"live","foreground":{"cwd":"%s"},"foreground":null}\n' "$repo" > t4.json
stop "$@" "$repo"
printf '{"address":"t4","state":"live","foreground":[{"cwd":"%s"}]}\n' "$repo" > t4.json
stop "$@" "$repo"

# Regression: a duplicate field cannot override an earlier invalid value.
LAYOUT="{\"spaces\":[$(space v "$repo" t4)]}"
printf '{"address":"t4","state":"live","foreground":null,"foreground":{"cwd":"%s"}}\n' "$repo" > t4.json
stop "$@" "$repo"
live t4 "$repo"
LAYOUT="{\"spaces\":[],\"spaces\":[$(space v "$repo" t4)]}"
stop "$@" "$repo"
