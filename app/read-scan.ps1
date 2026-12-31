# Reads the text on pages that are only pictures, with the recognition built into Windows.
# AITEAM_PDF is the file, AITEAM_PAGES the pages, such as 1,2,5. Prints {"1": "...", "2": "..."}.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$tasks = [WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$asResult = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$asAction = $tasks | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Await($work, $type) { $t = $asResult.MakeGenericMethod($type).Invoke($null, @($work)); $t.Wait(); $t.Result }
function Finish($work) { $asAction.Invoke($null, @($work)).Wait() }

# The Chinese recognition reads English too, but not the other way round.
$languages = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$chinese = $languages | Where-Object { $_.LanguageTag -like 'zh-Hans*' -or $_.LanguageTag -eq 'zh-CN' } | Select-Object -First 1
$engine = if ($chinese) { [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($chinese) } else { [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if (-not $engine -and $languages.Count) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage(($languages | Select-Object -First 1)) }
if (-not $engine) { throw 'Windows has no text recognition for these languages.' }

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:AITEAM_PDF)) ([Windows.Storage.StorageFile])
$doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$most = [Math]::Min(3500, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
$out = @{}
foreach ($n in $env:AITEAM_PAGES.Split(',')) {
  if ([int]$n -gt $doc.PageCount) { continue }
  $page = $doc.GetPage([int]$n - 1)
  $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $scale = [Math]::Min(3, $most / [Math]::Max($page.Size.Width, $page.Size.Height))
  $options.DestinationWidth = [uint32]($page.Size.Width * $scale)
  $options.DestinationHeight = [uint32]($page.Size.Height * $scale)
  $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  Finish ($page.RenderToStreamAsync($stream, $options))
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $picture = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $found = Await ($engine.RecognizeAsync($picture)) ([Windows.Media.Ocr.OcrResult])
  $out["$([int]$n)"] = ($found.Lines | ForEach-Object { $_.Text }) -join "`n"
  $picture.Dispose(); $stream.Dispose(); $page.Dispose()
}
[Console]::Out.Write((ConvertTo-Json $out -Compress))
