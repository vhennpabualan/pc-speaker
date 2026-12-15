param(
  [ValidateSet('state', 'play', 'pause', 'watch')]
  [string]$Action = 'state'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:cachedArtworkKey = $null
$script:cachedArtwork = ''
$script:nextArtworkRetry = [DateTime]::MinValue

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

function Get-MediaSessionArtworkDataUri {
  param([object]$Thumbnail)

  if (-not $Thumbnail) { return '' }

  $randomAccessStream = $null
  $readStream = $null
  $sourceMemory = $null
  $image = $null
  try {
    Add-Type -AssemblyName System.Drawing
    $streamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage, ContentType=WindowsRuntime]
    $randomAccessStream = Wait-WinRT $Thumbnail.OpenReadAsync() $streamType
    $randomAccessStreamType = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage, ContentType=WindowsRuntime]
    $streamSize = [uint64]$randomAccessStreamType.GetProperty('Size').GetValue($randomAccessStream)
    if ($streamSize -eq 0 -or $streamSize -gt 4194304) { return '' }

    $inputStream = $randomAccessStreamType.GetMethod('GetInputStreamAt').Invoke($randomAccessStream, @([System.UInt64]0))
    $asStreamMethod = [System.IO.WindowsRuntimeStreamExtensions].GetMethods() |
      Where-Object {
        $_.Name -eq 'AsStreamForRead' -and
        $_.GetParameters().Count -eq 1
      } |
      Select-Object -First 1
    $readStream = $asStreamMethod.Invoke($null, @($inputStream))
    $sourceMemory = New-Object System.IO.MemoryStream
    $readStream.CopyTo($sourceMemory)
    if ($sourceMemory.Length -eq 0) { return '' }

    $sourceMemory.Position = 0
    $image = [System.Drawing.Image]::FromStream($sourceMemory, $false, $true)
    $jpegEncoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
      Where-Object { $_.MimeType -eq 'image/jpeg' } |
      Select-Object -First 1

    foreach ($quality in @(78, 60, 45, 30)) {
      $bitmap = $null
      $graphics = $null
      $parameters = $null
      $output = $null
      try {
        $dimension = 256
        $bitmap = [System.Drawing.Bitmap]::new($dimension, $dimension)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.Clear([System.Drawing.Color]::FromArgb(8, 14, 16))
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $scale = [Math]::Max($dimension / [double]$image.Width, $dimension / [double]$image.Height)
        $width = [int]($image.Width * $scale)
        $height = [int]($image.Height * $scale)
        $graphics.DrawImage($image, [int](($dimension - $width) / 2), [int](($dimension - $height) / 2), $width, $height)
        $parameters = [System.Drawing.Imaging.EncoderParameters]::new(1)
        $parameters.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new(
          [System.Drawing.Imaging.Encoder]::Quality,
          [long]$quality
        )
        $output = New-Object System.IO.MemoryStream
        $bitmap.Save($output, $jpegEncoder, $parameters)
        $base64 = [Convert]::ToBase64String($output.ToArray())
        if ($base64.Length -le 44000) { return 'data:image/jpeg;base64,' + $base64 }
      } finally {
        if ($graphics) { $graphics.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
        if ($parameters) { $parameters.Dispose() }
        if ($output) { $output.Dispose() }
      }
    }

    return ''
  } catch {
    [Console]::Error.WriteLine('Could not read Windows media artwork: ' + $_.Exception.Message)
    return ''
  } finally {
    if ($image) { $image.Dispose() }
    if ($readStream) { $readStream.Dispose() }
    if ($sourceMemory) { $sourceMemory.Dispose() }
  }
}

function Get-MediaSessionSnapshot {
  param([object]$Session)

  if (-not $Session) {
    $script:cachedArtworkKey = $null
    $script:cachedArtwork = ''
    return [pscustomobject]@{
      type = 'state'
      available = $false
      title = ''
      artist = ''
      artwork = ''
      playback = 'none'
      canPlay = $false
      canPause = $false
    }
  }

  $propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
  $properties = Wait-WinRT $Session.TryGetMediaPropertiesAsync() $propertiesType
  $playbackInfo = $Session.GetPlaybackInfo()
  $artworkKey = [string]$Session.SourceAppUserModelId + '|' + [string]$properties.Title + '|' + [string]$properties.Artist
  if ($artworkKey -ne $script:cachedArtworkKey -or (-not $script:cachedArtwork -and [DateTime]::Now -ge $script:nextArtworkRetry)) {
    $script:cachedArtworkKey = $artworkKey
    $script:cachedArtwork = Get-MediaSessionArtworkDataUri $properties.Thumbnail
    $script:nextArtworkRetry = [DateTime]::Now.AddSeconds(5)
  }
  return [pscustomobject]@{
    type = 'state'
    available = $true
    title = $properties.Title
    artist = $properties.Artist
    artwork = $script:cachedArtwork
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
    $lastSnapshotJson = $null
    while ($true) {
      $snapshot = Get-MediaSessionSnapshot $manager.GetCurrentSession()
      $snapshotJson = $snapshot | ConvertTo-Json -Compress
      if ($snapshotJson -ne $lastSnapshotJson) {
        [Console]::Out.WriteLine($snapshotJson)
        [Console]::Out.Flush()
        $lastSnapshotJson = $snapshotJson
      }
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
