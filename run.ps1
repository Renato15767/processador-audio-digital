$python = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $python)) {
    Write-Error "Ambiente virtual não encontrado. Execute .\setup.ps1 primeiro."
    exit 1
}
& $python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

