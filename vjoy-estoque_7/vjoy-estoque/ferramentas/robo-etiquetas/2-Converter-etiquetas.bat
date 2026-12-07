@echo off
rem Robo de etiquetas VJOY - passo 2: converte as etiquetas .nlbl em .prn pelo proprio ZebraDesigner.
rem Feche o ZebraDesigner antes. Nao precisa de administrador.
setlocal
if not exist "%~dp0converter.ps1" (
  echo Extraia o arquivo zip numa pasta antes de rodar: botao direito no zip, Extrair tudo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0converter.ps1"
echo.
pause
