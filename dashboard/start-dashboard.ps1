# Starts the Apps Dashboard in the background (no window); the dashboard then starts every app.
# Run at Windows login by the scheduled task "fourdm Apps Dashboard". Safe to run by hand too:
# if the dashboard is already up it just exits ("Port 4700 in use").
$node = (Get-Command node -ErrorAction Stop).Source
$log  = Join-Path $PSScriptRoot 'data\dashboard.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
Start-Process -FilePath $node -ArgumentList "`"$PSScriptRoot\server.js`"" -WorkingDirectory (Split-Path $PSScriptRoot) `
  -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
