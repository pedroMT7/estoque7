<#
  Robô de etiquetas VJOY - preparo, versão 1 (26/11/2026). Roda uma vez só, como administrador (pelo 1-Preparar-impressora.bat).

  Cria a impressora "TLP 2844 - Robo", com o mesmo driver da TLP 2844 de verdade, gravando em C:\Etiquetas\robo\etiqueta.prn
  (porta local: o Windows grava o arquivo sem perguntar nada). Copia as preferências da de verdade (escuridão, velocidade,
  tamanho) e faz um teste. A TLP 2844 de verdade, a "TLP 2844 - Arquivo" (do Guardar sozinho) e a impressora padrão não mudam.
#>
$ErrorActionPreference = 'Stop'

$IMPRESSORA    = 'TLP 2844 - Robo'
$PASTA_ROBO    = 'C:\Etiquetas\robo'
$PASTA_PRONTAS = 'C:\Etiquetas\prontas'
$PORTA         = 'C:\Etiquetas\robo\etiqueta.prn'
$DO_GUARDAR    = 'TLP 2844 - Arquivo'

function Parar([string]$texto) { Write-Host ''; Write-Host $texto -ForegroundColor Red; exit 1 }
function Certo([string]$texto) { Write-Host ('  OK  ' + $texto) -ForegroundColor Green }
function Aviso([string]$texto) { Write-Host ('  !!  ' + $texto) -ForegroundColor Yellow }

function ImpressoraPadrao {
  try { return [string](Get-CimInstance -ClassName Win32_Printer -Filter 'Default = TRUE' -ErrorAction Stop | Select-Object -First 1).Name } catch { return '' }
}
function DefinirPadrao([string]$nome) {
  try { (New-Object -ComObject WScript.Network).SetDefaultPrinter($nome); return $true } catch { return $false }
}

Write-Host ''
Write-Host '  ROBÔ DE ETIQUETAS VJOY - PREPARO' -ForegroundColor Cyan
Write-Host "  Cria a impressora '$IMPRESSORA', que grava em arquivo. A TLP 2844 de verdade, a '$DO_GUARDAR' e a impressora padrão não mudam."
Write-Host ''

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { Parar 'Precisa rodar como administrador. Use o "1-Preparar-impressora.bat" e aceite a pergunta do Windows.' }
if (-not (Get-Command Get-Printer -ErrorAction SilentlyContinue)) { Parar 'Este Windows não tem os comandos de impressora que o robô usa (precisa do Windows 10 ou 11).' }

