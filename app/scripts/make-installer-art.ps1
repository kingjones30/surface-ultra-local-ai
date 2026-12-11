# Draws the installer's artwork from the app's own logo (public/logo.svg) and colours (src/theme/tokens.css).
#   build/installerSidebar.bmp  welcome and finish pages, 328 x 628 (the 164 x 314 slot at 200% scaling)
#   build/installerHeader.bmp   top-right of the install and uninstall pages, 300 x 114 (150 x 57 at 200%)
# NSIS needs 24-bit BMP files. Run with Windows PowerShell 5.1 (System.Drawing), then commit the two files:
#   powershell -NoProfile -File app\scripts\make-installer-art.ps1
param([string]$OutDir = (Join-Path $PSScriptRoot '..\build'))
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$brand = Get-Content (Join-Path $PSScriptRoot '..\brand.json') -Raw | ConvertFrom-Json

function New-Color([string]$hex, [int]$alpha = 255) {
    $c = [System.Drawing.ColorTranslator]::FromHtml($hex)
    [System.Drawing.Color]::FromArgb($alpha, $c.R, $c.G, $c.B)
}

# The three facets of public/logo.svg (viewBox 0 0 512 512), each with its own gradient.
$facets = @(
    @{ Points = @(@(248, 78), @(78, 256), @(248, 248)); From = '#8B5CF6'; To = '#5B21B6'; Vertical = $true },
    @{ Points = @(@(264, 78), @(434, 256), @(264, 248)); From = '#67E8F9'; To = '#0891B2'; Vertical = $true },
    @{ Points = @(@(86, 272), @(426, 272), @(256, 434)); From = '#4F46E5'; To = '#E935C1'; Vertical = $false }
)
function Draw-Logo($g, [float]$x, [float]$y, [float]$size) {
    $s = $size / 512.0
    foreach ($f in $facets) {
        $pts = [System.Drawing.PointF[]]($f.Points | ForEach-Object { New-Object System.Drawing.PointF(($x + $_[0] * $s), ($y + $_[1] * $s)) })
        $xs = $f.Points | ForEach-Object { $_[0] }; $ys = $f.Points | ForEach-Object { $_[1] }
        $minX = $x + ($xs | Measure-Object -Minimum).Minimum * $s; $maxX = $x + ($xs | Measure-Object -Maximum).Maximum * $s
        $minY = $y + ($ys | Measure-Object -Minimum).Minimum * $s; $maxY = $y + ($ys | Measure-Object -Maximum).Maximum * $s
        $p1 = New-Object System.Drawing.PointF($minX, $minY)
        $p2 = if ($f.Vertical) { New-Object System.Drawing.PointF($minX, ($maxY + 1)) } else { New-Object System.Drawing.PointF(($maxX + 1), $minY) }
        $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($p1, $p2, (New-Color $f.From), (New-Color $f.To))
        $g.FillPolygon($brush, $pts)
        $brush.Dispose()
    }
}

# A soft round glow, like the app's voice orb: a radial fade from $hex at $alpha to transparent.
function Draw-Glow($g, [float]$cx, [float]$cy, [float]$r, [string]$hex, [int]$alpha) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddEllipse(($cx - $r), ($cy - $r), (2 * $r), (2 * $r))
    $brush = New-Object System.Drawing.Drawing2D.PathGradientBrush($path)
    $brush.CenterColor = New-Color $hex $alpha
    $brush.SurroundColors = [System.Drawing.Color[]]@((New-Color $hex 0))
    $blend = New-Object System.Drawing.Drawing2D.Blend(4)
    $blend.Factors = [float[]]@(0, 0.35, 0.8, 1); $blend.Positions = [float[]]@(0, 0.4, 0.75, 1)
    $brush.Blend = $blend
    $g.FillPath($brush, $path)
    $brush.Dispose(); $path.Dispose()
}

function New-Canvas([int]$w, [int]$h) {
    $bmp = New-Object System.Drawing.Bitmap($w, $h, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    @{ Bitmap = $bmp; Graphics = $g }
}

function Draw-CenteredText($g, [string]$text, [string]$family, [float]$px, [System.Drawing.FontStyle]$style, [string]$hex, [float]$width, [float]$y) {
    $font = New-Object System.Drawing.Font($family, $px, $style, [System.Drawing.GraphicsUnit]::Pixel)
    $brush = New-Object System.Drawing.SolidBrush((New-Color $hex))
    $fmt = New-Object System.Drawing.StringFormat
    $fmt.Alignment = [System.Drawing.StringAlignment]::Center
    $g.DrawString($text, $font, $brush, (New-Object System.Drawing.RectangleF(0, $y, $width, ($px * 3))), $fmt)
    $font.Dispose(); $brush.Dispose(); $fmt.Dispose()
}

New-Item -ItemType Directory -Force $OutDir | Out-Null

# Sidebar: the app's graphite background, the violet glow behind the logo, cyan and pink light low down.
$w = 328; $h = 628
$c = New-Canvas $w $h; $g = $c.Graphics
$bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point(0, 0)), (New-Object System.Drawing.Point(0, $h)), (New-Color '#141519'), (New-Color '#0b0c0f'))
$g.FillRectangle($bg, 0, 0, $w, $h); $bg.Dispose()
Draw-Glow $g 164 214 190 '#7d6ef7' 120
Draw-Glow $g 40 600 190 '#22E0FF' 34
Draw-Glow $g 300 560 170 '#FF4FA3' 40
Draw-Logo $g 74 104 180
Draw-CenteredText $g $brand.productName 'Segoe UI Semibold' 38 ([System.Drawing.FontStyle]::Regular) '#eceef2' $w 318
Draw-CenteredText $g 'Fast private AI' 'Segoe UI' 19 ([System.Drawing.FontStyle]::Regular) '#c4c7d0' $w 372
Draw-CenteredText $g 'on your Surface Laptop Ultra' 'Segoe UI' 19 ([System.Drawing.FontStyle]::Regular) '#c4c7d0' $w 398
$line = New-Object System.Drawing.Drawing2D.LinearGradientBrush((New-Object System.Drawing.Point(104, 0)), (New-Object System.Drawing.Point(225, 0)), (New-Color '#6E4BFF'), (New-Color '#22E0FF'))
$g.FillRectangle($line, 124, 448, 80, 3); $line.Dispose()
$g.Dispose()
$c.Bitmap.Save((Join-Path $OutDir 'installerSidebar.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp); $c.Bitmap.Dispose()

# Header: the logo on white, the colour of the page header it sits in.
$w = 300; $h = 114
$c = New-Canvas $w $h; $g = $c.Graphics
$g.Clear([System.Drawing.Color]::White)
Draw-Logo $g 196 10 96
$g.Dispose()
$c.Bitmap.Save((Join-Path $OutDir 'installerHeader.bmp'), [System.Drawing.Imaging.ImageFormat]::Bmp); $c.Bitmap.Dispose()

Get-ChildItem $OutDir -Filter 'installer*.bmp' | ForEach-Object { "$($_.Name) $($_.Length) bytes" }
