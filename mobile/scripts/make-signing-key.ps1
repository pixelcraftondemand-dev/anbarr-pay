# Makes the key that signs the Android app, once, OUTSIDE the project folder, and writes its
# public fingerprint into the website so links and fingerprint unlock work in the app.
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:USERPROFILE 'AnbarrPay-signing'
$key = Join-Path $folder 'anbarrpay-upload.jks'
$settings = Join-Path $folder 'signing.properties'
$links = Join-Path $PSScriptRoot '..\..\public\.well-known\assetlinks.json'
$keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { 'keytool' }

if (Test-Path $key) {
    if (-not (Test-Path $settings)) { throw "Found $key but not signing.properties. Restore it from your backup." }
    $password = ((Get-Content $settings) -match '^storePassword=')[0].Split('=', 2)[1]
} else {
    New-Item -ItemType Directory -Force $folder | Out-Null
    $bytes = New-Object byte[] 24
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($bytes)
    $password = -join ($bytes | ForEach-Object { $_.ToString('x2') })
}

$env:ANBARR_KEY_PASSWORD = $password
try {
    if (-not (Test-Path $key)) {
        & $keytool -genkeypair -keystore $key -storetype PKCS12 -alias upload -keyalg RSA -keysize 4096 -validity 10950 `
            -dname 'CN=Anbarr Pay, L=Freetown, C=SL' -storepass:env ANBARR_KEY_PASSWORD
        if ($LASTEXITCODE -ne 0) { throw 'The key could not be made.' }
        $lines = "storeFile=anbarrpay-upload.jks", "storePassword=$password", "keyAlias=upload", "keyPassword=$password"
        [IO.File]::WriteAllLines($settings, $lines)
    }
    $details = & $keytool -list -v -keystore $key -alias upload -storepass:env ANBARR_KEY_PASSWORD
} finally {
    Remove-Item Env:ANBARR_KEY_PASSWORD
}

$print = ([regex]'SHA256:\s*([0-9A-F:]{95})').Match(($details -join "`n")).Groups[1].Value
if (-not $print) { throw 'The key fingerprint could not be read.' }

# Keep fingerprints already listed, such as Google Play's own, and add this one.
$prints = @($print)
if (Test-Path $links) {
    $prints += ([regex]'[0-9A-F]{2}(:[0-9A-F]{2}){31}').Matches((Get-Content $links -Raw)) | ForEach-Object { $_.Value }
}
$list = ($prints | Select-Object -Unique | ForEach-Object { "        `"$_`"" }) -join ",`n"
$json = @"
[
  {
    "relation": [
      "delegate_permission/common.handle_all_urls",
      "delegate_permission/common.get_login_creds"
    ],
    "target": {
      "namespace": "android_app",
      "package_name": "com.anbarrpay.app",
      "sha256_cert_fingerprints": [
$list
      ]
    }
  }
]
"@
New-Item -ItemType Directory -Force (Split-Path $links) | Out-Null
[IO.File]::WriteAllText([IO.Path]::GetFullPath($links), $json.Replace("`r`n", "`n") + "`n")

Write-Host "Key folder: $folder"
Write-Host "Public fingerprint: $print"
Write-Host "Back up the whole key folder now: one copy on a USB stick, one in your private online storage."
