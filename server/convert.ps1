# ASCII only. Converts a document with the office programs installed on this PC.
# Usage: convert.ps1 -Kind hwp|word|excel|ppt -In <path> -Out <path> -Format pdf|xlsx|hwpx [-Extra <path> -ExtraFormat hwpx|pdf]
param([string]$Kind, [string]$In, [string]$Out, [string]$Format = 'pdf', [string]$Extra = '', [string]$ExtraFormat = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Convert-WithHancom {
  $before = @(Get-Process -Name Hwp -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $hwp = New-Object -ComObject 'HWPFrame.HwpObject'
  $new = @(Get-Process -Name Hwp -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
  foreach ($id in $new) { Write-Output "PID $id" }
  try {
    try { $hwp.XHwpWindows.Item(0).Visible = $false } catch {}
    $key = 'Registry::HKEY_CURRENT_USER\Software\HNC\HwpAutomation\Modules'
    if (Test-Path -LiteralPath $key) {
      $item = Get-ItemProperty -LiteralPath $key
      foreach ($p in $item.PSObject.Properties) {
        if ($p.Name -notlike 'PS*' -and $p.Value -is [string]) {
          if ($hwp.RegisterModule('FilePathCheckDLL', $p.Name)) { break }
        }
      }
    }
    # an empty format lets Hancom detect HWP / HWPX / DOCX by itself
    if (-not $hwp.Open($In, '', 'forceopen:true;suspendpassword:true;lock:false;')) { throw 'open failed' }
    $fmt = $Format.ToUpper()
    if (-not $hwp.SaveAs($Out, $fmt, '')) { throw 'save failed' }
    if ($Extra -ne '') {
      try { [void]$hwp.SaveAs($Extra, $ExtraFormat.ToUpper(), '') } catch { Write-Output ("extra failed " + $_.Exception.Message) }
    }
  } finally {
    try { $hwp.Clear(1) } catch {}
    try { $hwp.Quit() } catch {}
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($hwp)
  }
}

function Convert-WithWord {
  $word = New-Object -ComObject Word.Application
  try {
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3
    $doc = $word.Documents.Open($In, $false, $true, $false)
    if ($Format -eq 'pdf') { $doc.ExportAsFixedFormat($Out, 17) } else { $doc.SaveAs2($Out, 16) }
    $doc.Close([ref]0)
  } finally {
    try { $word.Quit([ref]0) } catch {}
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($word)
  }
}

function Convert-WithExcel {
  $xl = New-Object -ComObject Excel.Application
  try {
    $xl.Visible = $false
    $xl.DisplayAlerts = $false
    $xl.AutomationSecurity = 3
    $wb = $xl.Workbooks.Open($In, 0, $true)
    if ($Format -eq 'pdf') { $wb.ExportAsFixedFormat(0, $Out) } else { $wb.SaveAs($Out, 51) }
    $wb.Close($false)
  } finally {
    try { $xl.Quit() } catch {}
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl)
  }
}

function Convert-WithPowerPoint {
  $pp = New-Object -ComObject PowerPoint.Application
  try {
    try { $pp.DisplayAlerts = 1 } catch {}
    # ReadOnly, Untitled = false, WithWindow = false
    $pres = $pp.Presentations.Open($In, -1, 0, 0)
    if ($Format -eq 'pdf') { $pres.SaveAs($Out, 32) } else { $pres.SaveAs($Out, 24) }
    $pres.Close()
  } finally {
    try { $pp.Quit() } catch {}
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($pp)
  }
}

try {
  switch ($Kind) {
    'hwp' { Convert-WithHancom }
    'word' { Convert-WithWord }
    'excel' { Convert-WithExcel }
    'ppt' { Convert-WithPowerPoint }
    default { throw "unknown kind $Kind" }
  }
  if (-not (Test-Path -LiteralPath $Out)) { throw 'no output file' }
  Write-Output 'OK'
  exit 0
} catch {
  Write-Output ("ERR " + $_.Exception.Message)
  exit 1
}
