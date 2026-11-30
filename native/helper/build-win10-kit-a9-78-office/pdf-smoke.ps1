# Windows PowerShell 5.1. Loaded by the PDF-enabled D-017 kit.
function Invoke-A9PdfSmoke($Helper, $HelperSha, $Work, $NegativeWork, $OfficeRoot, $ArtifactsRoot, $ReplacementHelper, $OfficeLock) {
    $sha = 'c31290ce1d80108568809635c9b1005f77b09fd702ab09d4996afa032ae169d5'
    $source = Join-Path $ArtifactsRoot 'a9_pdf_text.exe'
    $item = Get-Item -LiteralPath $source
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $item.Length -ne 3360768 -or (Get-A9Sha $item.FullName) -cne $sha) { throw 'PDF_SOURCE_MISMATCH' }
    $pdfDir = Join-Path $OfficeRoot 'pdf'
    Ensure-Directory $pdfDir
    $exe = Join-Path $pdfDir 'a9_pdf_text.exe'
    [IO.File]::Copy($item.FullName, $exe)
    if ((Get-A9Sha $exe) -cne $sha) { throw 'PDF_STAGE_MISMATCH' }
    $input = Join-Path $Work 'input.pdf'
    [IO.File]::Copy((Join-Path $KitRoot 'pdf-fixture.pdf'), $input)
    $good = New-A9OfficeRequest 'pdf' 'pdf' $exe 'text-v1' $sha $Work '--text-v1'
    $good.argv = @('--text-v1')
    $result = Invoke-A9OfficeRequest 'pdf' $Helper $HelperSha $good
    $payload = $result.output | ConvertFrom-Json
    $cn = [string][char]0x4E2D + [char]0x6587
    if ($payload.schemaVersion -ne 1 -or @($payload.pages).Count -ne 2 -or
        $payload.pages[0].page -ne 1 -or $payload.pages[1].page -ne 2 -or
        -not $payload.pages[0].text.Contains($cn + $cn) -or
        -not $payload.pages[0].text.Contains("Amount`t12.50") -or
        -not $payload.pages[1].text.Contains('Page two, total 25.00')) { throw 'PDF_TEXT_MISMATCH' }

    $badArgs = New-A9OfficeRequest 'pdf-bad-argv' 'pdf' $exe 'text-v1' $sha $NegativeWork '--text-v1'
    $badArgs.argv = @('--text-v1', 'other.pdf')
    Invoke-A9OfficeRequest 'pdf-bad-argv' $Helper $HelperSha $badArgs 'SHELL_HOST_REJECTED' `
        'packaged PDF argv does not match its fixed template'
    $wrongExe = Join-Path $Work 'a9_pdf_text.exe'
    [IO.File]::Copy($exe, $wrongExe)
    $wrong = New-A9OfficeRequest 'pdf-wrong-path' 'pdf' $wrongExe 'text-v1' $sha $NegativeWork '--text-v1'
    $wrong.argv = @('--text-v1')
    Invoke-A9OfficeRequest 'pdf-wrong-path' $Helper $HelperSha $wrong 'SHELL_HOST_REJECTED' `
        'packaged executable is outside its fixed package path'
    $altered = New-A9OfficeRequest 'pdf-wrong-hash' 'pdf' $exe 'text-v1' ('a' * 64) $NegativeWork '--text-v1'
    $altered.argv = @('--text-v1')
    Invoke-A9OfficeRequest 'pdf-wrong-hash' $Helper $HelperSha $altered 'SHELL_IDENTITY_REJECTED' `
        'packaged executable does not match the declared SHA-256'

    # The alternate package contains an actual staged executable with a matching declared hash.
    $replacementNative = Split-Path -Parent (Split-Path -Parent $ReplacementHelper)
    $replacementPdf = Join-Path $replacementNative 'office\pdf'
    Ensure-Directory $replacementPdf
    $replaced = Join-Path $replacementPdf 'a9_pdf_text.exe'
    [IO.File]::Copy((Join-Path $OfficeRoot 'python\python.exe'), $replaced)
    $replacementSha = Get-A9Sha $replaced
    if ($replacementSha -cne $OfficeLock.python.pythonExeSha256 -or $replacementSha -ceq $sha) {
        throw 'PDF_REPLACEMENT_IMAGE_MISMATCH'
    }
    $replacement = New-A9OfficeRequest 'pdf-replaced-image' 'pdf' $replaced 'text-v1' $replacementSha $NegativeWork '--text-v1'
    $replacement.argv = @('--text-v1')
    Invoke-A9OfficeRequest 'pdf-replaced-image' $ReplacementHelper $HelperSha $replacement 'SHELL_IDENTITY_REJECTED' `
        'packaged PDF does not match its built-in SHA-256 pin'
    if ((Get-A9Sha $exe) -cne $sha) { throw 'PDF_EXE_CHANGED' }
}
