# Regenerate the checked-in PNGs after changing the detector vocabulary.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Push-Location "$PSScriptRoot/.."
try {
  $cards = node --input-type=module -e "import { cards } from './src/coaching/detectors.mjs'; console.log(JSON.stringify(cards()))" | ConvertFrom-Json
  if (!$cards) { throw 'No cards' }
  $colors = @{ reinforcement='#67E4AE'; adaptation='#FFD46A'; warning='#FF8187'; opponent='#82BFFF' }
  $images = [ordered]@{}
  foreach ($card in $cards) {
    $images[$card.id] = foreach ($opacity in 0.5, 1) {
      $bitmap = [Drawing.Bitmap]::new(480,128)
      $g = [Drawing.Graphics]::FromImage($bitmap)
      $g.SmoothingMode = 'AntiAlias'
      $g.TextRenderingHint = 'AntiAliasGridFit'
      $path = [Drawing.Drawing2D.GraphicsPath]::new()
      $path.AddArc(0,0,26,26,180,90)
      $path.AddArc(453,0,26,26,270,90)
      $path.AddArc(453,101,26,26,0,90)
      $path.AddArc(0,101,26,26,90,90)
      $path.CloseFigure()
      function New-CardBrush($hex, $alpha=255) {
        [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb([int]($opacity*$alpha),[Drawing.ColorTranslator]::FromHtml($hex)))
      }
      $bg = New-CardBrush '#101521' 238
      $accent = New-CardBrush $colors[$card.category]
      $fg = New-CardBrush '#F1F4FC'
      $g.FillPath($bg,$path)
      $g.FillRectangle($accent,14,22,6,84)
      foreach ($line in 0,1) {
        $label = @($card.message,$card.detail)[$line]
        $size = @(38,30)[$line]
        do {
          $font = [Drawing.Font]::new('Segoe UI',$size,@('Bold','Regular')[$line],'Pixel')
          if ($g.MeasureString($label,$font).Width -le 440) { break }
          $font.Dispose()
          $size--
        } while ($size -gt 20)
        $g.DrawString($label,$font,@($accent,$fg)[$line],30,@(12,66)[$line])
        $font.Dispose()
      }
      $stream = [IO.MemoryStream]::new()
      $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
      [Convert]::ToBase64String($stream.ToArray())
      foreach ($resource in $stream,$path,$g,$bitmap,$bg,$accent,$fg) { $resource.Dispose() }
    }
  }
  $images | ConvertTo-Json | Set-Content -Encoding utf8 src/coaching/cards.json
} finally { Pop-Location }
