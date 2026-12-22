# Make "WorldSim" shortcuts on the desktop and in the Start menu that run Start WorldSim.bat.
# Run: powershell -ExecutionPolicy Bypass -File tools\shortcut.ps1
$root = Split-Path -Parent $PSScriptRoot
$bat = Join-Path $root 'Start WorldSim.bat'
$shell = New-Object -ComObject WScript.Shell
$places = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($dir in $places) {
  $lnk = $shell.CreateShortcut((Join-Path $dir 'WorldSim.lnk'))
  $lnk.TargetPath = $bat
  $lnk.WorkingDirectory = $root
  $lnk.WindowStyle = 7  # start minimised: only the app window shows
  $lnk.Description = 'WorldSim: heat, deformation and air flow simulator'
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) { $lnk.IconLocation = "$edge,0" }
  $lnk.Save()
  Write-Output "Shortcut: $(Join-Path $dir 'WorldSim.lnk')"
}