try {
  # 1) pastas, liberadas para todos os usuários do computador (o robô roda sem administrador)
  New-Item -ItemType Directory -Force -Path $PASTA_ROBO, $PASTA_PRONTAS | Out-Null
  foreach ($p in $PASTA_ROBO, $PASTA_PRONTAS) {
    & icacls.exe $p /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
    if ($LASTEXITCODE -ne 0) { Aviso "Não consegui liberar a pasta $p para os usuários do computador." }
  }
  Certo "pastas $PASTA_ROBO e $PASTA_PRONTAS"

  # 2) o driver da TLP 2844 de verdade (o mesmo driver = a etiqueta sai igual)
  $todas = @(Get-Printer)
  $real = $todas | Where-Object {
    ($_.Name -match '2844' -or $_.DriverName -match '2844') -and $_.Name -ne $IMPRESSORA -and $_.Name -ne $DO_GUARDAR -and
    $_.PortName -notmatch '^(FILE:|NUL:?|[A-Za-z]:\\|PORTPROMPT:)'
  } | Sort-Object @{ Expression = { if ($_.PortName -match '^USB') { 0 } else { 1 } } } | Select-Object -First 1
  $driver = ''
  $origem = ''
  if ($real) { $driver = [string]$real.DriverName; $origem = "o mesmo da impressora '$($real.Name)'" }
  else {
    $doGuardar = $todas | Where-Object { $_.Name -eq $DO_GUARDAR } | Select-Object -First 1
    if ($doGuardar) { $driver = [string]$doGuardar.DriverName; $origem = "o mesmo da impressora '$DO_GUARDAR'" }
    else {
      $instalado = @(Get-PrinterDriver | Where-Object { $_.Name -match '2844' }) | Select-Object -First 1
      if ($instalado) { $driver = [string]$instalado.Name; $origem = 'instalado no Windows' }
    }
  }
  if (-not $driver) { Parar 'Não achei a TLP 2844 (nem o driver dela) neste computador. Rode o preparo no computador onde estão o ZebraDesigner e a TLP 2844.' }
  Certo "driver '$driver' ($origem)"
  if ($driver -notmatch '(?i)zdesigner|zebra|2844') { Aviso "O driver '$driver' não parece ser da Zebra. As etiquetas precisam sair em ZPL." }

  # 3) a porta que grava no arquivo
  $temPorta = $null
  try { $temPorta = Get-PrinterPort -Name $PORTA -ErrorAction Stop } catch { }
  if (-not $temPorta) { Add-PrinterPort -Name $PORTA }
  Certo "porta $PORTA"

  # 4) a impressora do robô
  $robo = $null
  try { $robo = Get-Printer -Name $IMPRESSORA -ErrorAction Stop } catch { }
  if (-not $robo) {
    Add-Printer -Name $IMPRESSORA -DriverName $driver -PortName $PORTA
    Certo "impressora '$IMPRESSORA' criada"
  } else {
    if ($robo.DriverName -ne $driver) { Set-Printer -Name $IMPRESSORA -DriverName $driver }
    if ($robo.PortName -ne $PORTA) { Set-Printer -Name $IMPRESSORA -PortName $PORTA }
    Certo "impressora '$IMPRESSORA' conferida"
  }

  # 5) as mesmas preferências da de verdade (escuridão, velocidade, tamanho)
  if ($real) {
    try {
      $cfg = Get-PrintConfiguration -PrinterName $real.Name -ErrorAction Stop
      Set-PrintConfiguration -PrinterName $IMPRESSORA -PrintTicketXml $cfg.PrintTicketXML -ErrorAction Stop
      Certo "preferências copiadas da '$($real.Name)'"
    } catch { Aviso "Não copiei as preferências da '$($real.Name)'. Se a etiqueta sair mais clara ou mais escura, iguale a escuridão em Preferências de impressão da '$IMPRESSORA'." }
  }

  # 6) teste: manda uma página com um texto para a impressora do robô e confere se virou arquivo em ZPL
  try { Get-PrintJob -PrinterName $IMPRESSORA -ErrorAction Stop | Remove-PrintJob -ErrorAction SilentlyContinue } catch { }
  if (Test-Path -LiteralPath $PORTA) { Remove-Item -LiteralPath $PORTA -Force }
  $padraoAntes = ImpressoraPadrao
  'Teste do robo de etiquetas VJOY' | Out-Printer -Name $IMPRESSORA
  $chegou = $false
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 500
    if ((Test-Path -LiteralPath $PORTA) -and (Get-Item -LiteralPath $PORTA).Length -gt 0) { $chegou = $true; break }
  }
  if ($padraoAntes -and (ImpressoraPadrao) -ne $padraoAntes) { [void](DefinirPadrao $padraoAntes) }
  if (-not $chegou) {
    Aviso "O teste não gerou o arquivo $PORTA. Abra Impressoras e scanners -> $IMPRESSORA -> Abrir fila e veja se há erro; depois rode este preparo de novo."
  } else {
    Start-Sleep -Seconds 2
    $texto = ''
    try { $texto = [System.IO.File]::ReadAllText($PORTA, [System.Text.Encoding]::GetEncoding(28591)) } catch { }
    Remove-Item -LiteralPath $PORTA -Force -ErrorAction SilentlyContinue
    if ($texto -match '\^XA' -and $texto -match '\^XZ') { Certo 'teste: a impressora do robô grava em arquivo, em ZPL (a linguagem que o sistema usa)' }
    else { Aviso "O teste gerou um arquivo que não é ZPL: o driver '$driver' usa outra linguagem. O sistema precisa de ZPL (o mesmo das etiquetas .prn que já funcionam)." }
  }

  Write-Host ''
  Write-Host 'Pronto. Agora feche o ZebraDesigner e rode o "2-Converter-etiquetas.bat" (sem administrador).' -ForegroundColor Cyan
} catch {
  Parar ('Não deu: ' + $_.Exception.Message + '  (mande uma foto desta janela na conversa)')
}
