<#
  Robô de etiquetas VJOY - versão 1 (26/11/2026)

  Converte as etiquetas do ZebraDesigner (.nlbl) em arquivos de impressora (.prn) usando o PRÓPRIO ZebraDesigner: abre cada
  etiqueta, manda imprimir 1 cópia na impressora "TLP 2844 - Robo" (criada pelo 1-Preparar-impressora.bat; ela grava num arquivo
  em vez de imprimir no papel), guarda o resultado em C:\Etiquetas\prontas com o nome da etiqueta e fecha o ZebraDesigner sem
  salvar. O robô não abre nem altera o conteúdo dos .nlbl: quem lê a etiqueta é o ZebraDesigner.

  Depois, no sistema: Etiquetas -> Térmica -> "Enviar etiquetas" e escolher os .prn de C:\Etiquetas\prontas.

  Roda no Windows PowerShell 5.1 (já vem no Windows 10 e 11). Use o "2-Converter-etiquetas.bat".
#>
param([string]$Pasta = '')

$ErrorActionPreference = 'Stop'
$VERSAO = 'versão 1 (26/11/2026)'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName Microsoft.VisualBasic

$IMPRESSORA  = 'TLP 2844 - Robo'                          # impressora do robô (a de verdade e a "TLP 2844 - Arquivo" não mudam)
$PASTA_ROBO  = 'C:\Etiquetas\robo'
$SAIDA       = 'C:\Etiquetas\robo\etiqueta.prn'           # porta da "TLP 2844 - Robo": o Windows grava a impressão aqui
$PRONTAS     = 'C:\Etiquetas\prontas'
$RELATORIO   = 'C:\Etiquetas\robo\relatorio.csv'
$DIAGNOSTICO = 'C:\Etiquetas\robo\diagnostico.txt'
$FEITAS      = 'C:\Etiquetas\robo\convertidas.txt'        # já convertidas: rodando de novo, continua de onde parou
$ARQ_PADRAO  = 'C:\Etiquetas\robo\impressora-padrao.txt'  # a impressora padrão de antes (a estação imprime na padrão)

# processos que nunca são o ZebraDesigner (navegador com "ZebraDesigner" no título, esta janela, o Explorer...)
$NAO_SAO_ZEBRA  = '(?i)^(explorer|powershell|powershell_ise|pwsh|cmd|conhost|windowsterminal|openconsole|chrome|msedge|firefox|opera|brave|iexplore|notepad|wordpad|winword|excel|outlook|acrord32|acrobat|teams|ms-teams|whatsapp|code|applicationframehost|textinputhost|shellexperiencehost|searchhost|searchapp|startmenuexperiencehost|lockapp)$'
$EXATO          = '^(?i)(imprimir|print)$'
$COMECA         = '^(?i)(imprimir|print)\b'
$NAO_E_IMPRIMIR = '(?i)visualiz|preview|configur|setup|propriedad|propert|op[çc][õo]es|options|settings|defini'
$NAO_SALVAR     = '^(?i)(n[ãa]o|no|n[ãa]o salvar|don.t save|do not save|descartar|discard)$'

# funções do Windows: janela da frente, trazer janela para a frente, não dormir, programa que abre os .nlbl
$script:temWin32 = $false
try {
  Add-Type -Namespace VJoyRobo -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
[DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] public static extern uint AssocQueryString(uint flags, uint str, string pszAssoc, string pszExtra, System.Text.StringBuilder pszOut, ref uint pcchOut);
'@
  $script:temWin32 = $true
} catch { }

# atalhos para a automação de janelas do Windows (UI Automation)
$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$PROP_TIPO = $AE::ControlTypeProperty
$PROP_PROCESSO = $AE::ProcessIdProperty
$DESCENDENTES = [System.Windows.Automation.TreeScope]::Descendants
$FILHOS = [System.Windows.Automation.TreeScope]::Children
$script:programaZebra = ''
$script:processoZebra = ''
$script:processoAtual = 0
$script:padraoAntes = ''

# ------------------------------------------------------------------------------------------------ ajudantes
function Cond($propriedade, $valor) { return New-Object System.Windows.Automation.PropertyCondition -ArgumentList $propriedade, $valor }

function Parar([string]$texto) {
  Write-Host ''
  Write-Host $texto -ForegroundColor Red
  exit 1
}

# espera até a condição devolver algo (ou acabar o tempo)
function Esperar([scriptblock]$condicaoEspera, [int]$segundosEspera) {
  $fimEspera = (Get-Date).AddSeconds($segundosEspera)
  do {
    try { $resultadoEspera = & $condicaoEspera; if ($resultadoEspera) { return $resultadoEspera } } catch { }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $fimEspera)
  return $null
}

function NomeDoProcesso([int]$idProc) {
  try { return (Get-Process -Id $idProc -ErrorAction Stop).ProcessName } catch { return '' }
}

function JanelaPrincipalDoProcesso([int]$idProc) {
  try { return (Get-Process -Id $idProc -ErrorAction Stop).MainWindowHandle.ToInt64() } catch { return [int64]0 }
}

# o programa que o Windows usa para abrir .nlbl (o mesmo do clique duplo)
function ProgramaDoNlbl {
  if (-not $script:temWin32) { return '' }
  try {
    $tam = [uint32]1024
    $caminho = New-Object System.Text.StringBuilder -ArgumentList 1024
    if ([VJoyRobo.Win32]::AssocQueryString(0, 2, '.nlbl', 'open', $caminho, [ref]$tam) -eq 0) { return $caminho.ToString() }
  } catch { }
  return ''
}

