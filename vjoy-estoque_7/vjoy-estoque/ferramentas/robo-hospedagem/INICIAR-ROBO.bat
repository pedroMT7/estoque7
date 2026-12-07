@echo off
rem Robo de hospedagem VJOY: coloca o sistema no ar (GitHub + Supabase + Render). Nao precisa de administrador.
setlocal
if not exist "%~dp0robo-hospedagem.ps1" goto semzip
if not exist "%~dp0sistema\vjoy-estoque\package.json" goto semzip
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0robo-hospedagem.ps1"
echo.
pause
exit /b
:semzip
echo.
echo Extraia o arquivo zip numa pasta antes de rodar: botao direito no zip, Extrair tudo.
echo Depois abra a pasta extraida e de dois cliques em INICIAR-ROBO.bat.
echo.
pause
exit /b 1
