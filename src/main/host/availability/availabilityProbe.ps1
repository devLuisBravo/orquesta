# Disponibilidad de esta máquina para Orquesta (`src/main/host/availability/probe.ts`): una lectura, una línea JSON por
# stdout y sale. Solo lectura y sin permisos de administrador. Sin depender del idioma del sistema: registro, COM de
# Windows Update, eventos por id y sus datos por posición, y la propiedad del Shell de BitLocker. Nunca lee contraseñas,
# credenciales ni tokens, ni manda el nombre del equipo ni el del usuario.
#
# Respuesta:
# - `reboot`: [RebootRequired del COM de Windows Update (1, 0 o -1 si no se pudo), clave `RebootRequired` de Windows
#   Update (1/0), clave `RebootPending` de CBS (1/0)]. `PendingFileRenameOperations` no se mira: da falsos positivos.
# - `hours`: [inicio, fin] de las horas activas, o null.
# - `arso`: [DisableAutomaticRestartSignOn de la directiva, OptOut de UserARSO de este usuario]; -1 si no están.
# - `bitlocker`: System.Volume.BitLockerProtection de la unidad del sistema; -1 si no se sabe.
# - `run`: [está el valor en la clave Run (1/0), primer byte de StartupApproved (-1 si no está)].
# - `pwr`: [estado de la línea (0 batería, 1 corriente, 255 no se sabe), carga de 0 a 1, estado de la batería (128:
#   sin batería)], o null.
# - `ev`: eventos del registro del sistema, cada uno [tipo, ms desde 1970, dato]:
#   `b` arranque (Kernel-General 12) · `r` reinicio o apagado pedido (User32 1074; el programa, sin ruta ni equipo) ·
#   `u` apagado inesperado (Kernel-Power 41, EventLog 6008) · `l` y `o` inicio y cierre de sesión de este usuario
#   (Winlogon 7001 y 7002) · `s` y `w` entrada y salida de la espera moderna (Kernel-Power 506 con su motivo, 507) ·
#   `p` último cambio de corriente a batería o al revés (Kernel-Power 105: 1 corriente, 0 batería).

param([int]$BootDays = 30, [int]$StandbyDays = 7)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# Nombre del valor de la clave Run (`WINDOWS_RUN_NAME` de `src/main/host/autostart/windows.ts`).
$runName = 'Orquesta (anfitrión)'

$out = @{}
$events = New-Object System.Collections.ArrayList

function Add-Event([string]$kind, [DateTime]$time, $data) {
  [void]$events.Add(@($kind, ([DateTimeOffset]$time).ToUnixTimeMilliseconds(), $data))
}