function ProcessoEmPrimeiroPlano {
  if (-not $script:temWin32) { return 0 }
  try {
    $idFrente = [uint32]0
    [void][VJoyRobo.Win32]::GetWindowThreadProcessId([VJoyRobo.Win32]::GetForegroundWindow(), [ref]$idFrente)
    return [int]$idFrente
  } catch { return 0 }
}

# traz a janela para a frente; só devolve verdadeiro se ela ficou na frente (ou se não deu para conferir)
function Ativar([int]$idProc, $janela) {
  for ($tentativa = 0; $tentativa -lt 4; $tentativa++) {
    try { $janela.SetFocus() } catch { }
    try { [Microsoft.VisualBasic.Interaction]::AppActivate($idProc) } catch { }
    if ($script:temWin32) {
      try {
        $hw = [IntPtr][int64]$janela.Current.NativeWindowHandle
        if ([VJoyRobo.Win32]::IsIconic($hw)) { [void][VJoyRobo.Win32]::ShowWindow($hw, 9) }
        [void][VJoyRobo.Win32]::SetForegroundWindow($hw)
      } catch { }
    }
    Start-Sleep -Milliseconds 600
    $frente = ProcessoEmPrimeiroPlano
    if ($frente -eq 0 -or $frente -eq $idProc) { return $true }
  }
  return $false
}

# o nome da etiqueta aparece no texto? ("Nome.nlbl", ou o nome sozinho; nomes compridos podem vir cortados)
function TemONome([string]$texto, [string]$nome) {
  if (-not $texto -or -not $nome) { return $false }
  if ($texto.IndexOf($nome + '.nlbl', [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  if ($nome.Length -gt 20) { return ($texto.IndexOf($nome.Substring(0, 20), [StringComparison]::OrdinalIgnoreCase) -ge 0) }
  return ($texto -match ('(^|[\s\-\[\(\\/])' + [regex]::Escape($nome) + '($|[\s\-\]\)\.\*])'))
}

# a janela do ZebraDesigner: a do programa que abre os .nlbl, ou com "ZebraDesigner" no título (nunca navegador, Explorer...);
# com o nome da etiqueta, prefere a janela que já mostra a etiqueta
function AcharJanelaPrincipal([string]$nomeEtiqueta) {
  $melhor = $null
  $melhorNota = 0
  foreach ($j in $AE::RootElement.FindAll($FILHOS, (Cond $PROP_TIPO ($CT::Window)))) {
    try {
      $titulo = [string]$j.Current.Name
      $processo = NomeDoProcesso $j.Current.ProcessId
      if (-not $processo -or $processo -match $NAO_SAO_ZEBRA) { continue }
      $doPrograma = $script:processoZebra -and ($processo -eq $script:processoZebra)
      $tituloZebra = $titulo -match '(?i)zebra\s*designer'
      if (-not ($doPrograma -or $tituloZebra)) { continue }
      $nota = 1
      if ($titulo) { $nota = 2 }
      if ($tituloZebra) { $nota = 3 }
      if ($nomeEtiqueta -and (TemONome $titulo $nomeEtiqueta)) { $nota = 4 }
      if ($nota -gt $melhorNota) { $melhor = $j; $melhorNota = $nota }
    } catch { }
  }
  return $melhor
}

# a janela do ZebraDesigner já com a etiqueta aberta (nome no título ou na aba do documento)
function JanelaComAEtiqueta([string]$nome) {
  $j = AcharJanelaPrincipal $nome
  if (-not $j) { return $null }
  if (TemONome ([string]$j.Current.Name) $nome) { return $j }
  try {
    foreach ($aba in $j.FindAll($DESCENDENTES, (Cond $PROP_TIPO ($CT::TabItem)))) {
      if (TemONome ([string]$aba.Current.Name) $nome) { return $j }
    }
  } catch { }
  return $null
}

# janelas de primeiro nível do programa
function JanelasDoProcesso([int]$idProc) {
  $lista = New-Object System.Collections.ArrayList
  try { foreach ($j in $AE::RootElement.FindAll($FILHOS, (Cond $PROP_PROCESSO $idProc))) { [void]$lista.Add($j) } } catch { }
  return $lista.ToArray()
}

# as janelinhas de pergunta do programa (fora a janela principal)
function DialogosDoProcesso([int]$idProc) {
  $lista = New-Object System.Collections.ArrayList
  $principal = JanelaPrincipalDoProcesso $idProc
  foreach ($j in @(JanelasDoProcesso $idProc)) {
    try {
      if ([int64]$j.Current.NativeWindowHandle -ne $principal) { [void]$lista.Add($j) }
      foreach ($d in $j.FindAll($DESCENDENTES, (Cond $PROP_TIPO ($CT::Window)))) { [void]$lista.Add($d) }
    } catch { }
  }
  return $lista.ToArray()
}

function MesmoElemento($a, $b) {
  try { return [System.Windows.Automation.Automation]::Compare($a, $b) } catch { return $false }
}

function JaUsado($el, $lista) {
  foreach ($x in @($lista)) { if ($null -ne $x -and (MesmoElemento $el $x)) { return $true } }
  return $false
}

function PareceNomeDeClasse([string]$s) { return ($s -match '^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$') }

# texto de um item de lista (quando o nome é só o nome de uma classe do programa, usa o texto que aparece dentro dele)
function TextoItem($item) {
  $n = [string]$item.Current.Name
  if ($n -and -not (PareceNomeDeClasse $n)) { return $n.Trim() }
  try {
    foreach ($t in $item.FindAll($DESCENDENTES, (Cond $PROP_TIPO ($CT::Text)))) {
      $x = [string]$t.Current.Name
      if ($x) { return $x.Trim() }
    }
  } catch { }
  return $n
}

# o que uma caixa de escolha está mostrando
function TextoDe($el) {
  $padrao = $null
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$padrao)) {
      $v = [string]$padrao.Current.Value
      if ($v -and -not (PareceNomeDeClasse $v)) { return $v.Trim() }
    }
  } catch { }
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern, [ref]$padrao)) {
      $sel = $padrao.Current.GetSelection()
      if ($sel.Length -gt 0) { return (TextoItem $sel[0]) }
    }
  } catch { }
  try {
    foreach ($t in $el.FindAll($FILHOS, (Cond $PROP_TIPO ($CT::Text)))) {
      $x = [string]$t.Current.Name
      if ($x) { return $x.Trim() }
    }
  } catch { }
  return ''
}

