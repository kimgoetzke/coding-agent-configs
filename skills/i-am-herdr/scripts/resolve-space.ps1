# Windows PowerShell 5.1+. Read-only; emit a decision only on success.
param([Parameter(Mandatory = $true)][string]$Repo)
Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function ConvertFrom-HerdrJson([string]$Raw) {
    # ConvertFrom-Json keeps only the last duplicate. Check keys per object
    # before conversion, skipping quoted values (including escaped quotes).
    if (!$Raw.TrimStart().StartsWith('{')) { throw 'Expected a Herdr object' }
    $objects = New-Object System.Collections.Stack
    foreach ($token in [regex]::Matches($Raw, '"(?:[^"\\]|\\.)*"(?:\s*:)?|[{}]')) {
        if ($token.Value -eq '{') { $objects.Push(@{}) }
        elseif ($token.Value -eq '}') { [void]$objects.Pop() }
        elseif ($token.Value.EndsWith(':')) {
            $name = $token.Value.TrimEnd(':').TrimEnd()
            $keys = $objects.Peek()
            if ($keys.ContainsKey($name)) { throw "Duplicate Herdr field: $name" }
            $keys[$name] = $true
        }
    }
    return ConvertFrom-Json -InputObject $Raw
}

function Get-CurrentFolder($Id) {
    $raw = hc get $Id --json | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Cannot read $Id" }
    $term = ConvertFrom-HerdrJson $raw
    if ($term.address -isnot [string] -or $term.address -cne $Id -or $term.state -isnot [string]) {
        throw "Cannot verify $Id"
    }
    if ($term.state -cin 'finished', 'exited') { return }
    if ($term.state -cne 'live' -or $term.foreground -isnot [PSCustomObject] -or
        $term.foreground.cwd -isnot [string] -or !$term.foreground.cwd) {
        throw "Cannot verify live folder for $Id"
    }
    return $term.foreground.cwd
}

