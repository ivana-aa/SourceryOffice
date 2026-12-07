param([string]$ProjectRoot=(Split-Path -Parent $PSScriptRoot),[string]$ReportPath)
$ErrorActionPreference='Stop'
$assembly=[Reflection.Assembly]::LoadFile((Join-Path $ProjectRoot 'SourceryOffice.exe'))
$flags=[Reflection.BindingFlags]'NonPublic,Static'
$quote=$assembly.GetType('SourceryOfficeLauncher').GetMethod('Quote',$flags)
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class SourceryArgvProbe { [DllImport("shell32.dll",SetLastError=true)] public static extern IntPtr CommandLineToArgvW([MarshalAs(UnmanagedType.LPWStr)] string text,out int count); [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr pointer); }'
$values=@('D:\folder with spaces\file & (1).docx',('D:\'+[char]0x4e2d+[char]0x6587+'\file.docx'),'D:\ends-with-slash\','D:\back\slash\and"quote.docx','simple.docx')
foreach($value in $values){
  $quoted=$quote.Invoke($null,@($value));$count=0
  $argv=[SourceryArgvProbe]::CommandLineToArgvW(('launcher.exe '+$quoted),[ref]$count)
  try {
    if($count -ne 2){throw 'Unexpected parsed argument count'}
    $actual=[Runtime.InteropServices.Marshal]::PtrToStringUni([Runtime.InteropServices.Marshal]::ReadIntPtr($argv,[IntPtr]::Size))
    if($actual -cne $value){throw 'Windows launcher argument roundtrip mismatch'}
  }finally{[void][SourceryArgvProbe]::LocalFree($argv)}
}
$report=@{Ok=$true;ArgumentCases=$values.Count;Runtime='Windows CommandLineToArgvW';Product=[Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $ProjectRoot 'SourceryOffice.exe')).ProductName}
if($ReportPath){$report | ConvertTo-Json | Set-Content -LiteralPath $ReportPath -Encoding UTF8}
$report | ConvertTo-Json