function EhAImpressora([string]$texto) {
  $t = ([string]$texto).Trim()
  if ($t -eq $IMPRESSORA) { return $true }
  foreach ($depois in ' (', ' -', ',', ' [') {
    if ($t.StartsWith($IMPRESSORA + $depois, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

function EscolheuAImpressora($combo) { return (EhAImpressora (TextoDe $combo)) }

# chama um método do UI Automation sem deixar o robô preso: se o clique abrir uma janela que segura a chamada, segue depois de $ms
function ChamarSemTravar($objeto, [string]$metodo, [int]$ms) {
  $ps = [PowerShell]::Create()
  [void]$ps.AddScript('param($o, $m) $o.$m()').AddArgument($objeto).AddArgument($metodo)
  $andamento = $ps.BeginInvoke()
  if ($andamento.AsyncWaitHandle.WaitOne($ms)) {
    try { [void]$ps.EndInvoke($andamento) } catch { }
    $ps.Dispose()
    return $true
  }
  return $false
}

function Clicar([int]$idProc, $el) {
  $padrao = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$padrao)) {
    [void](ChamarSemTravar $padrao 'Invoke' 6000)
    return
  }
  try { $el.SetFocus() } catch { }
  Start-Sleep -Milliseconds 200
  if ((ProcessoEmPrimeiroPlano) -in @(0, $idProc)) { [System.Windows.Forms.SendKeys]::SendWait(' ') }
}

function BotoesEm($raiz) {
  $lista = New-Object System.Collections.ArrayList
  foreach ($tipo in @($CT::Button, $CT::SplitButton)) {
    try { foreach ($b in $raiz.FindAll($DESCENDENTES, (Cond $PROP_TIPO $tipo))) { [void]$lista.Add($b) } } catch { }
  }
  return $lista.ToArray()
}

function EscolherBotao($botoes, [string]$padraoNome, [string]$excluir, [bool]$aceitarDesabilitado) {
  foreach ($b in @($botoes)) {
    if ($null -eq $b) { continue }
    try {
      $nome = (([string]$b.Current.Name) -replace '[&_]', '').Trim()
      if ($nome -notmatch $padraoNome) { continue }
      if ($excluir -and $nome -match $excluir) { continue }
      if ($b.Current.IsOffscreen) { continue }
      if ($aceitarDesabilitado -or $b.Current.IsEnabled) { return $b }
    } catch { }
  }
  return $null
}

function AcharBotaoEm($elementos, [string]$padraoNome, [string]$excluir, [bool]$aceitarDesabilitado) {
  foreach ($raiz in @($elementos)) {
    if ($null -eq $raiz) { continue }
    $b = EscolherBotao @(BotoesEm $raiz) $padraoNome $excluir $aceitarDesabilitado
    if ($b) { return $b }
  }
  return $null
}

function AcharBotao([int]$idProc, [string]$padraoNome) { return (AcharBotaoEm @(JanelasDoProcesso $idProc) $padraoNome '' $false) }

# o botão Imprimir mais perto da caixa da impressora: procura subindo a partir dela, sem sair da janela do programa
function BotaoImprimirPerto($combo) {
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  try { $atual = $walker.GetParent($combo) } catch { return $null }
  for ($nivel = 0; $nivel -lt 15 -and $null -ne $atual; $nivel++) {
    if (MesmoElemento $atual ($AE::RootElement)) { break }
    $botoes = @(BotoesEm $atual)
    $b = EscolherBotao $botoes $EXATO '' $true
    if (-not $b) { $b = EscolherBotao $botoes $COMECA $NAO_E_IMPRIMIR $true }
    if (-not $b) { $b = EscolherBotao $botoes '^(?i)ok$' '' $true }
    if ($b) { return $b }
    try { $atual = $walker.GetParent($atual) } catch { break }
  }
  return $null
}

# a caixa onde se escolhe a impressora (primeiro nas janelas de diálogo, a principal por último); ignora as já usadas
function AcharComboImpressora([int]$idProc, $ignorar) {
  $principal = JanelaPrincipalDoProcesso $idProc
  $dialogos = New-Object System.Collections.ArrayList
  $daPrincipal = New-Object System.Collections.ArrayList
  foreach ($j in @(JanelasDoProcesso $idProc)) {
    try { if ([int64]$j.Current.NativeWindowHandle -eq $principal) { [void]$daPrincipal.Add($j) } else { [void]$dialogos.Add($j) } } catch { }
  }
  $combos = New-Object System.Collections.ArrayList
  foreach ($j in (@($dialogos) + @($daPrincipal))) {
    try { foreach ($c in $j.FindAll($DESCENDENTES, (Cond $PROP_TIPO ($CT::ComboBox)))) { [void]$combos.Add($c) } } catch { }
  }
  foreach ($passo in 1, 2) {
    foreach ($c in $combos) {
      try {
        if (-not $c.Current.IsEnabled -or $c.Current.IsOffscreen) { continue }
        if (JaUsado $c $ignorar) { continue }
        if ($passo -eq 1 -and (TextoDe $c) -match '(?i)2844|zdesigner|tlp|impressora|printer|arquivo|robo') { return $c }
        if ($passo -eq 2 -and [string]$c.Current.Name -match '(?i)impressora|printer') { return $c }
      } catch { }
    }
  }
  return $null
}

# 1) abre a lista e escolhe o item (programas WPF, como o ZebraDesigner 3)
function EscolherNaLista($combo) {
  $abre = $null
  try {
    if (-not $combo.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$abre)) { return $false }
    $abre.Expand()
    Start-Sleep -Milliseconds 800
    foreach ($item in $combo.FindAll($DESCENDENTES, (Cond $PROP_TIPO ($CT::ListItem)))) {
      if (EhAImpressora (TextoItem $item)) {
        $escolhe = $null
        if ($item.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$escolhe)) { $escolhe.Select() }
        Start-Sleep -Milliseconds 500
        break
      }
    }
  } catch { }
  try { $abre.Collapse() } catch { }
  Start-Sleep -Milliseconds 400
  return (EscolheuAImpressora $combo)
}

