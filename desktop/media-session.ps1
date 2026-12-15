param(
  [ValidateSet('state', 'play', 'pause', 'watch')]
  [string]$Action = 'state'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime

function Wait-WinRT {
  param(
    [object]$Operation,
    [type]$ResultType
  )

  $method = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object {
      $_.Name -eq 'AsTask' -and
      $_.IsGenericMethodDefinition -and
      $_.GetParameters().Count -eq 1 -and
      $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } |
    Select-Object -First 1
  if (-not $method) { throw 'The Windows Runtime async adapter is unavailable.' }

  $task = $method.MakeGenericMethod(@($ResultType)).Invoke($null, @($Operation))
  $task.GetAwaiter().GetResult()
}

function Get-MediaSessionSnapshot {
  param([object]$Session)

  if (-not $Session) {
    return [pscustomobject]@{
      type = 'state'
      available = $false
      title = ''
      artist = ''
      playback = 'none'
      canPlay = $false
      canPause = $false
    }
  }

  $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
  $properties = Wait-WinRT $Session.TryGetMediaPropertiesAsync() $propertiesType
  $playbackInfo = $Session.GetPlaybackInfo()
  return [pscustomobject]@{
    type = 'state'
    available = $true
    title = $properties.Title
    artist = $properties.Artist
    playback = $playbackInfo.PlaybackStatus.ToString().ToLowerInvariant()
    canPlay = [bool]$playbackInfo.Controls.IsPlayEnabled
    canPause = [bool]$playbackInfo.Controls.IsPauseEnabled
  }
}

function Invoke-MediaSessionControl {
  param(
    [object]$Session,
    [string]$ControlAction
  )

  if (-not $Session -or $ControlAction -notin @('play', 'pause')) { return $false }
  $operation = if ($ControlAction -eq 'play') { $Session.TryPlayAsync() } else { $Session.TryPauseAsync() }
  return [bool](Wait-WinRT $operation ([bool]))
}

try {
  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
  $manager = Wait-WinRT ($managerType.GetMethod('RequestAsync').Invoke($null, @())) $managerType

  if ($Action -eq 'watch') {
    while ($true) {
      $snapshot = Get-MediaSessionSnapshot $manager.GetCurrentSession()
      [Console]::Out.WriteLine(($snapshot | ConvertTo-Json -Compress))
      [Console]::Out.Flush()
      Start-Sleep -Milliseconds 1000
    }
    exit 0
  }

  $session = $manager.GetCurrentSession()
  if ($Action -eq 'state') {
    Get-MediaSessionSnapshot $session | ConvertTo-Json -Compress
  } else {
    [pscustomobject]@{ success = (Invoke-MediaSessionControl $session $Action) } | ConvertTo-Json -Compress
  }
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
