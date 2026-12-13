# Muestras de salud de esta máquina para Orquesta (`src/main/host/health/windowsProbe.ts`). Proceso de larga vida y
# sin ventana: lee una orden por línea en stdin y contesta una línea JSON en stdout. Sin stdin (el anfitrión se cerró),
# sale. Solo lectura: contadores de rendimiento (`ReadCategory`, sin WMI), unidades fijas (.NET) y, de vez en cuando, el
# registro de DirectX y los adaptadores de red (CIM). Nunca necesita permisos de administrador.
#
# Órdenes: `s` (una muestra) y `q` (salir).
# Respuesta: `t` (ms de un reloj monótono), `tz` (décimas de kelvin de cada zona térmica), `net` (por interfaz: nombre,
# bytes recibidos y enviados acumulados, velocidad del enlace en bit/s, medio físico NDIS, nombre del adaptador, si es
# virtual: 1, 0 o -1 si no se sabe, y su descripción), `gmem` (por adaptador: memoria dedicada y compartida en uso), `gpus` (adaptadores
# de DirectX: luid, nombre, fabricante y memoria dedicada), `disks` (unidad, etiqueta, formato, total y libre) y, desde
# la segunda, `eng` (tiempo ocupado de cada motor de GPU desde la anterior, en unidades de 100 ns) y `engMs` (el tiempo
# transcurrido), y `pwr` (corriente o batería: estado de la línea, 0 batería, 1 corriente y 255 no se sabe; la carga de
# 0 a 1, y el estado de la batería, con 128 sin batería). Si algo falla, `error`.

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# `SystemInformation.PowerStatus` (GetSystemPowerStatus) sin compilar nada.
$script:hasForms = $false
try { Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop; $script:hasForms = $true } catch {}

$script:categories = @{}
$script:missing = @{}
$script:prevEngines = $null
$script:prevEnginesAt = 0
$script:gpuAdapters = @()
$script:gpuAdaptersAt = [DateTime]::MinValue
$script:netAdapters = @{}
$script:netAdaptersAt = [DateTime]::MinValue
$script:clock = [Diagnostics.Stopwatch]::StartNew()

function Read-Category([string]$name) {
  if ($script:missing.ContainsKey($name)) { return $null }
  try {
    if (-not $script:categories.ContainsKey($name)) {
      $script:categories[$name] = New-Object System.Diagnostics.PerformanceCounterCategory($name)
    }
    return $script:categories[$name].ReadCategory()
  } catch {
    $script:missing[$name] = $true
    return $null
  }
}

# Adaptadores de DirectX (HKLM\SOFTWARE\Microsoft\DirectX): el luid de los contadores, el nombre y la memoria dedicada.
function Update-GpuAdapters {
  $byLuid = @{}
  foreach ($key in Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\DirectX') {
    $p = Get-ItemProperty $key.PSPath
    if ($null -eq $p.AdapterLuid -or [string]::IsNullOrEmpty($p.Description)) { continue }
    $luid = [long]$p.AdapterLuid
    $id = '0x{0:x8}_0x{1:x8}' -f ($luid -shr 32), ($luid -band 0xffffffffL)
    $seen = [long]$p.LastSeen
    if ($byLuid.ContainsKey($id) -and $byLuid[$id][4] -ge $seen) { continue }
    $byLuid[$id] = @($id, [string]$p.Description, [long]$p.VendorId, [long]$p.DedicatedVideoMemory, $seen)
  }
  $script:gpuAdapters = @($byLuid.Values | ForEach-Object { , @($_[0], $_[1], $_[2], $_[3]) })
  $script:gpuAdaptersAt = [DateTime]::UtcNow
}