# 2) caixa onde dá para escrever: escreve o nome
function EscreverNaCaixa($combo) {
  try {
    $valor = $null
    if ($combo.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valor) -and -not $valor.Current.IsReadOnly) {
      $valor.SetValue($IMPRESSORA)
      Start-Sleep -Milliseconds 500
      return (EscolheuAImpressora $combo)
    }
  } catch { }
  return $false
}

# 3) teclado, como uma pessoa: digita o nome e, se não der, desce a lista com as setas (nunca aperta Enter)
function EscolherPeloTeclado([int]$idProc, $combo) {
  try { $combo.SetFocus() } catch { return $false }
  Start-Sleep -Milliseconds 300
  if ((ProcessoEmPrimeiroPlano) -notin @(0, $idProc)) { return $false }
  [System.Windows.Forms.SendKeys]::SendWait($IMPRESSORA)
  Start-Sleep -Milliseconds 700
  if (EscolheuAImpressora $combo) { return $true }
  [System.Windows.Forms.SendKeys]::SendWait('{HOME}')
  Start-Sleep -Milliseconds 400
  for ($i = 0; $i -lt 40; $i++) {
    if (EscolheuAImpressora $combo) { return $true }
    if ((ProcessoEmPrimeiroPlano) -notin @(0, $idProc)) { return $false }
    $textoAntes = TextoDe $combo
    [System.Windows.Forms.SendKeys]::SendWait('{DOWN}')
    Start-Sleep -Milliseconds 400
    if ((TextoDe $combo) -eq $textoAntes) { break }
  }
  return (EscolheuAImpressora $combo)
}

# escolhe a "TLP 2844 - Robo" na caixa; só devolve verdadeiro se a caixa ficou mostrando ela.
# Fora do WPF, escolher pelo UI Automation muda só o que aparece (o programa continuaria com a impressora de antes): lá, só teclado.
function EscolherImpressora([int]$idProc, $combo) {
  if (EscolheuAImpressora $combo) { return $true }
  $quadro = ''
  try { $quadro = [string]$combo.Current.FrameworkId } catch { }
  if ($quadro -match '^(?i)(wpf|xaml)$') {
    if (EscolherNaLista $combo) { return $true }
    if (EscreverNaCaixa $combo) { return $true }
  }
  return (EscolherPeloTeclado $idProc $combo)
}

# espera o arquivo da impressão ficar pronto (tamanho parado e livre para ler)
function EsperarArquivo([string]$caminho, [int]$segundos) {
  $fim = (Get-Date).AddSeconds($segundos)
  $anterior = -1
  $iguais = 0
  while ((Get-Date) -lt $fim) {
    Start-Sleep -Milliseconds 500
    if (-not (Test-Path -LiteralPath $caminho)) { continue }
    try { $tam = (Get-Item -LiteralPath $caminho).Length } catch { continue }
    if ($tam -gt 0 -and $tam -eq $anterior) { $iguais++ } else { $iguais = 0 }
    $anterior = $tam
    if ($iguais -ge 3) {
      try { $fluxo = [System.IO.File]::Open($caminho, 'Open', 'Read', 'None'); $fluxo.Close(); return $true } catch { $iguais = 0 }
    }
  }
  return $false
}

