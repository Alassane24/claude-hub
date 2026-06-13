' Open Claude Hub: make sure the server is running (start it hidden if not),
' then open the hub in a clean Chrome app window (falls back to the default
' browser if Chrome isn't found). The desktop shortcut points here.
Option Explicit
Const URL = "http://127.0.0.1:4193"
Const PROJ = "A:\Cowork\Projects\claude-hub"
Dim sh: Set sh = CreateObject("WScript.Shell")
Dim fso: Set fso = CreateObject("Scripting.FileSystemObject")

Function ServerUp()
  On Error Resume Next
  Dim h: Set h = CreateObject("WinHttp.WinHttpRequest.5.1")
  h.SetTimeouts 500, 500, 800, 800
  h.Open "GET", URL & "/api/health", False
  h.Send
  ' Token-gated, so an unauthenticated ping returns 401 when up, errors when down.
  ServerUp = (Err.Number = 0 And (h.Status = 200 Or h.Status = 401))
  On Error GoTo 0
End Function

If Not ServerUp() Then
  sh.CurrentDirectory = PROJ
  sh.Run "cmd /c npm start > data\hub.log 2>&1", 0, False
  Dim i
  For i = 1 To 24            ' wait up to ~12s for it to come up
    WScript.Sleep 500
    If ServerUp() Then Exit For
  Next
End If

' Prefer a Chrome app window (no browser chrome); else the default browser.
Dim chrome, candidates, c
chrome = ""
candidates = Array( _
  sh.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe"), _
  sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"), _
  sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"))
For Each c In candidates
  If fso.FileExists(c) Then chrome = c : Exit For
Next

If chrome <> "" Then
  sh.Run """" & chrome & """ --app=" & URL, 1, False
Else
  sh.Run URL, 1, False
End If
