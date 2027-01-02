$ErrorActionPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$name='DeepSeek Harness.exe'
function Find-Harness([string]$file,[string]$source) {
 if(!$file -or !(Test-Path -LiteralPath $file -PathType Leaf)){return}
 $item=Get-Item -LiteralPath $file
 if($item.Name -ne $name -or $item.VersionInfo.ProductName -ne 'DeepSeek Harness'){return}
 if(!(Test-Path -LiteralPath (Join-Path $item.DirectoryName 'resources\app.asar'))){return}
 [PSCustomObject]@{path=$item.FullName;version=$item.VersionInfo.ProductVersion;source=$source}|ConvertTo-Json -Compress
 exit 0
}
if($env:DSF_PICK){Find-Harness $env:DSF_PICK 'manual';exit 1}
foreach($p in Get-Process 'DeepSeek Harness'){Find-Harness $p.Path 'running'}
Find-Harness $env:DSF_CACHE 'cache'
foreach($reg in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'){
 foreach($entry in Get-ItemProperty $reg|Where-Object {$_.DisplayName -like 'DeepSeek Harness*'}){
  if($entry.InstallLocation){Find-Harness (Join-Path $entry.InstallLocation.Trim('"') $name) 'registry'}
  if($entry.DisplayIcon){Find-Harness (($entry.DisplayIcon -replace ',\d+$','').Trim('"')) 'registry'}
 }
}
$sh=New-Object -ComObject WScript.Shell
foreach($root in 'Programs','CommonPrograms','DesktopDirectory','CommonDesktopDirectory'){
 foreach($lnk in Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($root)) -Filter '*DeepSeek*Harness*.lnk' -Recurse){
  Find-Harness ($sh.CreateShortcut($lnk.FullName).TargetPath) 'shortcut'
 }
}
$cli=Get-Command dsh.cmd -CommandType Application|Select-Object -First 1
if($cli){$d=(Get-Item $cli.Source).Directory;while($d){Find-Harness (Join-Path $d.FullName $name) 'cli';$d=$d.Parent}}
$roots=@($env:LOCALAPPDATA,"$env:LOCALAPPDATA\Programs",$env:ProgramFiles)
foreach($drive in [IO.DriveInfo]::GetDrives()|Where-Object {$_.DriveType -eq 'Fixed'}){
 foreach($part in '','Program Files','Program Files (x86)','Software','Apps'){$roots+=Join-Path $drive.RootDirectory.FullName $part}
}
foreach($r in $roots){foreach($n in 'DeepSeek Harness','DeepSeek_harness','DeepSeek-Harness','@deepseek-ai\dsh-desktop'){Find-Harness (Join-Path $r "$n\$name") 'directory'}}
exit 1
