$WshShell = New-Object -ComObject WScript.Shell
$desktop = [System.Environment]::GetFolderPath('Desktop')
$appDir = "c:\Users\user\Documents\webb site iptv\waveproplayer\desktop_app"
$ico = "$appDir\wavepro_app.ico"
$vbs = "$appDir\Launch_WavePro_Player.vbs"

# 1. Desktop shortcut for WavePro Player
$s = $WshShell.CreateShortcut("$desktop\WavePro Player.lnk")
$s.TargetPath = "wscript.exe"
$s.Arguments = "`"$vbs`""
$s.WorkingDirectory = $appDir
$s.IconLocation = "$ico,0"
$s.Description = "WavePro Player — Dedicated IPTV Player Application"
$s.Save()

Write-Output "SUCCESS: Created desktop shortcut at $desktop\WavePro Player.lnk"
