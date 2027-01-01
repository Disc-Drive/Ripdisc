!macro customInstall
  IfSilent ripdisc_skip_dependencies
  DetailPrint "Checking and installing Ripdisc media tools..."
  ExecWait '"$INSTDIR\Ripdisc.exe" --dependency-setup' $0
  ripdisc_skip_dependencies:
!macroend
