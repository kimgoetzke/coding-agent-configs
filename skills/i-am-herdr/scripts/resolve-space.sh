#!/bin/sh
# Read-only: emit one JSON decision, or exit non-zero without a decision.
set -efu
export LC_ALL=C
parser=$(dirname "$0")/herdr-json.awk
fail() { printf '%s\n' "$*" >&2; exit 1; }

current() {
    reply=$(hc get "$1" --json) || exit 1
    printf '%s\n' "$reply" | awk -v terminal="$1" -f "$parser"
}

directory() {
    case $1 in /*) ;; *) fail "Expected an absolute directory: $1" ;; esac
    cd -P "$1" && pwd -P
}

# Git worktrees point to a shared metadata directory. Resolve the two
# pointers as paths only, never as shell input.
relative_to() {
    case $2 in
        /*) directory "$2" ;;
        '') fail "Empty checkout pointer" ;;
        *) directory "$1/$2" ;;
    esac
}

read_pointer() {
    [ -f "$1" ] || fail "Missing checkout file: $1"
    {
        IFS= read -r line || [ -n "$line" ] || fail "Cannot read $1"
        if IFS= read -r extra || [ -n "$extra" ]; then fail "Multiline checkout file: $1"; fi
    } < "$1"
    cr=$(printf '\r')
    line=${line%"$cr"}
    case $line in ''|*"$cr"*) fail "Invalid checkout file: $1" ;; esac
    printf '%s' "$line"
}

# Stop at the nearest checkout, not an enclosing repository.
checkout() {
    path=$(directory "$1") || exit 1
    while [ ! -e "$path/.git" ]; do
        [ "$path" != / ] || return 0
        path=${path%/*}
        path=${path:-/}
    done
    meta=$path/.git
    if [ -f "$meta" ]; then
        pointer=$(read_pointer "$meta") || exit 1
        case $pointer in
            'gitdir: '*) meta=$(relative_to "$path" "${pointer#gitdir: }") || exit 1 ;;
            *) fail "Invalid checkout pointer: $meta" ;;
        esac
    fi
    # A worktree missing commondir still has HEAD, but no object store.
    head=$(read_pointer "$meta/HEAD") || exit 1
    case $head in
        *[[:cntrl:]]*|*' '*' '*) fail "Invalid HEAD: $meta" ;;
        'ref: refs/'?*) ;;
        *[!0-9A-Fa-f]*) fail "Invalid HEAD: $meta" ;;
        *) case ${#head} in 40|64) ;; *) fail "Invalid HEAD: $meta" ;; esac ;;
    esac
    if [ -f "$meta/commondir" ]; then
        common=$(read_pointer "$meta/commondir") || exit 1
        meta=$(relative_to "$meta" "$common") || exit 1
    fi
    [ -d "$meta/objects" ] && [ -d "$meta/refs" ] || fail "Incomplete checkout: $meta"
    directory "$meta"
}

[ "$#" = 1 ] || fail "Pass the absolute checkout root"
caller=${HC_TERMINAL_ID:-}
[ -n "$caller" ] && [ "${HERDR_ENV:-}" != 1 ] || fail "Expected a Herdr Desktop caller"
inventory() {
    raw=$(herdr-app ls) || exit 1
    printf '%s\n' "$raw" | awk -f "$parser"
}

route() {
    here=$(current "$caller") || exit 1
    [ -n "$here" ] || fail "Caller is not live"
    owner=
    while read -r space terms; do
        case " $terms " in *" $caller "*) owner=$space ;; esac
    done <<EOF
$layout
EOF
    [ -n "$owner" ] || fail "Cannot identify the caller's space"
    repo=$(directory "$1") || exit 1
    [ -e "$repo/.git" ] || fail "Expected a checkout root"
    repo=$(checkout "$repo") || exit 1
    home=$(checkout "$here") || exit 1
    [ -n "$home" ] || fail "Cannot identify caller checkout"
    if [ "$home" = "$repo" ]; then
        printf '{"action":"tab","space":"%s","reason":"caller"}\n' "$owner"
        return 0
    fi
    # One vote per space, in Herdr's tab and pane order.
    first=
    other=
    while read -r space terms; do
        index=0
        hit=
        for term in $terms; do
            if [ "$term" = "$caller" ]; then cwd=$here
            else cwd=$(current "$term") || exit 1
            fi
            [ -n "$cwd" ] || continue
            index=$((index + 1))
            root=$(checkout "$cwd") || exit 1
            if [ "$root" = "$repo" ] && [ -z "$hit" ]; then hit=$index; fi
        done
        case $hit in
            '') ;;
            1) first="$first $space" ;;
            *) other="$other $space" ;;
        esac
    done <<EOF
$layout
EOF

    if [ -n "$first" ]; then reason=first; else reason=other; fi
    # Split the parser's space-separated IDs. Globbing is disabled.
    # shellcheck disable=SC2086
    set -- ${first:-$other}
    case $# in
        0) printf '%s\n' '{"action":"ask","reason":"unmatched"}' ;;
        1) printf '{"action":"tab","space":"%s","reason":"%s"}\n' "$1" "$reason" ;;
        *) printf '{"action":"ask","reason":"ambiguous","candidates":["%s"' "$1"
           shift
           printf ',"%s"' "$@"
           printf ']}\n' ;;
    esac
}

# No atomic snapshot spans hc and Desktop. Check both the decision and the
# ordered membership, ignoring unrelated changes such as focus or status.
layout=$(inventory)
decision=$(route "$1")
check=$(route "$1")
after=$(inventory)
[ "$layout" = "$after" ] && [ "$decision" = "$check" ] || fail "Herdr routing changed during lookup"
printf '%s\n' "$decision"