# Adaptadores de red (nombre visible y medio físico), por su descripción tal como la escriben los contadores.
function Update-NetAdapters {
  $map = @{}
  foreach ($a in Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetAdapter) {
    $key = ([string]$a.InterfaceDescription).ToLowerInvariant().Replace('(', '[').Replace(')', ']').Replace('#', '_').Replace('/', '_').Replace('\', '_')
    $virtual = -1; if ($null -ne $a.Virtual) { $virtual = [int][bool]$a.Virtual }
    $map[$key] = @([string]$a.Name, [long]$a.NdisPhysicalMedium, $virtual, [string]$a.InterfaceDescription)
  }
  $script:netAdapters = $map
  $script:netAdaptersAt = [DateTime]::UtcNow
}

function Get-Sample {
  $now = $script:clock.ElapsedMilliseconds
  $s = @{ t = $now }

  $tz = Read-Category 'Thermal Zone Information'
  if ($tz) {
    $temps = @()
    $hp = $tz['high precision temperature']
    if ($hp -and $hp.Count -gt 0) {
      foreach ($k in $hp.Keys) { $temps += [long]$hp[$k].RawValue }
    } else {
      $lp = $tz['temperature']
      if ($lp) { foreach ($k in $lp.Keys) { $temps += 10 * [long]$lp[$k].RawValue } }
    }
    $s.tz = $temps
  }

  $net = Read-Category 'Network Interface'
  if ($net) {
    $rx = $net['bytes received/sec']; $tx = $net['bytes sent/sec']; $bw = $net['current bandwidth']
    $rows = @()
    if ($rx -and $tx) {
      $stale = ([DateTime]::UtcNow - $script:netAdaptersAt).TotalMinutes -gt 5
      foreach ($k in $rx.Keys) {
        if (-not $script:netAdapters.ContainsKey($k) -and $stale) { Update-NetAdapters; $stale = $false }
      }
      foreach ($k in $rx.Keys) {
        $link = 0; if ($bw -and $bw[$k]) { $link = [long]$bw[$k].RawValue }
        $info = $script:netAdapters[$k]
        $name = ''; $medium = -1; $virtual = -1; $description = ''
        if ($info) { $name = $info[0]; $medium = $info[1]; $virtual = $info[2]; $description = $info[3] }
        $sent = 0; if ($tx[$k]) { $sent = [long]$tx[$k].RawValue }
        $rows += , @($k, [long]$rx[$k].RawValue, $sent, $link, $medium, $name, $virtual, $description)
      }
    }
    $s.net = $rows
  }

  $gm = Read-Category 'GPU Adapter Memory'
  if ($gm) {
    $ded = $gm['dedicated usage']; $sh = $gm['shared usage']
    $rows = @()
    if ($ded) {
      foreach ($k in $ded.Keys) {
        $shared = 0; if ($sh -and $sh[$k]) { $shared = [long]$sh[$k].RawValue }
        $rows += , @($k, [long]$ded[$k].RawValue, $shared)
      }
    }
    $s.gmem = $rows
    $known = @{}; foreach ($g in $script:gpuAdapters) { $known['luid_' + $g[0] + '_phys_0'] = $true }
    $stale = ([DateTime]::UtcNow - $script:gpuAdaptersAt).TotalMinutes -gt 5
    foreach ($r in $rows) { if (-not $known.ContainsKey($r[0]) -and $stale) { Update-GpuAdapters; break } }
  }
  if ($script:gpuAdaptersAt -eq [DateTime]::MinValue) { Update-GpuAdapters }
  $s.gpus = $script:gpuAdapters

  # Uso de cada motor: lo ocupado de cada proceso desde la muestra anterior (un proceso que ya no está no cuenta).
  $ge = Read-Category 'GPU Engine'
  $util = $null; if ($ge) { $util = $ge['utilization percentage'] }
  if ($util) {
    $current = @{}
    $busy = @{}
    $prev = $script:prevEngines
    foreach ($k in $util.Keys) {
      $raw = [long]$util[$k].RawValue
      if ($raw -eq 0) { continue }
      $current[$k] = $raw
      if ($null -eq $prev) { continue }
      $old = $prev[$k]; if ($null -eq $old) { $old = 0 }
      if ($raw -le $old) { continue }
      $i = $k.IndexOf('luid_'); $j = $k.IndexOf('_engtype_')
      if ($i -lt 0 -or $j -lt $i) { continue }
      $id = $k.Substring($i + 5, $j - $i - 5)
      $busy[$id] = [long]$busy[$id] + ($raw - $old)
    }
    if ($null -ne $prev) { $s.eng = $busy; $s.engMs = $now - $script:prevEnginesAt }
    $script:prevEngines = $current
    $script:prevEnginesAt = $now
  }

  $disks = @()
  foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
    try {
      if ($d.DriveType -ne [System.IO.DriveType]::Fixed -or -not $d.IsReady) { continue }
      $disks += , @($d.Name, [string]$d.VolumeLabel, [string]$d.DriveFormat, [long]$d.TotalSize, [long]$d.AvailableFreeSpace)
    } catch {}
  }
  $s.disks = $disks

  if ($script:hasForms) {
    try {
      $ps = [System.Windows.Forms.SystemInformation]::PowerStatus
      $s.pwr = @([int]$ps.PowerLineStatus, [double]$ps.BatteryLifePercent, [int]$ps.BatteryChargeStatus)
    } catch {}
  }
  return $s
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq 'q') { break }
  try {
    $out = Get-Sample
  } catch {
    $out = @{ error = [string]$_.Exception.Message }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 5 $out))
  [Console]::Out.Flush()
}
