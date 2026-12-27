# Activates (registers) a verified WhatsApp number for the Cloud API.
# Asks for a 6-digit PIN without showing it. The PIN is sent only to Meta and never saved.
# Usage (from backend/): .\scripts\activate-whatsapp-number.ps1 -PhoneNumberId <id>
param([Parameter(Mandatory = $true)][string]$PhoneNumberId)
$line = Get-Content "$PSScriptRoot\..\.env" | Where-Object { $_ -match '^\s*WHATSAPP_ACCESS_TOKEN\s*=' } | Select-Object -First 1
$token = ($line -replace '^\s*WHATSAPP_ACCESS_TOKEN\s*=\s*', '').Trim().Trim('"')
$headers = @{ Authorization = "Bearer $token" }
$url = "https://graph.facebook.com/v21.0/$PhoneNumberId"
try {
  $n = Invoke-RestMethod "$url`?fields=display_phone_number,verified_name,status" -Headers $headers
  Write-Host "Number: $($n.display_phone_number) ($($n.verified_name)), status: $($n.status)"
  $secure = Read-Host "Choose a 6-digit PIN and write it down" -AsSecureString
  $pin = [System.Net.NetworkCredential]::new('', $secure).Password
  if ($pin -notmatch '^\d{6}$') { Write-Host "The PIN must be exactly 6 digits. Nothing was sent."; exit 1 }
  $body = @{ messaging_product = 'whatsapp'; pin = $pin } | ConvertTo-Json
  $null = Invoke-RestMethod "$url/register" -Method Post -Headers $headers -ContentType 'application/json' -Body $body
  $n = Invoke-RestMethod "$url`?fields=status" -Headers $headers
  Write-Host "Activated. Status: $($n.status)"
} catch {
  Write-Host "Meta returned an error: $($_.ErrorDetails.Message) $($_.Exception.Message)"
  exit 1
}
