param([string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot))

# One drawing for every surface: tray, window, EXE and the mark in the app header.
Add-Type -AssemblyName System.Drawing

function New-Canvas([int]$Size) {
    $bitmap = [Drawing.Bitmap]::new($Size, $Size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.Clear([Drawing.Color]::Transparent)
    return $bitmap, $graphics
}

function New-Pen([Drawing.Color]$Color, [double]$Width) {
    $pen = [Drawing.Pen]::new($Color, $Width)
    $pen.StartCap = [Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
    return $pen
}

# All icons are drawn on a 256 unit grid. The app icon has the gradient disc; a tray icon has none and is zoomed to fill the space.
function New-Disc([int]$Size, [double]$Zoom) {
    $bitmap, $graphics = New-Canvas $Size
    $graphics.ScaleTransform($Size / 256.0, $Size / 256.0)
    $area = [Drawing.RectangleF]::new(0, 0, 256, 256)
    $fill = [Drawing.Drawing2D.LinearGradientBrush]::new($area, [Drawing.Color]::FromArgb(109, 92, 245), [Drawing.Color]::FromArgb(226, 72, 150), 45.0)
    if ($Zoom) {
        $graphics.TranslateTransform(128, 128)
        $graphics.ScaleTransform($Zoom, $Zoom)
        $graphics.TranslateTransform(-128, -128)
    } else {
        $graphics.FillEllipse($fill, 0, 0, 255, 255)
    }
    return $bitmap, $graphics, $fill
}

function New-Logo([int]$Size, [double]$Zoom) {
    $bitmap, $graphics, $fill = New-Disc $Size $Zoom
    $fish = [Drawing.Drawing2D.GraphicsPath]::new([Drawing.Drawing2D.FillMode]::Winding)
    $fish.AddBezier(44, 130, 66, 90, 122, 74, 178, 116)
    $fish.AddBezier(178, 144, 122, 186, 66, 170, 44, 130)
    $fish.CloseFigure()
    $fish.AddBezier(166, 119, 186, 112, 200, 98, 216, 82)
    $fish.AddBezier(216, 82, 207, 106, 201, 120, 197, 130)
    $fish.AddBezier(197, 130, 201, 140, 207, 154, 216, 178)
    $fish.AddBezier(216, 178, 200, 162, 186, 148, 166, 141)
    $fish.CloseFigure()
    # Small sizes draw wider bars and no eye, so each bar stays a whole pixel wide.
    $small = $Size -lt 32
    $bar = New-Pen ([Drawing.Color]::White) $(if ($small) { 20 } else { 12 })
    $left = if ($small) { 100 } else { 110 }
    $right = if ($small) { 136 } else { 132 }
    $holes = [Drawing.Drawing2D.GraphicsPath]::new([Drawing.Drawing2D.FillMode]::Winding)
    $holes.AddLine($left, 103, $left, 153)
    $holes.StartFigure()
    $holes.AddLine($right, 115, $right, 141)
    $holes.Widen($bar)
    if (-not $small) { $holes.AddEllipse(70, 114, 12, 12) }
    # On the disc the holes are painted with its gradient; without it they are real holes.
    if ($Zoom) { $graphics.SetClip($holes, [Drawing.Drawing2D.CombineMode]::Exclude) }
    $graphics.FillPath([Drawing.Brushes]::White, $fish)
    $edge = New-Pen ([Drawing.Color]::White) 4
    $edge.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
    $graphics.DrawPath($edge, $fish)
    if (-not $Zoom) { $graphics.FillPath($fill, $holes) }
    $holes.Dispose(); $bar.Dispose(); $edge.Dispose(); $fish.Dispose(); $fill.Dispose(); $graphics.Dispose()
    return $bitmap
}

function New-Recording([int]$Size, [double]$Zoom) {
    $bitmap, $graphics, $fill = New-Disc $Size $Zoom
    $capsule = [Drawing.Drawing2D.GraphicsPath]::new()
    $capsule.AddArc(96, 40, 64, 64, 180, 180)
    $capsule.AddArc(96, 76, 64, 64, 0, 180)
    $capsule.CloseFigure()
    $graphics.FillPath([Drawing.Brushes]::White, $capsule)
    $pen = New-Pen ([Drawing.Color]::White) 18
    $graphics.DrawArc($pen, 74, 62, 108, 108, 0, 180)
    $graphics.DrawLine($pen, 128, 168, 128, 200)
    $graphics.DrawLine($pen, 94, 204, 162, 204)
    $pen.Dispose(); $capsule.Dispose(); $fill.Dispose(); $graphics.Dispose()
    return $bitmap
}

# Two people facing each other.
function New-Conversation([int]$Size, [double]$Zoom) {
    $bitmap, $graphics, $fill = New-Disc $Size $Zoom
    $graphics.SetClip([Drawing.RectangleF]::new(0, 0, 256, 196))
    foreach ($person in @(@(74, 1), @(182, -1))) {
        $x = $person[0]; $side = $person[1]; $nose = $x + $side * 30
        $graphics.FillEllipse([Drawing.Brushes]::White, $x - 32, 60, 64, 64)
        $graphics.FillPolygon([Drawing.Brushes]::White, [Drawing.PointF[]]@(
            [Drawing.PointF]::new($nose - $side * 8, 82), [Drawing.PointF]::new($nose + $side * 10, 98), [Drawing.PointF]::new($nose - $side * 8, 106)))
        $graphics.FillEllipse([Drawing.Brushes]::White, $x - 46, 140, 92, 160)
    }
    $fill.Dispose(); $graphics.Dispose()
    return $bitmap
}

function Get-PngBytes($Bitmap) {
    $stream = [IO.MemoryStream]::new()
    $Bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    return , $stream.ToArray()
}

$iconDirectory = Join-Path $ProjectRoot 'resources\icons'
foreach ($item in @(@('trayIcon.png', (New-Logo 128 1.42)), @('trayRecording.png', (New-Recording 128 1.3)), @('trayConversation.png', (New-Conversation 128 1.2)), @('appIcon.png', (New-Logo 256)))) {
    $item[1].Save((Join-Path $iconDirectory $item[0]), [Drawing.Imaging.ImageFormat]::Png)
    $item[1].Dispose()
}

# ICO with a PNG per size, so 16 px is drawn for 16 px and not shrunk from 256.
$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($size in $sizes) { $logo = New-Logo $size; , (Get-PngBytes $logo); $logo.Dispose() }
$stream = [IO.File]::Open((Join-Path $iconDirectory 'appIcon.ico'), [IO.FileMode]::Create)
$writer = [IO.BinaryWriter]::new($stream)
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $edge = [byte]($sizes[$i] % 256)
    $writer.Write($edge); $writer.Write($edge); $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$images[$i].Length); $writer.Write([uint32]$offset)
    $offset += $images[$i].Length
}
foreach ($image in $images) { $writer.Write([byte[]]$image) }
$writer.Dispose()
