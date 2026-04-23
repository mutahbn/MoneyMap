param(
  [string]$FirebaseAppId = $env:FIREBASE_APP_ID,
  [string]$ApkPath = $env:APK_PATH,
  [string]$Groups = $env:FIREBASE_GROUPS,
  [string]$ReleaseNotes = $env:RELEASE_NOTES
)

$ErrorActionPreference = "Stop"

function Show-Usage {
  Write-Host ""
  Write-Host "Firebase App Distribution: upload an APK to testers."
  Write-Host ""
  Write-Host "Option A - set env vars, then run npm again:"
  Write-Host '  $env:FIREBASE_APP_ID = "1:1234567890:android:abcdef..."'
  Write-Host '  $env:APK_PATH        = "E:\path\to\app.apk"'
  Write-Host '  $env:FIREBASE_GROUPS = "internal-testers"   # optional'
  Write-Host '  $env:RELEASE_NOTES   = "Build notes"       # optional'
  Write-Host "  npm run firebase:distribute:apk"
  Write-Host ""
  Write-Host "Option B - pass parameters after -- :"
  Write-Host '  npm run firebase:distribute:apk -- -FirebaseAppId "1:..." -ApkPath "E:\...\app.apk"'
  Write-Host ""
  Write-Host "Where FIREBASE_APP_ID comes from:"
  Write-Host "  Firebase Console - Project settings - Your apps - Android app - App ID"
  Write-Host ""
}

if (-not $FirebaseAppId) {
  Write-Host "ERROR: Missing Firebase Android App ID." -ForegroundColor Red
  Show-Usage
  exit 1
}

if (-not $ApkPath) {
  Write-Host "ERROR: Missing path to the APK file." -ForegroundColor Red
  Show-Usage
  exit 1
}

if (-not (Test-Path -LiteralPath $ApkPath)) {
  Write-Host "ERROR: APK file not found: $ApkPath" -ForegroundColor Red
  exit 1
}

if (-not $Groups) { $Groups = "internal-testers" }
if (-not $ReleaseNotes) { $ReleaseNotes = "MoneyMap internal build" }

Write-Host "Uploading to Firebase App Distribution..."
Write-Host "  App:    $FirebaseAppId"
Write-Host "  APK:    $ApkPath"
Write-Host "  Groups: $Groups"

npx firebase-tools appdistribution:distribute "$ApkPath" `
  --app "$FirebaseAppId" `
  --groups "$Groups" `
  --release-notes "$ReleaseNotes"

Write-Host "Done." -ForegroundColor Green
