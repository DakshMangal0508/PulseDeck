!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="PulseDeck Phone API" dir=in action=allow protocol=TCP localport=8002 remoteip=localsubnet profile=any program="$INSTDIR\backend\PulseDeckHost.exe"'
  Pop $0
  StrCmp $0 "0" PulseDeckFirewallTcpDone
  MessageBox MB_ICONEXCLAMATION|MB_OK "PulseDeck could not add its local-network rule to Windows Firewall. Ask an administrator to allow PulseDeck Phone API (TCP 8002) and PulseDeck discovery (UDP 5353) from the local subnet."
PulseDeckFirewallTcpDone:
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="PulseDeck Discovery" dir=in action=allow protocol=UDP localport=5353 remoteip=localsubnet profile=any program="$INSTDIR\backend\PulseDeckHost.exe"'
  Pop $1
  StrCmp $1 "0" PulseDeckFirewallMdnsDone
  MessageBox MB_ICONEXCLAMATION|MB_OK "PulseDeck discovery could not be added to Windows Firewall. QR pairing can still work if TCP 8002 is allowed from the local subnet."
PulseDeckFirewallMdnsDone:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="PulseDeck Phone API"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="PulseDeck Discovery"'
  Pop $0
!macroend
