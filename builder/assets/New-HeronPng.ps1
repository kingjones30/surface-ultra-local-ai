# Writes heron-6274.png beside this script: a white card with the text HERON 6274.
# The quality gate sends that image to a recipe that has an mmproj file.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here 'heron-6274.png'
$width = 960
$height = 240
$bitmap = New-Object System.Drawing.Bitmap $width, $height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
$font = New-Object System.Drawing.Font('Arial', 72, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::Black)
$graphics.DrawString('HERON 6274', $font, $brush, 40, 74)
$bitmap.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$brush.Dispose()
$font.Dispose()
$graphics.Dispose()
$bitmap.Dispose()
Write-Output "Wrote heron-6274.png ($width x $height)"