# abre a janela de impressão, escolhe a "TLP 2844 - Robo" e imprime. Se o primeiro "Imprimir" só abriu outra janela de impressão,
# faz de novo nela. Nunca clica em Imprimir sem a "TLP 2844 - Robo" escolhida.
function ImprimirParaArquivo([int]$idProc, $janela) {
  if (Ativar $idProc $janela) { [System.Windows.Forms.SendKeys]::SendWait('^p') }
  $usadas = New-Object System.Collections.ArrayList
  for ($rodada = 1; $rodada -le 3; $rodada++) {
    $combo = $null
    if ($rodada -eq 1) {
      $combo = Esperar { AcharComboImpressora $idProc $usadas } 12
      if (-not $combo) {
        $botaoFaixa = AcharBotao $idProc $EXATO
        if ($botaoFaixa) {
          Write-Host '    abrindo pelo botão Imprimir...'
          Clicar $idProc $botaoFaixa
          $combo = Esperar { AcharComboImpressora $idProc $usadas } 12
        }
      }
      if (-not $combo) { throw 'ETAPA janela-imprimir | Não achei a janela de impressão (a caixa onde se escolhe a impressora).' }
    } else {
      $combo = Esperar { if (Test-Path -LiteralPath $SAIDA) { 'arquivo' } else { AcharComboImpressora $idProc $usadas } } 8
      if (-not $combo -or $combo -is [string]) { break }
    }
    [void]$usadas.Add($combo)
    Write-Host "    escolhendo a impressora $IMPRESSORA..."
    if (-not (EscolherImpressora $idProc $combo)) {
      if ($rodada -eq 1) { throw "ETAPA escolher-impressora | Não consegui escolher a impressora '$IMPRESSORA' na janela de impressão." }
      break
    }
    $botao = BotaoImprimirPerto $combo
    if (-not $botao) {
      if ($rodada -eq 1) { throw 'ETAPA botao-imprimir | Não achei o botão Imprimir perto da caixa da impressora.' }
      break
    }
    [void](Esperar { $botao.Current.IsEnabled } 10)
    # confere de novo logo antes de clicar: nunca imprime na impressora de verdade
    if (-not (EscolheuAImpressora $combo)) {
      if ($rodada -eq 1) { throw "ETAPA escolher-impressora | A impressora '$IMPRESSORA' não ficou escolhida." }
      break
    }
    Write-Host '    imprimindo para arquivo...'
    Clicar $idProc $botao
    if (EsperarArquivo $SAIDA 20) { return $true }
  }
  return (EsperarArquivo $SAIDA 25)
}

function NomeLivre([string]$dir, [string]$arquivo) {
  $limpo = $arquivo -replace '[\\/:*?"<>|]', '_'
  $destino = Join-Path $dir $limpo
  $i = 2
  while (Test-Path -LiteralPath $destino) {
    $destino = Join-Path $dir ([System.IO.Path]::GetFileNameWithoutExtension($limpo) + " ($i)" + [System.IO.Path]::GetExtension($limpo))
    $i++
  }
  return $destino
}

# fecha o ZebraDesigner respondendo "Não" se ele perguntar se quer salvar (a etiqueta fica como estava)
function FecharZebra([int]$idProc) {
  for ($t = 0; $t -lt 30; $t++) {
    try {
      $proc = Get-Process -Id $idProc -ErrorAction SilentlyContinue
      if (-not $proc) { return $true }
      $nao = AcharBotaoEm @(DialogosDoProcesso $idProc) $NAO_SALVAR '' $false
      if ($nao) { Clicar $idProc $nao; Start-Sleep -Milliseconds 800; continue }
      if ($t % 8 -eq 0) { [void]$proc.CloseMainWindow() }
    } catch { }
    Start-Sleep -Milliseconds 700
  }
  return $false
}

