$runtimePython = "C:\Users\Renato\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if (-not (Test-Path -LiteralPath $runtimePython)) {
    $runtimePython = "python"
}
if (-not (Test-Path -LiteralPath ".venv\Scripts\python.exe")) {
    & $runtimePython -m venv .venv
}
& ".venv\Scripts\python.exe" -m pip install --upgrade pip
& ".venv\Scripts\python.exe" -m pip install -r requirements.txt

