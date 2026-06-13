' Auto-start Claude Hub (hidden) at logon. Mirrors the SPACESTATION Control
' Center launcher pattern. Copy this file into shell:startup to enable; delete
' that copy to undo. Idempotent: if the hub is already serving on :4193 it does
' nothing, so a manual `npm start` and the autostart never collide.
' Logs to data\hub.log inside the repo.
Option Explicit

Const PROJ = "A:\Cowork\Projects\claude-hub"
Dim PING: PING = "http://localhost:4193/api/health"
Dim sh: Set sh = CreateObject("WScript.Shell")

Function ServerUp()
  On Error Resume Next
  Dim h: Set h = CreateObject("WinHttp.WinHttpRequest.5.1")
  h.SetTimeouts 500, 500, 800, 800
  h.Open "GET", PING, False
  h.Send
  ' Every route is token-gated, so an UNauthenticated ping returns 401 when the
  ' hub is up and a connection error (Err.Number <> 0) when it is down. Treat any
  ' HTTP response (200 or 401) as "already running".
  ServerUp = (Err.Number = 0 And (h.Status = 200 Or h.Status = 401))
  On Error GoTo 0
End Function

If Not ServerUp() Then
  sh.CurrentDirectory = PROJ
  sh.Run "cmd /c npm start > data\hub.log 2>&1", 0, False
End If