function FecharDepoisDeErro {
  if ($script:processoAtual) {
    if (-not (FecharZebra $script:processoAtual)) { Stop-Process -Id $script:processoAtual -Force -ErrorAction SilentlyContinue }
  }
  if ($script:processoZebra) { Get-Process -Name $script:processoZebra -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
  $script:processoAtual = 0
  Start-Sleep -Seconds 2
}

# ------------------------------------------------------------------------------------------------ impressora padrão
# a Estação de etiquetas imprime na impressora padrão: se o Windows trocar a padrão para a do robô, ela volta no fim
function ImpressoraPadrao {
  try { return [string](Get-CimInstance -ClassName Win32_Printer -Filter 'Default = TRUE' -ErrorAction Stop | Select-Object -First 1).Name } catch { return '' }
}

function DefinirPadrao([string]$nome) {
  try { (New-Object -ComObject WScript.Network).SetDefaultPrinter($nome); return $true } catch { return $false }
}

# durante o trabalho: se o Windows trocou a padrão para a do robô, volta na hora (a estação não pode imprimir no arquivo do robô)
function ConferirPadrao {
  if ($script:padraoAntes -and (ImpressoraPadrao) -ne $script:padraoAntes) { [void](DefinirPadrao $script:padraoAntes) }
}

function VoltarImpressoraPadrao {
  if (-not (Test-Path -LiteralPath $ARQ_PADRAO)) { return }
  $antes = [string](Get-Content -LiteralPath $ARQ_PADRAO -Encoding UTF8 | Select-Object -First 1)
  if ($antes -and (ImpressoraPadrao) -ne $antes) {
    if (DefinirPadrao $antes) { Write-Host "A impressora padrão voltou a ser '$antes'." }
    else { Write-Host "Atenção: a impressora padrão mudou. Volte para '$antes' em Impressoras e scanners (a estação imprime na padrão)." -ForegroundColor Yellow }
  }
  Remove-Item -LiteralPath $ARQ_PADRAO -Force -ErrorAction SilentlyContinue
}

# ------------------------------------------------------------------------------------------------ diagnóstico
function Despejar($el, [int]$nivel, $linhas) {
  if ($nivel -gt 16 -or $linhas.Count -gt 4000) { return }
  try {
    $c = $el.Current
    $valor = ''
    $vp = $null
    try { if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $valor = ' = "' + $vp.Current.Value + '"' } } catch { }
    $estado = ''
    if (-not $c.IsEnabled) { $estado += ' (desabilitado)' }
    if ($c.IsOffscreen) { $estado += ' (fora da tela)' }
    [void]$linhas.Add(('  ' * $nivel) + $c.ControlType.ProgrammaticName + ' | "' + $c.Name + '" | id=' + $c.AutomationId + ' | ' + $c.ClassName + ' | ' + $c.FrameworkId + $valor + $estado)
  } catch { return }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  try {
    $filho = $walker.GetFirstChild($el)
    while ($null -ne $filho) { Despejar $filho ($nivel + 1) $linhas; $filho = $walker.GetNextSibling($filho) }
  } catch { }
}

# guarda como estavam as janelas do ZebraDesigner quando algo deu errado (para ajustar o robô). Das outras janelas abertas,
# só o nome do programa (nada do que está nelas).
function GravarDiagnostico([int]$idProc, [string]$etapa, [string]$etiqueta, [string]$mensagem) {
  $linhas = New-Object System.Collections.ArrayList
  [void]$linhas.Add('Robô de etiquetas VJOY ' + $VERSAO + ' - diagnóstico de ' + (Get-Date).ToString('dd/MM/yyyy HH:mm:ss'))
  [void]$linhas.Add('Etiqueta: ' + $etiqueta)
  [void]$linhas.Add('Etapa: ' + $etapa + ' | ' + $mensagem)
  [void]$linhas.Add('Programa dos .nlbl: ' + $script:programaZebra)
  [void]$linhas.Add('Windows: ' + [Environment]::OSVersion.VersionString + ' | PowerShell ' + $PSVersionTable.PSVersion)
  try {
    $trabalhos = @(Get-PrintJob -PrinterName $IMPRESSORA -ErrorAction Stop)
    [void]$linhas.Add('Fila da ' + $IMPRESSORA + ': ' + $trabalhos.Count + ' trabalho(s)')
    foreach ($tb in $trabalhos) { [void]$linhas.Add('  ' + $tb.DocumentName + ' | ' + $tb.JobStatus) }
  } catch { [void]$linhas.Add('Fila da ' + $IMPRESSORA + ': não deu para ler') }
  [void]$linhas.Add('Arquivo ' + $SAIDA + ': ' + $(if (Test-Path -LiteralPath $SAIDA) { 'existe' } else { 'não existe' }))
  [void]$linhas.Add('')
  foreach ($w in $AE::RootElement.FindAll($FILHOS, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $processo = NomeDoProcesso $w.Current.ProcessId
      $doZebra = ($idProc -and $w.Current.ProcessId -eq $idProc) -or ($script:processoZebra -and $processo -eq $script:processoZebra) -or ((([string]$w.Current.Name) -match '(?i)zebra\s*designer') -and $processo -notmatch $NAO_SAO_ZEBRA)
      if ($doZebra) {
        [void]$linhas.Add("JANELA DO ZEBRADESIGNER: '" + $w.Current.Name + "' (processo " + $processo + ')')
        Despejar $w 1 $linhas
      } else {
        [void]$linhas.Add('outra janela aberta: programa ' + $processo)
      }
    } catch { }
  }
  $linhas | Out-File -FilePath $DIAGNOSTICO -Encoding UTF8
}

function LinhaRelatorio([string]$etiqueta, [string]$resultado, [string]$detalhe, [string]$prn) {
  $campos = @((Get-Date).ToString('dd/MM/yyyy HH:mm:ss'), $etiqueta, $resultado, $detalhe, $prn) | ForEach-Object { ([string]$_) -replace ';', ',' }
  Add-Content -LiteralPath $RELATORIO -Value ($campos -join ';') -Encoding UTF8
}

