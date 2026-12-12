param([string]$IsolatedDirectory, [string]$JavaHome)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$IsolatedDirectory) {
    $IsolatedDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ('financeiq-firestore-' + [guid]::NewGuid().ToString('n'))
}
$directory = [System.IO.Path]::GetFullPath($IsolatedDirectory, $repo)
$repoPrefix = $repo.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
if ($directory.TrimEnd('\', '/') -eq $repo -or $directory.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use uma pasta isolada fora do repositório.'
}
if (Test-Path -LiteralPath $directory) {
    throw 'Indique uma pasta nova para a execução isolada.'
}

New-Item -ItemType Directory -Path $directory | Out-Null
foreach ($name in 'package.json', 'package-lock.json', 'firebase.json', 'authorization.test.cjs') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $directory
}
Copy-Item -LiteralPath (Join-Path $repo 'firestore.rules') -Destination $directory

$settings = @{
    CI = 'true'
    FINANCEIQ_REPO = $repo
    FIREBASE_EMULATORS_PATH = (Join-Path $directory 'emulators')
    XDG_CONFIG_HOME = (Join-Path $directory 'cli-config')
}
if ($JavaHome) {
    $javaBin = (Resolve-Path -LiteralPath (Join-Path $JavaHome 'bin')).Path
    $settings.Path = $javaBin + [System.IO.Path]::PathSeparator + $env:Path
}
$previous = @{}
Push-Location -LiteralPath $directory
try {
    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
    }
    npm ci --cache (Join-Path $directory 'npm-cache') --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw 'Falha ao preparar as dependências isoladas.' }
    node ./node_modules/firebase-tools/lib/bin/firebase.js emulators:exec --only firestore `
        --project demo-financeiq-rules --config firebase.json 'node --test authorization.test.cjs'
    if ($LASTEXITCODE -ne 0) { throw 'A validação do Firestore falhou.' }
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    Pop-Location
}
