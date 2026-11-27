# Prepara o ambiente virtual e instala as versões das bibliotecas listadas em requirements.txt.
# Se o Python do runtime não existir neste computador, usa o comando python disponível no PATH.
$runtimePython = "C:\Users\Renato\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if (-not (Test-Path -LiteralPath $runtimePython)) {
    $runtimePython = "python"
}
if (-not (Test-Path -LiteralPath ".venv\Scripts\python.exe")) {
    & $runtimePython -m venv .venv
}
& ".venv\Scripts\python.exe" -m pip install --upgrade pip
& ".venv\Scripts\python.exe" -m pip install -r requirements.txt