function Get-RegistryValue([string]$path, [string]$name) {
  try { return (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name } catch { return $null }
}

function Get-IntOr([object]$value, [int]$fallback) {
  if ($null -eq $value) { return $fallback }
  try { return [int]$value } catch { return $fallback }
}

$sid = $null
try { $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value } catch {}

# Reinicio pendiente.
$com = -1
try { $com = [int][bool](New-Object -ComObject Microsoft.Update.SystemInfo).RebootRequired } catch {}
$wu = [int](Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
$cbs = [int](Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
$out.reboot = @($com, $wu, $cbs)

# Horas activas de Windows Update.
$ux = 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
$start = Get-RegistryValue $ux 'ActiveHoursStart'
$end = Get-RegistryValue $ux 'ActiveHoursEnd'
if ($null -ne $start -and $null -ne $end) { $out.hours = @([int]$start, [int]$end) } else { $out.hours = $null }

# ARSO: la directiva y la elección del usuario («Usar mi información de inicio de sesión…»).
$policy = Get-IntOr (Get-RegistryValue 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' 'DisableAutomaticRestartSignOn') -1
$optOut = -1
if ($sid) { $optOut = Get-IntOr (Get-RegistryValue "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\UserARSO\$sid" 'OptOut') -1 }
$out.arso = @($policy, $optOut)

# BitLocker de la unidad del sistema, sin `manage-bde` (pide administrador).
$bitlocker = -1
try {
  $drive = $env:SystemDrive; if (-not $drive) { $drive = 'C:' }
  $value = (New-Object -ComObject Shell.Application).NameSpace("$drive\").Self.ExtendedProperty('System.Volume.BitLockerProtection')
  if ($null -ne $value) { $bitlocker = [int]$value }
} catch {}
$out.bitlocker = $bitlocker

# Arranque con el sistema: el valor de la clave Run y si está activado en «Aplicaciones de arranque».
$run = [int]($null -ne (Get-RegistryValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' $runName))
$approved = -1
$bytes = Get-RegistryValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run' $runName
if ($bytes -is [byte[]] -and $bytes.Length -gt 0) { $approved = [int]$bytes[0] }
$out.run = @($run, $approved)

# Corriente o batería.
$out.pwr = $null
try {
  Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
  $ps = [System.Windows.Forms.SystemInformation]::PowerStatus
  $out.pwr = @([int]$ps.PowerLineStatus, [double]$ps.BatteryLifePercent, [int]$ps.BatteryChargeStatus)
} catch {}

# Arranques, apagados y sesiones. Se filtra por id y, aquí, por proveedor (otros proveedores usan los mismos ids).
try {
  $filter = @{ LogName = 'System'; Id = @(12, 41, 1074, 6008, 7001, 7002); StartTime = (Get-Date).AddDays(-$BootDays) }
  foreach ($e in Get-WinEvent -FilterHashtable $filter -MaxEvents 3000 -ErrorAction Stop) {
    $provider = $e.ProviderName
    switch ($e.Id) {
      12 { if ($provider -eq 'Microsoft-Windows-Kernel-General') { Add-Event 'b' $e.TimeCreated $null } }
      41 { if ($provider -eq 'Microsoft-Windows-Kernel-Power') { Add-Event 'u' $e.TimeCreated $null } }
      6008 { if ($provider -eq 'EventLog') { Add-Event 'u' $e.TimeCreated $null } }
      1074 {
        if ($provider -eq 'User32') {
          # «C:\WINDOWS\system32\MoUsoCoreWorker.exe (EQUIPO)»: solo el nombre del programa.
          $program = $null
          try { $program = [IO.Path]::GetFileName(([string]$e.Properties[0].Value -split ' \(')[0]) } catch {}
          Add-Event 'r' $e.TimeCreated $program
        }
      }
      7001 { if ($provider -eq 'Microsoft-Windows-Winlogon' -and $sid -and [string]$e.Properties[1].Value -eq $sid) { Add-Event 'l' $e.TimeCreated $null } }
      7002 { if ($provider -eq 'Microsoft-Windows-Winlogon' -and $sid -and [string]$e.Properties[1].Value -eq $sid) { Add-Event 'o' $e.TimeCreated $null } }
    }
  }
} catch {}

# Esperas modernas (desde las 0:00 de hace `StandbyDays` días).
try {
  $filter = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = @(506, 507); StartTime = (Get-Date).Date.AddDays(-$StandbyDays) }
  foreach ($e in Get-WinEvent -FilterHashtable $filter -MaxEvents 5000 -ErrorAction Stop) {
    if ($e.Id -eq 506) { Add-Event 's' $e.TimeCreated ([long]$e.Properties[0].Value) } else { Add-Event 'w' $e.TimeCreated $null }
  }
} catch {}

# El último cambio de corriente a batería (o al revés), sea de cuando sea.
try {
  $filter = @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 105 }
  foreach ($e in Get-WinEvent -FilterHashtable $filter -MaxEvents 1 -ErrorAction Stop) {
    Add-Event 'p' $e.TimeCreated ([int][bool]$e.Properties[0].Value)
  }
} catch {}

$out.ev = $events
[Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 4 $out))
[Console]::Out.Flush()