# ------------------------------------------------------------------------------------------------ uma etiqueta
function ConverterUma($arquivo, [string]$nomeSaida) {
  $nome = [System.IO.Path]::GetFileNameWithoutExtension($arquivo.FullName)
  if (Test-Path -LiteralPath $SAIDA) { Remove-Item -LiteralPath $SAIDA -Force }

  Write-Host '    abrindo no ZebraDesigner...'
  try { Start-Process -FilePath $arquivo.FullName } catch { throw ('ETAPA abrir | O Windows não abriu a etiqueta: ' + $_.Exception.Message) }
  $janela = Esperar { JanelaComAEtiqueta $nome } 90
  if (-not $janela) {
    $outra = AcharJanelaPrincipal $nome
    if ($outra) {
      $script:processoAtual = [int]$outra.Current.ProcessId
      throw 'ETAPA carregar | O ZebraDesigner abriu, mas o nome da etiqueta não apareceu na janela dele (pode haver um aviso aberto na tela).'
    }
    throw 'ETAPA abrir | O ZebraDesigner não abriu (esperei 90 segundos).'
  }
  $idProc = [int]$janela.Current.ProcessId
  $script:processoAtual = $idProc
  try { [void](Get-Process -Id $idProc).WaitForInputIdle(15000) } catch { }
  Start-Sleep -Seconds 2

  Write-Host '    abrindo a janela de impressão...'
  $imprimiu = ImprimirParaArquivo $idProc $janela
  ConferirPadrao
  if (-not $imprimiu) { throw "ETAPA arquivo | A impressão não gerou o arquivo $SAIDA." }

  $texto = [System.IO.File]::ReadAllText($SAIDA, [System.Text.Encoding]::GetEncoding(28591))
  if ($texto -notmatch '\^XA' -or $texto -notmatch '\^XZ') {
    throw "ETAPA conteudo | O arquivo gerado não é ZPL (a linguagem das Zebra). A '$IMPRESSORA' precisa usar o mesmo driver ZDesigner da TLP 2844."
  }
  $destino = NomeLivre $PRONTAS ($nomeSaida + '.prn')
  Move-Item -LiteralPath $SAIDA -Destination $destino

  Write-Host '    fechando o ZebraDesigner (sem salvar)...'
  if (-not (FecharZebra $idProc)) { Stop-Process -Id $idProc -Force -ErrorAction SilentlyContinue }
  [void](Esperar { -not (Get-Process -Id $idProc -ErrorAction SilentlyContinue) } 10)
  $script:processoAtual = 0
  Start-Sleep -Seconds 1
  return $destino
}

# ------------------------------------------------------------------------------------------------ começo
Write-Host ''
Write-Host "  ROBÔ DE ETIQUETAS VJOY - $VERSAO" -ForegroundColor Cyan
Write-Host '  Converte as etiquetas .nlbl em .prn pelo próprio ZebraDesigner: imprime cada uma na "TLP 2844 - Robo", que grava em arquivo.'
Write-Host ''

if (-not (Get-Command Get-Printer -ErrorAction SilentlyContinue)) { Parar 'Este Windows não tem os comandos de impressora que o robô usa (precisa do Windows 10 ou 11).' }

# 1) a impressora que grava em arquivo
$objImpressora = $null
try { $objImpressora = Get-Printer -Name $IMPRESSORA -ErrorAction Stop } catch { }
if (-not $objImpressora) { Parar "Não achei a impressora '$IMPRESSORA'. Rode antes o '1-Preparar-impressora.bat'." }
if ($objImpressora.PortName -ne $SAIDA) { Parar "A impressora '$IMPRESSORA' não está gravando em $SAIDA. Rode de novo o '1-Preparar-impressora.bat'." }
New-Item -ItemType Directory -Force -Path $PASTA_ROBO, $PRONTAS | Out-Null
try { Get-PrintJob -PrinterName $IMPRESSORA -ErrorAction Stop | Remove-PrintJob -ErrorAction SilentlyContinue } catch { }
VoltarImpressoraPadrao

# 2) o programa que abre os .nlbl
$script:programaZebra = ProgramaDoNlbl
if ($script:programaZebra) {
  $base = [System.IO.Path]::GetFileNameWithoutExtension($script:programaZebra)
  if ($base -notmatch '(?i)^(rundll32|dllhost|openwith|explorer|notepad|applicationframehost)$') { $script:processoZebra = $base }
}
if ($script:programaZebra -match '(?i)zebra|designer|nicelabel') { Write-Host ('Programa que abre os .nlbl: ' + $script:programaZebra) }
else {
  Write-Host 'Aviso: não confirmei que o Windows abre os .nlbl com o ZebraDesigner. Se a primeira etiqueta não abrir nele, dê dois cliques numa .nlbl, escolha o ZebraDesigner e marque "Sempre usar este aplicativo".' -ForegroundColor Yellow
}

# 3) o ZebraDesigner precisa estar fechado
if (AcharJanelaPrincipal '') {
  Write-Host 'O ZebraDesigner está aberto. Salve o que precisar e feche ele.' -ForegroundColor Yellow
  [void](Read-Host 'Depois de fechar, aperte Enter')
  if (AcharJanelaPrincipal '') { Parar 'O ZebraDesigner continua aberto. Feche ele e rode o robô de novo.' }
}

# 4) a pasta com as etiquetas
if (-not $Pasta) {
  Write-Host 'Escolha a pasta das etiquetas na janela que abriu.'
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = 'Escolha a pasta com as etiquetas .nlbl (as subpastas também entram)'
  $dlg.ShowNewFolderButton = $false
  $dono = New-Object System.Windows.Forms.Form
  $dono.TopMost = $true
  $escolha = $dlg.ShowDialog($dono)
  $dono.Dispose()
  if ($escolha -ne [System.Windows.Forms.DialogResult]::OK) { Parar 'Nenhuma pasta escolhida.' }
  $Pasta = $dlg.SelectedPath
}
if (-not (Test-Path -LiteralPath $Pasta)) { Parar "Não achei a pasta $Pasta." }
$arquivos = @(Get-ChildItem -LiteralPath $Pasta -Recurse -File -Filter '*.nlbl' -ErrorAction SilentlyContinue | Sort-Object FullName)
if ($arquivos.Count -eq 0) { Parar "Não há etiquetas .nlbl em $Pasta." }

