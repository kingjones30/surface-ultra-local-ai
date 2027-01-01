# Puts pictures side by side into one: tools\sheet.ps1 OUT.png WIDTH PICTURE...
param([string]$Out, [int]$Width, [Parameter(ValueFromRemainingArguments)][string[]]$In)
Add-Type -AssemblyName System.Drawing
$columns = 4
$each = [int]($Width / $columns)
$pictures = $In | ForEach-Object { [Drawing.Image]::FromFile((Resolve-Path $_)) }
$rows = [math]::Ceiling($pictures.Count / $columns)
$tall = ($pictures | ForEach-Object { [int]($_.Height * $each / $_.Width) } | Measure-Object -Maximum).Maximum
$sheet = [Drawing.Bitmap]::new($Width, $rows * $tall)
$g = [Drawing.Graphics]::FromImage($sheet)
$g.InterpolationMode = 'HighQualityBicubic'
for ($i = 0; $i -lt $pictures.Count; $i++) {
  $g.DrawImage($pictures[$i], ($i % $columns) * $each, [math]::Floor($i / $columns) * $tall, $each - 8, [int]($pictures[$i].Height * ($each - 8) / $pictures[$i].Width))
}
$sheet.Save($Out)
