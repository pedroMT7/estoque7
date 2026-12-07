@echo off
rem Robo de etiquetas VJOY - passo 1 (uma vez so): cria a impressora "TLP 2844 - Robo", que grava em arquivo.
rem Precisa de administrador: o Windows vai perguntar.
setlocal
if not exist "%~dp0preparar.ps1" (
  echo Extraia o arquivo zip numa pasta antes de rodar: botao direito no zip, Extrair tudo.
  pause
  exit /b 1
)
if /i "%~1"=="elevado" goto rodar
net session >nul 2>&1
if not errorlevel 1 goto rodar
echo Pedindo permissao de administrador ao Windows...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Start-Process -FilePath '%~f0' -ArgumentList 'elevado' -Verb RunAs -ErrorAction Stop } catch { Write-Host 'Sem a permissao de administrador nao da para criar a impressora.'; Read-Host 'Aperte Enter' }"
exit /b
:rodar
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0preparar.ps1"
echo.
pause
