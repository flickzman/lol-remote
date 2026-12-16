@echo off
:: Allows phones on your home network to reach LoL Remote (TCP 8742, Private networks only).
:: Run once. Asks for admin rights.
net session >nul 2>nul
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -Command ^
  "if (-not (Get-NetFirewallRule -DisplayName 'LoL Remote' -ErrorAction SilentlyContinue)) {" ^
  "  New-NetFirewallRule -DisplayName 'LoL Remote' -Direction Inbound -Protocol TCP -LocalPort 8742 -Action Allow -Profile Private | Out-Null; 'Firewall rule added.' } else { 'Firewall rule already exists.' };" ^
  "$p = Get-NetConnectionProfile; foreach ($n in $p) { '{0}: {1}' -f $n.Name, $n.NetworkCategory };" ^
  "if ($p.NetworkCategory -contains 'Public') { ''; 'Your network is set to Public, so phones still cannot connect.'; 'If this is your home Wi-Fi: Settings > Network & internet > Wi-Fi > (your network) > Private network.' }"
pause
