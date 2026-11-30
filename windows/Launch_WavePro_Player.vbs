Set WshShell = CreateObject("WScript.Shell")
appDir = "c:\Users\user\Documents\webb site iptv\waveproplayer\desktop_app"
pythonBin = "C:\Users\user\AppData\Local\Programs\Python\Python312\pythonw.exe"
serverScript = appDir & "\server.py"

WshShell.CurrentDirectory = appDir
WshShell.Run """" & pythonBin & """ """ & serverScript & """", 0, False