function Get-Directory([string]$Path) {
    if (![IO.Path]::IsPathRooted($Path)) { throw "Expected an absolute directory: $Path" }
    # FullName alone keeps junctions and symbolic links in ancestor paths.
    for ($depth = 0; $depth -lt 40; $depth++) {
        $dir = Get-Item -Force -LiteralPath $Path
        if (!$dir.PSIsContainer) { throw "Not a directory: $Path" }
        $link = $dir
        while ($link -and !($link.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            $link = $link.Parent
        }
        if (!$link) { return $dir }
        $item = Get-Item -LiteralPath $link.FullName -Force
        $targets = @($item.Target)
        if ($targets.Count -ne 1 -or !$targets[0]) { throw "Cannot resolve link: $link" }
        $target = $targets[0]
        if (![IO.Path]::IsPathRooted($target)) { $target = Join-Path $link.Parent.FullName $target }
        $Path = $target + $dir.FullName.Substring($link.FullName.Length)
    }
    throw "Too many links: $Path"
}

function Resolve-Pointer($Base, [string]$Pointer) {
    if (!$Pointer) { throw 'Empty checkout pointer' }
    if (![IO.Path]::IsPathRooted($Pointer)) { $Pointer = Join-Path $Base $Pointer }
    return (Get-Directory $Pointer).FullName
}

function Read-Pointer($Path) {
    $text = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw
    if (!$text -or $text -cnotmatch '\A([^\r\n]+)(?:\r?\n)?\z') {
        throw "Invalid checkout file: $Path"
    }
    return $Matches[1]
}

# The nearest checkout owns the directory. Linked worktrees share commondir.
function Get-Checkout($Path) {
    $dir = Get-Directory $Path
    while ($dir) {
        $meta = Join-Path $dir.FullName '.git'
        if (Test-Path -LiteralPath $meta) { break }
        $dir = $dir.Parent
    }
    if (!$dir) { return }
    if (Test-Path -LiteralPath $meta -PathType Leaf) {
        $pointer = Read-Pointer $meta
        if ($pointer -cnotmatch '^gitdir: (.+)$') { throw "Invalid checkout pointer: $meta" }
        $meta = Resolve-Pointer $dir.FullName $Matches[1]
    }
    $head = Read-Pointer (Join-Path $meta 'HEAD')
    if ($head -cnotmatch '^(ref: refs/[^\x00-\x20\x7f]+|[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$') {
        throw "Invalid HEAD: $meta"
    }
    $common = Join-Path $meta 'commondir'
    if (Test-Path -LiteralPath $common -PathType Leaf) {
        $meta = Resolve-Pointer $meta (Read-Pointer $common)
    }
    foreach ($name in 'objects', 'refs') {
        if (!(Test-Path -LiteralPath (Join-Path $meta $name) -PathType Container)) {
            throw "Incomplete checkout: $meta"
        }
    }
    return (Get-Directory $meta).FullName
}

$caller = $env:HC_TERMINAL_ID
if (!$caller -or $env:HERDR_ENV -eq '1') { throw 'Expected a Herdr Desktop caller' }
function Get-Inventory {
    $raw = herdr-app ls | Out-String
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read Herdr layout' }
    $layout = ConvertFrom-HerdrJson $raw
    if ($layout.spaces -isnot [array]) { throw 'Missing spaces' }
    $localSpaces = [ordered]@{}
    $owner = $null
    $seen = @{}
    foreach ($space in $layout.spaces) {
        if ($null -ne $space.machine) {
            if ($space.machine -isnot [string] -or !$space.machine) { throw 'Invalid machine' }
            continue
        }
        $id = $space.id
        if ($id -isnot [string] -or $id -notmatch '^[a-z0-9][a-z0-9_.:-]*$' -or $localSpaces.Contains($id)) {
            throw 'Invalid or duplicate space ID'
        }
        if ($space.tabs -isnot [array] -or !$space.tabs.Count) { throw "Missing tabs in $id" }
        $localSpaces[$id] = @(foreach ($tab in $space.tabs) {
            if ($tab.terminals -isnot [array] -or !$tab.terminals.Count) { throw "Missing terminals in $id" }
            if ($tab.PSObject.Properties['panes'] -and
                ($tab.panes -isnot [ValueType] -or $tab.panes -is [bool] -or $tab.panes -ne $tab.terminals.Count)) {
                throw "Inconsistent pane count in $id"
            }
            foreach ($pane in $tab.terminals) {
                $address = $pane.terminal
                if ($address -isnot [string] -or $address -notmatch '^[a-z0-9][a-z0-9_.:-]*$' -or $seen.ContainsKey($address)) {
                    throw 'Invalid or duplicate terminal ID'
                }
                $seen[$address] = $true
                if ($address -ceq $caller) { $owner = $id }
                $address
            }
        })
    }
    if (!$owner) { throw "Cannot identify the caller's space" }
    return @{Owner=$owner; Spaces=$localSpaces}
}

function Get-Route($Inventory) {
    $here = Get-CurrentFolder $caller
    if (!$here) { throw 'Caller is not live' }
    $owner = $Inventory.Owner
    $localSpaces = $Inventory.Spaces
    $root = (Get-Directory $Repo).FullName
    if (!(Test-Path -LiteralPath (Join-Path $root '.git'))) { throw 'Expected a checkout root' }
    $root = Get-Checkout $root
    $callerRoot = Get-Checkout $here
    if (!$callerRoot) { throw 'Cannot identify caller checkout' }
    if ($callerRoot -eq $root) {
        [ordered]@{action='tab'; space=$owner; reason='caller'} | ConvertTo-Json -Compress
        return
    }
    # One vote per space, in Herdr's tab and pane order.
    $first = @()
    $other = @()
    foreach ($id in $localSpaces.Keys) {
        $hit = -1
        $i = 0
        foreach ($address in $localSpaces[$id]) {
            $cwd = if ($address -ceq $caller) { $here } else { Get-CurrentFolder $address }
            if (!$cwd) { continue }
            $checkout = Get-Checkout $cwd
            if ($checkout -eq $root -and $hit -lt 0) { $hit = $i }
            $i++
        }
        if ($hit -eq 0) { $first += $id }
        elseif ($hit -gt 0) { $other += $id }
    }
    if ($first.Count) { $reason = 'first'; $choices = $first }
    else { $reason = 'other'; $choices = $other }
    switch ($choices.Count) {
        0 { $result = [ordered]@{action='ask'; reason='unmatched'} }
        1 { $result = [ordered]@{action='tab'; space=$choices[0]; reason=$reason} }
        default { $result = [ordered]@{action='ask'; reason='ambiguous'; candidates=$choices} }
    }
    $result | ConvertTo-Json -Compress
}

# No atomic snapshot spans hc and Desktop. Ignore focus and status changes.
$before = Get-Inventory
$decision = Get-Route $before
$check = Get-Route $before
$after = Get-Inventory
if ($decision -cne $check -or
    ($before.Spaces | ConvertTo-Json -Compress) -cne ($after.Spaces | ConvertTo-Json -Compress)) {
    throw 'Herdr routing changed during lookup'
}
$decision