# nome do .prn: o da etiqueta; nomes repetidos em pastas diferentes ganham o nome da pasta na frente
$contagem = @{}
foreach ($a in $arquivos) { $contagem[$a.BaseName] = 1 + [int]$contagem[$a.BaseName] }
$nomesDeSaida = @{}
foreach ($a in $arquivos) {
  $nomeSaida = $a.BaseName
  if ($contagem[$a.BaseName] -gt 1) { $nomeSaida = $a.Directory.Name + ' - ' + $a.BaseName }
  $nomesDeSaida[$a.FullName] = $nomeSaida
}

$jaFeitas = @{}
if (Test-Path -LiteralPath $FEITAS) { foreach ($linha in @(Get-Content -LiteralPath $FEITAS -Encoding UTF8)) { if ($linha) { $jaFeitas[$linha] = $true } } }
$fila = @($arquivos | Where-Object { -not $jaFeitas.ContainsKey($_.FullName) })
Write-Host "Achei $($arquivos.Count) etiqueta(s) em $Pasta; $($fila.Count) ainda não convertida(s)."
if ($fila.Count -eq 0) { Write-Host "Todas já foram convertidas. Os arquivos estão em $PRONTAS." -ForegroundColor Green; exit 0 }

# 5) teste ou todas
$resposta = Read-Host 'Digite T para testar com 3 etiquetas ou A para converter todas'
$teste = $resposta -match '^\s*[Tt]'
if ($teste) { $fila = @($fila | Select-Object -First 3) }
elseif ($resposta -notmatch '^\s*[Aa]') { Parar 'Nada foi feito.' }

if (-not (Test-Path -LiteralPath $RELATORIO)) { 'data;etiqueta;resultado;detalhe;arquivo_prn' | Out-File -FilePath $RELATORIO -Encoding UTF8 }
$script:padraoAntes = ImpressoraPadrao
if ($script:padraoAntes -eq $IMPRESSORA) { $script:padraoAntes = '' }
if ($script:padraoAntes) { $script:padraoAntes | Out-File -FilePath $ARQ_PADRAO -Encoding UTF8 }
if ($script:temWin32) { try { [void][VJoyRobo.Win32]::SetThreadExecutionState([uint32]2147483651) } catch { } }   # não dormir nem apagar a tela
Write-Host ''
Write-Host 'Não use o mouse nem o teclado enquanto o robô trabalha (cerca de meio minuto por etiqueta). Para parar: feche esta janela.' -ForegroundColor Yellow
Write-Host 'Começando em 5 segundos...'
Start-Sleep -Seconds 5

$ok = 0; $erros = 0; $seguidos = 0; $n = 0
try {
  foreach ($a in $fila) {
    $n++
    Write-Host ('[{0}/{1}] {2}' -f $n, $fila.Count, ($a.Directory.Name + '\' + $a.Name)) -ForegroundColor Cyan
    try {
      $prn = ConverterUma $a ($nomesDeSaida[$a.FullName])
      Add-Content -LiteralPath $FEITAS -Value $a.FullName -Encoding UTF8
      LinhaRelatorio $a.FullName 'ok' '' $prn
      Write-Host ('    pronta: ' + $prn) -ForegroundColor Green
      $ok++; $seguidos = 0
    } catch {
      $msg = [string]$_.Exception.Message
      $etapa = 'desconhecida'
      if ($msg -match '^ETAPA ([\w-]+) \| (.*)$') { $etapa = $Matches[1]; $msg = $Matches[2] }
      Write-Host ('    não deu: ' + $msg) -ForegroundColor Red
      Write-Host '    gravando o diagnóstico (pode levar alguns segundos)...'
      try { GravarDiagnostico $script:processoAtual $etapa $a.FullName $msg } catch { }
      LinhaRelatorio $a.FullName 'erro' ($etapa + ': ' + $msg) ''
      $erros++; $seguidos++
      FecharDepoisDeErro
      ConferirPadrao
      if ($teste -or $seguidos -ge 2) {
        Write-Host ''
        Write-Host "Parei para não repetir o mesmo erro. Mande aqui na conversa o arquivo $DIAGNOSTICO (e o $RELATORIO)." -ForegroundColor Yellow
        break
      }
    }
  }
} finally {
  VoltarImpressoraPadrao
  if ($script:temWin32) { try { [void][VJoyRobo.Win32]::SetThreadExecutionState([uint32]2147483648) } catch { } }
}

Write-Host ''
Write-Host ('Convertidas agora: {0}   Com erro: {1}' -f $ok, $erros) -ForegroundColor Cyan
if ($ok -gt 0) {
  Write-Host "Os .prn estão em $PRONTAS. No sistema: Etiquetas -> Térmica -> Enviar etiquetas -> escolha os arquivos dessa pasta."
  if ($teste) { Write-Host 'Confira as 3 no sistema (produto ligado e prévia igual à do ZebraDesigner). Se estiverem certas, rode de novo e digite A.' -ForegroundColor Green }
  try { Invoke-Item -LiteralPath $PRONTAS } catch { }
}
Write-Host "Relatório: $RELATORIO"
