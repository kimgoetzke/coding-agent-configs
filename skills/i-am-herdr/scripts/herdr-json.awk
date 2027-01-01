# POSIX awk: read the two Herdr responses without jq. Keep object paths and
# array order; nested labels, titles and sub-agents are not layout fields.
function fail(reason) { print "Herdr: " reason > "/dev/stderr"; exit 1 }
function token(    s) {
    sub(/^[[:space:]]+/, "", json)
    if (!match(json, /^("([^"\\[:cntrl:]]|\\(["\\\/bfnrt]|u[[:xdigit:]]{4}))*"|null|true|false|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?|[][{}:,])/))
        fail("invalid JSON")
    s = substr(json, 1, RLENGTH)
    json = substr(json, RLENGTH + 1)
    return s
}
function parse(path, t,    end, key, n) {
    if (t ~ /^[,:\]}]$/) fail("missing value")
    if (path in value) fail("duplicate JSON field")
    value[path] = t
    if (t != "{" && t != "[") return
    end = t == "{" ? "}" : "]"
    key = token()
    if (key == end) return
    while (1) {
        if (t == "{") {
            if (substr(key, 1, 1) != "\"" || token() != ":") fail("invalid object")
            parse(path SUBSEP substr(key, 2, length(key)-2), token())
        } else parse(path SUBSEP (++n), key)
        key = token()
        if (key == end) break
        if (key != ",") fail("invalid separator")
        key = token()
    }
    count[path] = n
}
function text(path,    s, out, i, c) {
    s = value[path]
    if (substr(s, 1, 1) != "\"" || length(s) < 3) fail("missing string")
    for (i = 2; i < length(s); i++) {
        c = substr(s, i, 1)
        if (c == "\\") {
            c = substr(s, ++i, 1)
            if (c != "\\" && c != "\"" && c != "/") fail("unsupported escape in path or ID")
        }
        out = out c
    }
    return out
}
function size(path) {
    if (value[path] != "[" || !count[path]) fail("empty or missing layout array")
    return count[path] + 0
}
function id(path,    name) {
    name = text(path)
    if (name !~ /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/ || seen[name]++) fail("invalid or duplicate ID")
    return name
}
{ json = json $0 "\n" }
END {
    parse("", token())
    if (json !~ /^[[:space:]]*$/) fail("trailing input")
    if (terminal != "") {
        if (text(SUBSEP "address") != terminal) fail("wrong terminal: " terminal)
        state = text(SUBSEP "state")
        if (state == "finished" || state == "exited") exit
        if (state != "live") fail("unknown terminal state: " terminal)
        print text(SUBSEP "foreground" SUBSEP "cwd")
        exit
    }
    spaces = SUBSEP "spaces"
    for (i = 1; i <= size(spaces); i++) {
        space = spaces SUBSEP i
        machine = space SUBSEP "machine"
        if (value[machine] != "null") { text(machine); continue }
        line = id(space SUBSEP "id")
        tabs = space SUBSEP "tabs"
        for (j = 1; j <= size(tabs); j++) {
            terms = tabs SUBSEP j SUBSEP "terminals"
            panes = tabs SUBSEP j SUBSEP "panes"
            total = size(terms)
            if (panes in value && value[panes] != total "") fail("inconsistent pane count")
            for (k = 1; k <= total; k++)
                line = line " " id(terms SUBSEP k SUBSEP "terminal")
        }
        print line
    }
}
