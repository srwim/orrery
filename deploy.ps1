# Orrery deploy (first time or update). Run from this folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\deploy.ps1
# Safe to run again: each step skips what is already done.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$W = 'wrangler@4.150.0'
function Run([string]$what, [scriptblock]$cmd) {
  Write-Host "`n== $what" -ForegroundColor Cyan
  & $cmd
  if ($LASTEXITCODE -ne 0) { Write-Host "Stopped at: $what" -ForegroundColor Red; exit 1 }
}

Run 'Checking Node.js' { node -v }
if ((npx -y $W whoami 2>&1 | Out-String) -match 'not authenticated') { Run 'Signing in to Cloudflare (a browser window opens)' { npx -y $W login } }
Run 'Cloudflare account' { npx -y $W whoami }

# Database, in the US jurisdiction to match the privacy policy and DPA.
$list = npx -y $W d1 list --json | Out-String | ConvertFrom-Json
$db = $list | Where-Object { $_.name -eq 'orrery' }
if (-not $db) {
  Run 'Creating the D1 database (US jurisdiction)' { npx -y $W d1 create orrery --jurisdiction us }
  $db = (npx -y $W d1 list --json | Out-String | ConvertFrom-Json) | Where-Object { $_.name -eq 'orrery' }
}
if (-not $db.uuid) { Write-Host 'Could not find the orrery database after creating it.' -ForegroundColor Red; exit 1 }
Write-Host "Database id: $($db.uuid)"
(Get-Content wrangler.toml) -replace 'REPLACE_WITH_D1_DATABASE_ID', $db.uuid | Set-Content wrangler.toml
if (-not (Select-String -Path wrangler.toml -Pattern $db.uuid -Quiet)) { Write-Host 'wrangler.toml has a different database id; check it before going on.' -ForegroundColor Red; exit 1 }

$tables = npx -y $W d1 execute orrery --remote --json --command "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'businesses'" | Out-String | ConvertFrom-Json
if ($tables[0].results[0].n -eq 0) {
  Run 'Creating tables' { npx -y $W d1 execute orrery --remote --yes --file=schema.sql }
  Run 'Adding the Studio Sol showcase' { npx -y $W d1 execute orrery --remote --yes --file=migrations/showcase-studio-sol.sql }
} else {
  Write-Host 'Tables already exist; bringing them up to date.'
  # Each migration runs only if the column it adds is missing, so this is safe on any database.
  function Has([string]$table, [string]$col) {
    $r = npx -y $W d1 execute orrery --remote --json --command "SELECT COUNT(*) AS n FROM pragma_table_info('$table') WHERE name = '$col'" | Out-String | ConvertFrom-Json
    return $r[0].results[0].n -gt 0
  }
  if (-not (Has 'businesses' 'mail_url')) { Run 'Migration 0007 (business email)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0007-business-mail.sql } }
  if (-not (Has 'staff' 'kind')) { Run 'Migration 0008 (resources, locations, nights, holds)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0008-open-time.sql } }
  if (-not (Has 'businesses' 'categories')) { Run 'Migration 0009 (packs, waitlists, tabs, branding)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0009-packs-waitlists.sql } }
  if (-not (Has 'bookings' 'member_id')) { Run 'Migration 0010 (memberships)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0010-memberships.sql } }
  if (-not (Has 'businesses' 'stripe_tax')) { Run 'Migration 0011 (orders)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0011-orders.sql } }
  if (-not (Has 'businesses' 'setup_step')) { Run 'Migration 0012 (setup guide)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/0012-setup-guide.sql } }
}
Run 'Loading the industry showcases (courts, courier, camp, cabin, e-bikes, yoga, cleaning, massage, Willow Wellness with memberships, Kestrel Analytical with orders)' { npx -y $W d1 execute orrery --remote --yes --file=migrations/showcase-industries.sql }

# Storage for result files on orders.
if (-not ((npx -y $W r2 bucket list 2>&1 | Out-String) -match 'orrery-files')) { Run 'Creating the result file storage (R2)' { npx -y $W r2 bucket create orrery-files } }

Run 'Deploying the worker' { npx -y $W deploy }

# Secrets. SIGNING_KEY is generated here and never shown.
$names = (npx -y $W secret list --format json | Out-String | ConvertFrom-Json).name
if ($names -notcontains 'SIGNING_KEY') {
  $bytes = New-Object byte[] 48
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  Run 'Setting SIGNING_KEY' { [Convert]::ToBase64String($bytes) | npx -y $W secret put SIGNING_KEY }
}
$sf = @('orrery-secrets.json', 'orrery-secrets.txt') | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($sf) {
  try { Get-Content $sf -Raw | ConvertFrom-Json | Out-Null } catch { Write-Host "$sf is not valid JSON; fix it and run again. Nothing was loaded." -ForegroundColor Red; exit 1 }
  Copy-Item $sf orrery-secrets.json -Force
  Run "Loading secrets from $sf" { npx -y $W secret bulk orrery-secrets.json }
  Remove-Item orrery-secrets.json, $sf -ErrorAction SilentlyContinue
  Write-Host "$sf deleted."
} else { Write-Host 'No orrery-secrets.json here; add the rest later with: npx wrangler secret put NAME (STRIPE_SECRET_KEY, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, WP_MAIL_SECRET)' -ForegroundColor Yellow }
$have = (npx -y $W secret list --format json | Out-String | ConvertFrom-Json).name
$missing = @('STRIPE_SECRET_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'WP_MAIL_SECRET') | Where-Object { $have -notcontains $_ }
if ($missing) { Write-Host "Still missing: $($missing -join ', ')" -ForegroundColor Yellow } else { Write-Host 'All secrets set.' -ForegroundColor Green }

# The commit this folder holds (release zips carry it in src/version.js), checked against what the live site reports.
$commit = if ((Get-Content src/version.js -Raw) -match "BAKED = '([0-9a-f]{7,40})'") { $Matches[1] } else { '' }
Write-Host "`n== Checking the live version"
try {
  $live = $null
  foreach ($i in 1..6) { $live = Invoke-RestMethod "https://orrery.arok.ai/version"; if (-not $commit -or $live.commit -eq $commit) { break }; Start-Sleep -Seconds 5 }
  if ($commit -and $live.commit -ne $commit) { Write-Host "Live is still $($live.commit); this folder is $commit. Wait a minute and open https://orrery.arok.ai/version; if it has not changed, run this script again." -ForegroundColor Yellow }
  else { Write-Host "Live: Orrery $($live.version) ($($live.commit)). To undo this deploy: npx wrangler rollback" -ForegroundColor Green }
} catch { Write-Host "Could not read https://orrery.arok.ai/version ($($_.Exception.Message))." -ForegroundColor Yellow }

Write-Host "`n== Checking the live widget"
try {
  foreach ($slug in 'studio-sol', 'willow') {
    $cfg = Invoke-RestMethod "https://orrery.arok.ai/v1/$slug/config"
    Write-Host "Live: $($cfg.name), showcase=$($cfg.demo), ready=$($cfg.ready)" -ForegroundColor Green
  }
} catch { Write-Host "Not answering yet ($($_.Exception.Message)). A new custom domain can take a few minutes." -ForegroundColor Yellow }
