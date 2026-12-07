# Robô de hospedagem VJOY Estoque (versão 1, 04/12/2026)
#
# Coloca o sistema no ar de graça: envia o código para o GitHub, cria (ou atualiza) o servidor no Render
# ligado ao banco do Supabase e, se a pessoa quiser, copia os dados antigos da Railway (variável MIGRAR_DE).
# Rode pelo INICIAR-ROBO.bat, com a pasta "sistema\vjoy-estoque" ao lado deste arquivo.
#
# Fica com a pessoa: entrar nas contas, criar as chaves do GitHub e do Render e colar a senha do banco.
# Chaves e senhas ficam só na memória enquanto o robô roda e vão direto para o GitHub e o Render.
# Neste computador o robô grava só o RESULTADO.txt, sem chaves nem senhas.
#
# APIs: GitHub REST (git/trees, git/commits, git/refs: um commit só com todos os arquivos) e
# Render API v1 (owners, services, env-vars, deploys, logs).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
try { [Net.WebRequest]::DefaultWebProxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials } catch { }
try { $Host.UI.RawUI.WindowTitle = 'Robô de hospedagem VJOY' } catch { }

$Config = [ordered]@{
  Versao          = '04/12/2026'
  SupabaseProjeto = 'aahkqalevhjtlrpvcpzw'
  EnderecoBanco   = 'postgresql://postgres.aahkqalevhjtlrpvcpzw:[YOUR-PASSWORD]@aws-1-us-east-2.pooler.supabase.com:5432/postgres'
  NomeServico     = 'vjoy-estoque'
  Regiao          = 'ohio'
  PastaNoRepo     = 'vjoy-estoque'
  NomeRepoNovo    = 'vjoy-estoque-sistema'
  CaminhoSaude    = '/api/saude'
  Fuso            = 'America/Sao_Paulo'
}
$ApiGit = 'https://api.github.com'
$ApiRender = 'https://api.render.com/v1'
$PastaRobo = $PSScriptRoot
$PastaCodigo = Join-Path $PastaRobo 'sistema\vjoy-estoque'
$Utf8Estrito = New-Object System.Text.UTF8Encoding($false, $true)
# variáveis que só servem para o primeiro início (cópia da Railway e primeiro admin); saem do Render depois
$VarsTemporarias = @('MIGRAR_DE', 'MIGRAR_LOGIN', 'MIGRAR_SENHA', 'MIGRAR_FORCAR', 'ADMIN_LOGIN', 'ADMIN_SENHA')

# ---------------------------------------------------------------- tela

function Msg-Titulo([string]$texto) {
  Write-Host ''
  Write-Host ('=' * 78) -ForegroundColor DarkCyan
  Write-Host ('  ' + $texto) -ForegroundColor Cyan
  Write-Host ('=' * 78) -ForegroundColor DarkCyan
}
function Msg-Info([string]$texto) { Write-Host ('  ' + $texto) }
function Msg-Ok([string]$texto) { Write-Host ('  [OK] ' + $texto) -ForegroundColor Green }
function Msg-Aviso([string]$texto) { Write-Host ('  [!] ' + $texto) -ForegroundColor Yellow }
function Msg-Erro([string]$texto) { Write-Host ('  [X] ' + $texto) -ForegroundColor Red }
function Msg-Hora([string]$texto) { Write-Host ('  [' + (Get-Date).ToString('HH:mm') + '] ' + $texto) }

function Esperar-Enter([string]$texto) {
  [void](Read-Host -Prompt ('  ' + $texto))
}

function Perguntar-Segredo([string]$texto) {
  $seguro = Read-Host -Prompt ('  ' + $texto) -AsSecureString
  $ponteiro = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  $claro = ''
  try {
    $claro = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ponteiro)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ponteiro)
  }
  if ($null -eq $claro) { return '' }
  return $claro.Trim()
}

function Perguntar-SimNao([string]$texto) {
  while ($true) {
    $resposta = ([string](Read-Host -Prompt ('  ' + $texto + ' [S/N]'))).Trim().ToUpper()
    if ($resposta -eq 'S' -or $resposta -eq 'SIM') { return $true }
    if ($resposta -eq 'N' -or $resposta -eq 'NAO' -or $resposta -eq 'NÃO') { return $false }
    Msg-Info 'Digite S para sim ou N para não.'
  }
}

function Perguntar-Opcao([string]$texto, [string[]]$validas) {
  while ($true) {
    $resposta = ([string](Read-Host -Prompt ('  ' + $texto))).Trim()
    if ($validas -contains $resposta) { return $resposta }
    Msg-Info ('Digite ' + ($validas -join ' ou ') + '.')
  }
}

function Abrir-Pagina([string]$endereco) {
  Write-Host ('  Abrindo no navegador: ' + $endereco) -ForegroundColor DarkGray
  try { Start-Process $endereco } catch { Msg-Aviso 'Não consegui abrir o navegador sozinho. Copie o endereço acima e cole no navegador.' }
}

# ---------------------------------------------------------------- internet

function Ler-Texto($resposta) {
  try {
    $fluxo = $resposta.RawContentStream
    if ($null -ne $fluxo -and $fluxo.Length -gt 0) { return [Text.Encoding]::UTF8.GetString($fluxo.ToArray()) }
  } catch { }
  try { return [string]$resposta.Content } catch { return '' }
}

function Chamar-HttpUmaVez([string]$Metodo, [string]$Url, [hashtable]$Cabecalhos, [string]$CorpoJson, [int]$Tempo) {
  $parametros = @{ Method = $Metodo; Uri = $Url; Headers = $Cabecalhos; UseBasicParsing = $true; TimeoutSec = $Tempo; UserAgent = 'RoboHospedagemVJOY/1' }
  if ($CorpoJson) {
    $parametros['Body'] = [Text.Encoding]::UTF8.GetBytes($CorpoJson)
    $parametros['ContentType'] = 'application/json; charset=utf-8'
  }
  try {
    $resposta = Invoke-WebRequest @parametros
    $texto = Ler-Texto $resposta
    $dados = $null
    if ($texto -and $texto.Trim()) { try { $dados = ConvertFrom-Json -InputObject $texto } catch { $dados = $null } }
    return [pscustomobject]@{ Ok = $true; Status = [int]$resposta.StatusCode; Dados = $dados; Texto = $texto; Cabecalhos = $resposta.Headers; Erro = '' }
  } catch {
    $falha = $_
    $status = 0
    try { if ($falha.Exception.Response) { $status = [int]$falha.Exception.Response.StatusCode } } catch { }
    $texto = ''
    try { if ($falha.ErrorDetails -and $falha.ErrorDetails.Message) { $texto = [string]$falha.ErrorDetails.Message } } catch { }
    if (-not $texto) {
      try {
        if ($falha.Exception.Response) {
          $leitor = New-Object System.IO.StreamReader($falha.Exception.Response.GetResponseStream(), [Text.Encoding]::UTF8)
          $texto = $leitor.ReadToEnd()
        }
      } catch { }
    }
    $dados = $null
    if ($texto) { try { $dados = ConvertFrom-Json -InputObject $texto } catch { $dados = $null } }
    return [pscustomobject]@{ Ok = $false; Status = $status; Dados = $dados; Texto = $texto; Cabecalhos = $null; Erro = [string]$falha.Exception.Message }
  }
}

# Repete sozinho falhas passageiras (sem internet, 429, 5xx e o limite de envios do GitHub). -SemRepetir: só uma vez
# (para pedidos que criam coisas: repetir às cegas poderia criar em dobro).
function Chamar-Http {
  param(
    [string]$Metodo = 'GET',
    [string]$Url,
    [hashtable]$Cabecalhos = @{},
    [string]$CorpoJson = '',
    [int]$Tempo = 120,
    [switch]$SemRepetir
  )
  $vez = 0
  while ($true) {
    $vez++
    $res = Chamar-HttpUmaVez -Metodo $Metodo -Url $Url -Cabecalhos $Cabecalhos -CorpoJson $CorpoJson -Tempo $Tempo
    if ($res.Ok -or $SemRepetir -or $vez -ge 4) { return $res }
    $limiteGitHub = ($res.Status -eq 403 -and ([string]$res.Texto) -match 'secondary rate limit|abuse')
    $passageira = ($res.Status -eq 0 -or $res.Status -eq 429 -or $res.Status -ge 500)
    if (-not ($limiteGitHub -or $passageira)) { return $res }
    $espera = 5 * $vez
    if ($limiteGitHub) { $espera = 60 }
    Msg-Aviso ('Falha passageira (' + $res.Status + '). Tentando de novo em ' + $espera + ' segundos...')
    Start-Sleep -Seconds $espera
  }
}

function Resumo-Erro($res) {
  $msg = ''
  try { if ($res.Dados -and $res.Dados.message) { $msg = ([string](@($res.Dados.message) -join ' ')).Trim() } } catch { }
  if (-not $msg -and $res.Texto) { $msg = [string]$res.Texto }
  if (-not $msg -and $res.Erro) { $msg = [string]$res.Erro }
  $msg = ($msg -replace '\s+', ' ').Trim()
  if ($msg.Length -gt 300) { $msg = $msg.Substring(0, 300) + '...' }
  if ($res.Status) { return ('(HTTP ' + $res.Status + ') ' + $msg) }
  return $msg
}

function Ler-Cabecalho($res, [string]$nome) {
  if ($null -eq $res.Cabecalhos) { return '' }
  try {
    foreach ($chave in @($res.Cabecalhos.Keys)) {
      if ([string]$chave -eq $nome) { return [string](@($res.Cabecalhos[$chave]) -join ',') }
    }
  } catch { }
  return ''
}

# ---------------------------------------------------------------- JSON e arquivos

function Json-Texto([string]$s) {
  $t = $s.Replace('\', '\\').Replace('"', '\"').Replace("`r", '\r').Replace("`n", '\n').Replace("`t", '\t')
  if ($t -match '[\x00-\x08\x0b\x0c\x0e-\x1f]') {
    $sb = New-Object System.Text.StringBuilder
    foreach ($ch in $t.ToCharArray()) {
      $codigo = [int]$ch
      if ($codigo -lt 32) { [void]$sb.Append('\u' + $codigo.ToString('x4')) } else { [void]$sb.Append($ch) }
    }
    $t = $sb.ToString()
  }
  return '"' + $t + '"'
}

function Para-Json($valor) {
  if ($null -eq $valor) { return 'null' }
  if ($valor -is [string]) { return (Json-Texto $valor) }
  if ($valor -is [bool]) { if ($valor) { return 'true' } else { return 'false' } }
  if ($valor -is [int] -or $valor -is [long]) { return [string]$valor }
  if ($valor -is [System.Collections.IDictionary]) {
    $partes = New-Object 'System.Collections.Generic.List[string]'
    foreach ($chave in @($valor.Keys)) { $partes.Add((Json-Texto ([string]$chave)) + ':' + (Para-Json $valor[$chave])) }
    return '{' + ($partes -join ',') + '}'
  }
  if ($valor -is [System.Collections.IEnumerable]) {
    $partes = New-Object 'System.Collections.Generic.List[string]'
    foreach ($item in $valor) { $partes.Add((Para-Json $item)) }
    return '[' + ($partes -join ',') + ']'
  }
  return (Json-Texto ([string]$valor))
}

# SHA-1 do git para um arquivo ("blob <tamanho>\0" + conteúdo): igual ao que o GitHub mostra; serve para pular o que não mudou
function Sha-Git([byte[]]$bytes) {
  $cabeca = [Text.Encoding]::ASCII.GetBytes('blob ' + $bytes.Length + [char]0)
  $sha1 = [System.Security.Cryptography.SHA1]::Create()
  try {
    [void]$sha1.TransformBlock($cabeca, 0, $cabeca.Length, $null, 0)
    [void]$sha1.TransformFinalBlock($bytes, 0, $bytes.Length)
    return ([BitConverter]::ToString($sha1.Hash).Replace('-', '').ToLower())
  } finally {
    try { $sha1.Dispose() } catch { }
  }
}

# Texto UTF-8 sem BOM vai direto no pedido; o resto (imagens, arquivos com BOM) vai como blob em base64, sem mudar nenhum byte
function Texto-Utf8([byte[]]$bytes) {
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191) { return $null }
  if ([Array]::IndexOf($bytes, [byte]0) -ge 0) { return $null }
  try { return $Utf8Estrito.GetString($bytes) } catch { return $null }
}

# Data em UTC a partir do texto ISO da API (ou de uma data pronta). $null se não der para ler.
function Ler-Data($valor) {
  if ($null -eq $valor) { return $null }
  if ($valor -is [DateTime]) { return $valor.ToUniversalTime() }
  $data = [DateTime]::MinValue
  $estilo = [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal
  if ([DateTime]::TryParse([string]$valor, [Globalization.CultureInfo]::InvariantCulture, $estilo, [ref]$data)) { return $data }
  return $null
}

function Gerar-Segredo([int]$tamanho) {
  $bytes = New-Object byte[] $tamanho
  $gerador = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $gerador.GetBytes($bytes)
  return ([BitConverter]::ToString($bytes).Replace('-', '').ToLower())
}

# ---------------------------------------------------------------- passos com a pessoa

function Passo-GitHub {
  Msg-Titulo 'PASSO 1 de 4 - Chave do GitHub (para o robô enviar o sistema)'
  Msg-Info 'Vou abrir o GitHub na página de criar uma chave, já preenchida.'
  Msg-Info '  1. Entre na sua conta do GitHub, se ele pedir (e confirme a senha, se pedir de novo).'
  Msg-Info '  2. Desça até o fim da página e clique no botão verde "Generate token".'
  Msg-Info '  3. Copie o código que aparece (começa com ghp_). Ele só aparece uma vez.'
  Msg-Info 'A chave vence sozinha em 30 dias.'
  Msg-Info 'Se cair em outra página: Settings > Developer settings > Personal access tokens > Tokens (classic)'
  Msg-Info '> Generate new token (classic), marque "repo" e clique em "Generate token".'
  Esperar-Enter 'Aperte ENTER para abrir o GitHub'
  Abrir-Pagina 'https://github.com/settings/tokens/new?scopes=repo&description=Robo%20VJOY%20Estoque'
  while ($true) {
    $chave = Perguntar-Segredo 'Cole a chave aqui (Ctrl+V ou botão direito do mouse) e aperte ENTER'
    if (-not $chave) { continue }
    $cab = @{ Authorization = ('Bearer ' + $chave) }
    $r = Chamar-Http -Metodo 'GET' -Url ($ApiGit + '/user') -Cabecalhos $cab
    if ($r.Ok -and $r.Dados -and $r.Dados.login) {
      $escopos = Ler-Cabecalho $r 'X-OAuth-Scopes'
      if ($escopos -and ($escopos -notmatch '(^|,)\s*repo\s*(,|$)')) {
        Msg-Aviso 'Essa chave está sem a opção "repo". Crie outra pelo link acima (ela já vem marcada) e cole aqui.'
        continue
      }
      Msg-Ok ('Conta do GitHub: ' + $r.Dados.login)
      return @{ Cab = $cab; Login = [string]$r.Dados.login }
    }
    if ($r.Status -eq 401) { Msg-Aviso 'O GitHub não aceitou essa chave. Copie de novo o código inteiro (começa com ghp_).' }
    else { Msg-Aviso ('Não consegui falar com o GitHub. ' + (Resumo-Erro $r)) }
  }
}

function Pedir-SenhaBanco {
  while ($true) {
    $senha = Perguntar-Segredo 'Cole a senha do banco e aperte ENTER (ou N para criar outra)'
    if ($senha -ceq 'N' -or $senha -ceq 'n') {
      Msg-Info 'No Supabase: clique em "Reset database password" e depois em "Generate a password".'
      Msg-Info 'Copie a senha, guarde num lugar seguro e clique em "Reset password". Depois cole aqui.'
      Msg-Info '(Se a página abrir em outro lugar: Project Settings > Database > Reset database password.)'
      Abrir-Pagina ('https://supabase.com/dashboard/project/' + $Config.SupabaseProjeto + '/database/settings')
      continue
    }
    if ($senha.Length -lt 6) { Msg-Aviso 'Essa senha parece curta demais. Cole de novo.'; continue }
    Msg-Ok ('Senha recebida (' + $senha.Length + ' caracteres). O robô confere ela quando o sistema ligar.')
    return $senha
  }
}

function Passo-Supabase {
  Msg-Titulo 'PASSO 2 de 4 - Senha do banco no Supabase'
  Msg-Info 'É a senha que você criou junto com o projeto vjoy-estoque no Supabase ("Database Password").'
  Msg-Info 'Não tem ela guardada? Digite N e aperte ENTER: eu abro o Supabase para você criar outra.'
  return (Pedir-SenhaBanco)
}

function Perguntar-SenhaAdmin {
  Msg-Info ''
  Msg-Info 'O sistema novo começa com o usuário "admin". Crie a senha dele (é com ela que você entra).'
  Msg-Info '(Se o sistema no Supabase já tiver usuários, esta senha não é usada e valem os usuários de antes.)'
  while ($true) {
    $primeira = Perguntar-Segredo 'Senha do admin (pelo menos 6 caracteres)'
    if ($primeira.Length -lt 6) { Msg-Aviso 'Curta demais. Use pelo menos 6 caracteres.'; continue }
    $segunda = Perguntar-Segredo 'Digite a mesma senha de novo'
    if ($primeira -cne $segunda) { Msg-Aviso 'As duas não ficaram iguais. Vamos de novo.'; continue }
    Msg-Ok 'Senha do admin anotada. Depois de entrar, dá para trocar no próprio sistema.'
    return $primeira
  }
}

function Limpar-EnderecoBanco([string]$s) {
  $t = $s.Trim().Trim('"').Trim("'").Trim()
  $i = $t.IndexOf('postgres')
  if ($i -gt 0) { $t = $t.Substring($i) }
  return $t
}

function Partes-EnderecoBanco([string]$s) {
  if ($s -notmatch '^postgres(ql)?://') { return $null }
  try { $u = New-Object System.Uri($s) } catch { return $null }
  if (-not $u.Host) { return $null }
  $porta = $u.Port
  if ($porta -le 0) { $porta = 5432 }
  return @{ Servidor = [string]$u.Host; Porta = [int]$porta }
}

# Pergunta de abertura do Postgres (SSLRequest): qualquer banco ligado responde S ou N na hora. Não manda senha nenhuma.
function Testar-Postgres([string]$servidor, [int]$porta) {
  $cliente = New-Object System.Net.Sockets.TcpClient
  try {
    $conexao = $cliente.BeginConnect($servidor, $porta, $null, $null)
    if (-not $conexao.AsyncWaitHandle.WaitOne(10000)) { return 'sem resposta em 10 segundos' }
    $cliente.EndConnect($conexao)
    $fluxo = $cliente.GetStream()
    $fluxo.ReadTimeout = 10000
    [byte[]]$pedidoSsl = 0, 0, 0, 8, 4, 210, 22, 47
    $fluxo.Write($pedidoSsl, 0, $pedidoSsl.Length)
    $primeiro = $fluxo.ReadByte()
    if ($primeiro -eq 83 -or $primeiro -eq 78) { return 'ok' }
    return 'a conexão fechou sem resposta do banco'
  } catch {
    $ex = $_.Exception
    while ($ex.InnerException) { $ex = $ex.InnerException }
    return ('erro: ' + $ex.Message)
  } finally {
    try { $cliente.Close() } catch { }
  }
}

function Passo-Railway {
  Msg-Titulo 'PASSO 3 de 4 - Dados antigos da Railway'
  Msg-Info 'O robô pode copiar tudo do banco antigo da Railway (usuários, produtos, estoque, pedidos...).'
  Msg-Info 'Só funciona com o banco de lá ligado. Sem a cópia, o sistema começa vazio, com o usuário admin.'
  if (-not (Perguntar-SimNao 'Quer trazer os dados antigos da Railway?')) {
    return @{ Url = ''; SenhaAdmin = (Perguntar-SenhaAdmin) }
  }
  Msg-Info 'Vou abrir a Railway. Lá:'
  Msg-Info '  1. Entre na sua conta e abra o projeto do sistema.'
  Msg-Info '  2. Clique no quadro "Postgres" (o banco) e depois na aba "Variables".'
  Msg-Info '  3. Na linha DATABASE_PUBLIC_URL, clique no ícone de copiar.'
  Msg-Info '     É a DATABASE_PUBLIC_URL (tem rlwy.net no meio), não a DATABASE_URL.'
  Esperar-Enter 'Aperte ENTER para abrir a Railway'
  Abrir-Pagina 'https://railway.com/dashboard'
  while ($true) {
    $endereco = Perguntar-Segredo 'Cole o DATABASE_PUBLIC_URL e aperte ENTER (ou N para seguir sem os dados antigos)'
    if ($endereco -ceq 'N' -or $endereco -ceq 'n') { return @{ Url = ''; SenhaAdmin = (Perguntar-SenhaAdmin) } }
    $endereco = Limpar-EnderecoBanco $endereco
    $partes = Partes-EnderecoBanco $endereco
    if ($null -eq $partes) { Msg-Aviso 'Isso não parece o endereço do banco (ele começa com postgresql://). Copie de novo.'; continue }
    if ($partes.Servidor -like '*.railway.internal') {
      Msg-Aviso 'Esse é o DATABASE_URL, o endereço interno (só funciona dentro da Railway). Copie o DATABASE_PUBLIC_URL.'
      continue
    }
    while ($true) {
      Msg-Info ('Testando o banco da Railway (' + $partes.Servidor + ':' + $partes.Porta + ')...')
      $teste = Testar-Postgres $partes.Servidor $partes.Porta
      if ($teste -eq 'ok') {
        Msg-Ok 'O banco da Railway respondeu. A cópia acontece quando o sistema novo ligar.'
        return @{ Url = $endereco; SenhaAdmin = '' }
      }
      Msg-Aviso ('O banco da Railway não respondeu (' + $teste + ').')
      Msg-Info 'Quando o plano acaba, a Railway desliga o banco. Os dados continuam lá, mas só dá para copiar com'
      Msg-Info 'ele ligado: na Railway, clique no Postgres e em "Restart" (ou "Redeploy"). Se ela pedir assinatura,'
      Msg-Info 'é o plano Hobby (US$ 5 por mês): a decisão é sua, e dá para cancelar depois da cópia.'
      Msg-Info 'Também pode ser a rede deste computador bloqueando a porta do banco (o Render não tem esse bloqueio).'
      Msg-Info '  [1] Já liguei o banco: testar de novo'
      Msg-Info '  [2] Seguir assim mesmo (o Render tenta copiar quando ligar; se não der, o robô avisa)'
      Msg-Info '  [3] Seguir sem os dados antigos (o sistema começa vazio)'
      $opcao = Perguntar-Opcao 'Digite 1, 2 ou 3 e aperte ENTER' @('1', '2', '3')
      if ($opcao -eq '2') { return @{ Url = $endereco; SenhaAdmin = '' } }
      if ($opcao -eq '3') {
        Msg-Aviso 'Combinado. Depois que o sistema novo tiver uso, trazer os dados da Railway só apagando os novos.'
        return @{ Url = ''; SenhaAdmin = (Perguntar-SenhaAdmin) }
      }
    }
  }
}

function Passo-Render {
  Msg-Titulo 'PASSO 4 de 4 - Chave do Render (para o robô criar o servidor)'
  Msg-Info 'Vou abrir o Render na página das chaves (API Keys).'
  Msg-Info '  1. Entre na sua conta. Se ainda não tiver, crie com o botão "GitHub" (grátis, sem cartão).'
  Msg-Info '  2. Clique em "Create API Key", escreva robo no nome e confirme.'
  Msg-Info '  3. Copie a chave (começa com rnd_).'
  Msg-Info 'Se não abrir nas chaves: clique na sua foto (em cima, à direita) > Account Settings > API Keys.'
  Esperar-Enter 'Aperte ENTER para abrir o Render'
  Abrir-Pagina 'https://dashboard.render.com/u/settings#api-keys'
  while ($true) {
    $chave = Perguntar-Segredo 'Cole a chave do Render e aperte ENTER'
    if (-not $chave) { continue }
    $cab = @{ Authorization = ('Bearer ' + $chave) }
    $r = Chamar-Http -Metodo 'GET' -Url ($ApiRender + '/owners?limit=20') -Cabecalhos $cab
    if ($r.Ok) {
      $donos = @(@($r.Dados) | ForEach-Object { if ($_.owner) { $_.owner } else { $_ } } | Where-Object { $_ -and $_.id })
      if ($donos.Count -eq 0) { Msg-Aviso 'O Render não mostrou nenhuma conta para essa chave. Confira e cole de novo.'; continue }
      $dono = $donos[0]
      if ($donos.Count -gt 1) {
        Msg-Info 'Essa chave dá acesso a mais de um espaço (workspace) no Render:'
        for ($i = 0; $i -lt $donos.Count; $i++) { Msg-Info ('  [' + ($i + 1) + '] ' + $donos[$i].name) }
        $numeros = @(1..$donos.Count | ForEach-Object { [string]$_ })
        $escolha = [int](Perguntar-Opcao 'Em qual criar o servidor? Digite o número e aperte ENTER' $numeros)
        $dono = $donos[$escolha - 1]
      }
      Msg-Ok ('Conta do Render: ' + $dono.name)
      return @{ Cab = $cab; DonoId = [string]$dono.id }
    }
    if ($r.Status -eq 401 -or $r.Status -eq 403) { Msg-Aviso 'O Render não aceitou essa chave. Copie de novo (começa com rnd_).' }
    else { Msg-Aviso ('Não consegui falar com o Render. ' + (Resumo-Erro $r)) }
  }
}

# ---------------------------------------------------------------- GitHub

function Achar-Repositorio($git) {
  Msg-Info 'Procurando o repositório do sistema na sua conta do GitHub...'
  $todos = New-Object 'System.Collections.Generic.List[object]'
  for ($pagina = 1; $pagina -le 3; $pagina++) {
    $r = Chamar-Http -Metodo 'GET' -Url ($ApiGit + '/user/repos?per_page=100&sort=pushed&page=' + $pagina) -Cabecalhos $git.Cab
    if (-not $r.Ok) { throw ('Não consegui ver os repositórios do GitHub. ' + (Resumo-Erro $r)) }
    $itens = @($r.Dados | Where-Object { $_ -and $_.full_name })
    foreach ($item in $itens) { $todos.Add($item) }
    if ($itens.Count -lt 100) { break }
  }
  $podeEnviar = @($todos | Where-Object { -not $_.archived -and ($null -eq $_.permissions -or $_.permissions.push) })
  $ordem = @($podeEnviar | Where-Object { $_.name -match 'vjoy|estoque' }) + @($podeEnviar | Where-Object { $_.name -notmatch 'vjoy|estoque' })
  $conferidos = 0
  foreach ($rp in $ordem) {
    if ($conferidos -ge 60) { break }
    $conferidos++
    $t = Chamar-Http -Metodo 'GET' -Url ($ApiGit + '/repos/' + $rp.full_name + '/contents/' + $Config.PastaNoRepo + '/Dockerfile') -Cabecalhos $git.Cab
    if ($t.Ok) {
      Msg-Ok ('Achei o repositório do sistema: ' + $rp.full_name + ' (pasta ' + $Config.PastaNoRepo + '). Vou atualizar ele.')
      return @{ Nome = [string]$rp.full_name; Ramo = [string]$rp.default_branch; Novo = $false }
    }
  }
  # não achou: usa (ou cria) um repositório privado só para o sistema
  $r = Chamar-Http -Metodo 'GET' -Url ($ApiGit + '/repos/' + $git.Login + '/' + $Config.NomeRepoNovo) -Cabecalhos $git.Cab
  if ($r.Ok -and $r.Dados.full_name) {
    Msg-Ok ('Vou usar o repositório ' + $r.Dados.full_name + ' (criado pelo robô antes).')
    return @{ Nome = [string]$r.Dados.full_name; Ramo = [string]$r.Dados.default_branch; Novo = $false }
  }
  $corpo = Para-Json ([ordered]@{ name = $Config.NomeRepoNovo; private = $true; auto_init = $true; description = 'Sistema VJOY Estoque (enviado pelo robô de hospedagem)' })
  $r = Chamar-Http -Metodo 'POST' -Url ($ApiGit + '/user/repos') -Cabecalhos $git.Cab -CorpoJson $corpo -SemRepetir
  if (-not $r.Ok) { throw ('Não consegui criar o repositório no GitHub. ' + (Resumo-Erro $r)) }
  Msg-Ok ('Criei o repositório privado ' + $r.Dados.full_name + ' para o sistema.')
  $ramo = [string]$r.Dados.default_branch
  if (-not $ramo) { $ramo = 'main' }
  return @{ Nome = [string]$r.Dados.full_name; Ramo = $ramo; Novo = $true }
}

function Ler-PontaDoRamo($git, $repo) {
  $base = $ApiGit + '/repos/' + $repo.Nome
  $criouLeiaMe = $false
  for ($i = 1; $i -le 10; $i++) {
    $r = Chamar-Http -Metodo 'GET' -Url ($base + '/git/ref/heads/' + $repo.Ramo) -Cabecalhos $git.Cab
    if ($r.Ok -and $r.Dados.object.sha) { return [string]$r.Dados.object.sha }
    if ($i -ge 3 -and -not $criouLeiaMe -and ($r.Status -eq 404 -or $r.Status -eq 409)) {
      # repositório vazio (sem nenhum commit): o primeiro arquivo vai pela API de conteúdo, que cria o ramo
      $criouLeiaMe = $true
      $leiaMe = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("# VJOY Estoque`n"))
      $corpo = Para-Json ([ordered]@{ message = 'Início do repositório'; content = $leiaMe; branch = $repo.Ramo })
      [void](Chamar-Http -Metodo 'PUT' -Url ($base + '/contents/README.md') -Cabecalhos $git.Cab -CorpoJson $corpo -SemRepetir)
    }
    Start-Sleep -Seconds 2
  }
  throw ('Não consegui ler o ramo ' + $repo.Ramo + ' do repositório ' + $repo.Nome + ' no GitHub.')
}

function Criar-Blob($git, $repo, [byte[]]$bytes) {
  $corpo = '{"content":' + (Json-Texto ([Convert]::ToBase64String($bytes))) + ',"encoding":"base64"}'
  $r = Chamar-Http -Metodo 'POST' -Url ($ApiGit + '/repos/' + $repo.Nome + '/git/blobs') -Cabecalhos $git.Cab -CorpoJson $corpo
  if (-not $r.Ok -or -not $r.Dados.sha) { throw ('Não consegui enviar um arquivo para o GitHub. ' + (Resumo-Erro $r)) }
  return [string]$r.Dados.sha
}

function Criar-Arvore($git, $repo, [string]$base, [string]$entradas) {
  $corpo = '{"base_tree":' + (Json-Texto $base) + ',"tree":[' + $entradas + ']}'
  $r = Chamar-Http -Metodo 'POST' -Url ($ApiGit + '/repos/' + $repo.Nome + '/git/trees') -Cabecalhos $git.Cab -CorpoJson $corpo -Tempo 300
  if (-not $r.Ok -or -not $r.Dados.sha) { throw ('O GitHub não aceitou os arquivos. ' + (Resumo-Erro $r)) }
  return [string]$r.Dados.sha
}

# Deixa a pasta vjoy-estoque do repositório igual a esta versão, num commit só. O resto do repositório não muda.
function Enviar-Codigo($git, $repo) {
  $base = $ApiGit + '/repos/' + $repo.Nome
  $cabeca = Ler-PontaDoRamo $git $repo
  $r = Chamar-Http -Metodo 'GET' -Url ($base + '/git/commits/' + $cabeca) -Cabecalhos $git.Cab
  if (-not $r.Ok -or -not $r.Dados.tree.sha) { throw ('Não consegui ler o último commit no GitHub. ' + (Resumo-Erro $r)) }
  $arvoreBase = [string]$r.Dados.tree.sha

  # o que já está no GitHub dentro da pasta do sistema
  $prefixo = $Config.PastaNoRepo + '/'
  $remotos = New-Object 'System.Collections.Generic.Dictionary[string,string]' ([StringComparer]::Ordinal)
  $modos = New-Object 'System.Collections.Generic.Dictionary[string,string]' ([StringComparer]::Ordinal)
  $podeApagar = $false
  $r = Chamar-Http -Metodo 'GET' -Url ($base + '/git/trees/' + $arvoreBase + '?recursive=1') -Cabecalhos $git.Cab
  if ($r.Ok -and $r.Dados) {
    $podeApagar = -not $r.Dados.truncated
    foreach ($e in @($r.Dados.tree)) {
      $p = [string]$e.path
      if ($e.type -eq 'blob' -and $p.StartsWith($prefixo, [StringComparison]::Ordinal)) {
        $remotos[$p] = [string]$e.sha
        $modos[$p] = [string]$e.mode
      }
    }
  }

  # os arquivos desta versão
  $raiz = (Get-Item -LiteralPath $PastaCodigo).FullName.TrimEnd('\')
  $ignorar = @('Thumbs.db', 'desktop.ini', '.DS_Store')
  $locais = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::Ordinal)
  $mudancas = New-Object 'System.Collections.Generic.List[object]'
  foreach ($arq in @(Get-ChildItem -LiteralPath $raiz -Recurse -File -Force)) {
    if ($ignorar -contains $arq.Name) { continue }
    $relativo = $arq.FullName.Substring($raiz.Length + 1).Replace('\', '/')
    if ($relativo -match '(^|/)(node_modules|\.git)/') { continue }
    $caminho = $prefixo + $relativo
    $bytes = [IO.File]::ReadAllBytes($arq.FullName)
    [void]$locais.Add($caminho)
    if ($remotos.ContainsKey($caminho) -and $remotos[$caminho] -eq (Sha-Git $bytes)) { continue }
    $mudancas.Add(@{ Caminho = $caminho; Bytes = $bytes })
  }
  if ($locais.Count -lt 50) { throw ('A pasta sistema\vjoy-estoque está incompleta (' + $locais.Count + ' arquivos). Extraia o zip inteiro de novo.') }
  $apagar = @()
  if ($podeApagar) { $apagar = @($remotos.Keys | Where-Object { -not $locais.Contains($_) }) }

  if ($mudancas.Count -eq 0 -and $apagar.Count -eq 0) {
    Msg-Ok ('O GitHub já está com esta versão (' + $locais.Count + ' arquivos). Nada para enviar.')
    return
  }
  $resumo = 'Enviando ' + $mudancas.Count + ' arquivo(s) novo(s) ou alterado(s)'
  if ($apagar.Count -gt 0) { $resumo += ' e tirando ' + $apagar.Count + ' que não existe(m) mais nesta versão' }
  Msg-Info ($resumo + '...')

  $arvore = $arvoreBase
  $lote = New-Object System.Text.StringBuilder
  $itensNoLote = 0
  $feitos = 0
  foreach ($m in $mudancas) {
    $texto = Texto-Utf8 $m.Bytes
    if ($null -ne $texto) {
      $entrada = '{"path":' + (Json-Texto $m.Caminho) + ',"mode":"100644","type":"blob","content":' + (Json-Texto $texto) + '}'
    } else {
      $shaBlob = Criar-Blob $git $repo $m.Bytes
      $entrada = '{"path":' + (Json-Texto $m.Caminho) + ',"mode":"100644","type":"blob","sha":' + (Json-Texto $shaBlob) + '}'
    }
    if ($itensNoLote -gt 0 -and ($lote.Length + $entrada.Length) -gt 700000) {
      $arvore = Criar-Arvore $git $repo $arvore $lote.ToString()
      [void]$lote.Clear()
      $itensNoLote = 0
    }
    if ($itensNoLote -gt 0) { [void]$lote.Append(',') }
    [void]$lote.Append($entrada)
    $itensNoLote++
    $feitos++
    if ($feitos % 25 -eq 0) { Msg-Info ('  ' + $feitos + ' de ' + $mudancas.Count + '...') }
  }
  foreach ($p in $apagar) {
    $modo = '100644'
    if ($modos.ContainsKey($p) -and $modos[$p]) { $modo = $modos[$p] }
    if ($itensNoLote -gt 0) { [void]$lote.Append(',') }
    [void]$lote.Append('{"path":' + (Json-Texto $p) + ',"mode":' + (Json-Texto $modo) + ',"type":"blob","sha":null}')
    $itensNoLote++
  }
  if ($itensNoLote -gt 0) { $arvore = Criar-Arvore $git $repo $arvore $lote.ToString() }
  if ($arvore -eq $arvoreBase) {
    Msg-Ok 'O GitHub já está com esta versão. Nada para enviar.'
    return
  }

  $mensagem = 'Robô de hospedagem: sistema VJOY Estoque (versão de ' + $Config.Versao + ')'
  $corpo = '{"message":' + (Json-Texto $mensagem) + ',"tree":' + (Json-Texto $arvore) + ',"parents":[' + (Json-Texto $cabeca) + ']}'
  $r = Chamar-Http -Metodo 'POST' -Url ($base + '/git/commits') -Cabecalhos $git.Cab -CorpoJson $corpo
  if (-not $r.Ok -or -not $r.Dados.sha) { throw ('O GitHub não aceitou o commit. ' + (Resumo-Erro $r)) }
  $novoCommit = [string]$r.Dados.sha
  $corpo = '{"sha":' + (Json-Texto $novoCommit) + ',"force":false}'
  $r = Chamar-Http -Metodo 'PATCH' -Url ($base + '/git/refs/heads/' + $repo.Ramo) -Cabecalhos $git.Cab -CorpoJson $corpo
  if (-not $r.Ok) { throw ('O GitHub não atualizou o ramo ' + $repo.Ramo + '. ' + (Resumo-Erro $r)) }
  Msg-Ok ('Sistema enviado para o GitHub: ' + $repo.Nome + ' (1 commit, ' + $mudancas.Count + ' arquivo(s) novo(s) ou alterado(s)).')
}

# ---------------------------------------------------------------- Render

function Achar-Servico($render) {
  $endereco = $ApiRender + '/services?ownerId=' + $render.DonoId + '&name=' + [uri]::EscapeDataString($Config.NomeServico) + '&limit=50'
  $r = Chamar-Http -Metodo 'GET' -Url $endereco -Cabecalhos $render.Cab
  if (-not $r.Ok) { return $null }
  $lista = @(@($r.Dados) | ForEach-Object { if ($_.service) { $_.service } else { $_ } } | Where-Object { $_ -and $_.id -and $_.name -eq $Config.NomeServico })
  if ($lista.Count -eq 0) { return $null }
  return $lista[0]
}

function Runtime-Do($servico) {
  $d = $servico.serviceDetails
  if ($null -eq $d) { return '' }
  if ($d.runtime) { return [string]$d.runtime }
  return [string]$d.env
}

function Ler-Variaveis($render, [string]$servicoId) {
  $r = Chamar-Http -Metodo 'GET' -Url ($ApiRender + '/services/' + $servicoId + '/env-vars?limit=100') -Cabecalhos $render.Cab
  if (-not $r.Ok) { throw ('Não consegui ler as variáveis do servidor no Render. ' + (Resumo-Erro $r)) }
  $atuais = New-Object System.Collections.Specialized.OrderedDictionary
  foreach ($item in @($r.Dados)) {
    $ev = $item
    if ($item.envVar) { $ev = $item.envVar }
    if ($ev -and $ev.key) { $atuais[[string]$ev.key] = [string]$ev.value }
  }
  return $atuais
}

function Montar-Variaveis([string]$senhaBanco, $railway, $atuais) {
  $vars = New-Object System.Collections.Specialized.OrderedDictionary
  if ($null -ne $atuais) { foreach ($k in @($atuais.Keys)) { $vars[[string]$k] = [string]$atuais[$k] } }
  foreach ($k in $VarsTemporarias) { if ($vars.Contains($k)) { $vars.Remove($k) } }
  $vars['DATABASE_URL'] = $Config.EnderecoBanco
  $vars['DATABASE_PASSWORD'] = $senhaBanco
  if (-not $vars.Contains('JWT_SECRET') -or -not $vars['JWT_SECRET']) { $vars['JWT_SECRET'] = Gerar-Segredo 48 }
  $vars['TZ_EMPRESA'] = $Config.Fuso
  if ($railway.Url) { $vars['MIGRAR_DE'] = $railway.Url }
  if ($railway.SenhaAdmin) {
    $vars['ADMIN_LOGIN'] = 'admin'
    $vars['ADMIN_SENHA'] = $railway.SenhaAdmin
  }
  return $vars
}

function Lista-Variaveis($vars) {
  $lista = New-Object 'System.Collections.Generic.List[object]'
  foreach ($k in @($vars.Keys)) { $lista.Add([ordered]@{ key = [string]$k; value = [string]$vars[$k] }) }
  return , $lista
}

function Salvar-Variaveis($render, [string]$servicoId, $vars) {
  $corpo = Para-Json (Lista-Variaveis $vars)
  return (Chamar-Http -Metodo 'PUT' -Url ($ApiRender + '/services/' + $servicoId + '/env-vars') -Cabecalhos $render.Cab -CorpoJson $corpo)
}

function Pedir-AcessoAoRepositorio($repo) {
  Msg-Aviso ('O Render precisa da sua permissão para ler o repositório ' + $repo.Nome + ' (ele é privado).')
  Msg-Info 'Vou abrir o Render na tela de criar servidor. Lá:'
  Msg-Info '  1. Clique em "GitHub" (Connect GitHub) e confirme no GitHub.'
  Msg-Info ('  2. Escolha "Only select repositories", marque ' + $repo.Nome + ' e clique em "Install".')
  Msg-Info '     Se já aparecer a lista de repositórios sem ele, clique em "Configure account" e marque ele.'
  Msg-Info '  3. Quando o repositório aparecer na lista do Render, feche a aba. Não precisa criar nada lá.'
  Esperar-Enter 'Aperte ENTER para abrir o Render'
  Abrir-Pagina 'https://dashboard.render.com/web/new'
  Esperar-Enter 'Quando terminar, aperte ENTER aqui para o robô continuar'
}

function Criar-Servico($render, $repo, $vars) {
  $detalhes = [ordered]@{ runtime = 'docker'; plan = 'free'; region = $Config.Regiao; healthCheckPath = $Config.CaminhoSaude }
  $corpo = [ordered]@{
    type           = 'web_service'
    name           = $Config.NomeServico
    ownerId        = $render.DonoId
    repo           = ('https://github.com/' + $repo.Nome)
    branch         = $repo.Ramo
    rootDir        = $Config.PastaNoRepo
    envVars        = (Lista-Variaveis $vars)
    serviceDetails = $detalhes
  }
  $pedidosDeAcesso = 0
  $semResposta = 0
  $trocouRuntime = $false
  $comDetalhesDocker = $false
  while ($true) {
    $r = Chamar-Http -Metodo 'POST' -Url ($ApiRender + '/services') -Cabecalhos $render.Cab -CorpoJson (Para-Json $corpo) -SemRepetir
    if ($r.Ok) {
      $svc = $r.Dados.service
      if (-not $svc) { $svc = $r.Dados }
      return @{ Servico = $svc; DeployId = [string]$r.Dados.deployId }
    }
    $texto = ([string]$r.Texto + ' ' + [string]$r.Erro)
    if ($r.Status -eq 0 -or $r.Status -ge 500) {
      # a resposta não chegou: confere se o servidor foi criado mesmo assim antes de tentar de novo
      Start-Sleep -Seconds 5
      $existente = Achar-Servico $render
      if ($existente) { return @{ Servico = $existente; DeployId = '' } }
      $semResposta++
      if ($semResposta -le 2) { Msg-Aviso 'O Render não respondeu. Tentando de novo...'; continue }
    }
    if (-not $trocouRuntime -and $r.Status -eq 400 -and $texto -match 'runtime|\benv\b') {
      # versão antiga da API do Render: o tipo do servidor vai em "env" em vez de "runtime"
      $trocouRuntime = $true
      $detalhes.Remove('runtime')
      $detalhes['env'] = 'docker'
      continue
    }
    if (-not $comDetalhesDocker -and $r.Status -eq 400 -and $texto -match '(?i)envSpecificDetails|dockerfile|dockerContext') {
      # a API quer o caminho do Dockerfile e a pasta de construção explícitos (os padrões, dentro da pasta do sistema)
      $comDetalhesDocker = $true
      $detalhes['envSpecificDetails'] = [ordered]@{ dockerfilePath = './Dockerfile'; dockerContext = '.' }
      continue
    }
    # (o plano grátis nunca é trocado por outro: se o Render recusar "free", o robô para e mostra o motivo)
    if ($pedidosDeAcesso -lt 3 -and $r.Status -ge 400 -and $r.Status -lt 500 -and $texto -match '(?i)repo|github|clone|permission|install') {
      $pedidosDeAcesso++
      Msg-Aviso ('O Render respondeu: ' + (Resumo-Erro $r))
      Pedir-AcessoAoRepositorio $repo
      continue
    }
    throw ('O Render não criou o servidor. ' + (Resumo-Erro $r))
  }
}

function Atualizar-Servico($render, $repo, $servico) {
  $mudar = [ordered]@{
    repo           = ('https://github.com/' + $repo.Nome)
    branch         = $repo.Ramo
    rootDir        = $Config.PastaNoRepo
    serviceDetails = [ordered]@{ healthCheckPath = $Config.CaminhoSaude }
  }
  $r = Chamar-Http -Metodo 'PATCH' -Url ($ApiRender + '/services/' + $servico.id) -Cabecalhos $render.Cab -CorpoJson (Para-Json $mudar)
  if ($r.Ok) { Msg-Ok 'Configurações do servidor conferidas (repositório, pasta e endereço de saúde).' }
  else { Msg-Aviso ('Não consegui ajustar as configurações do servidor; sigo com as que ele já tem. ' + (Resumo-Erro $r)) }
}

function Disparar-Deploy($render, [string]$servicoId) {
  $r = Chamar-Http -Metodo 'POST' -Url ($ApiRender + '/services/' + $servicoId + '/deploys') -Cabecalhos $render.Cab -CorpoJson '{"clearCache":"do_not_clear"}' -SemRepetir
  if (-not $r.Ok) { throw ('O Render não começou a atualização do servidor. ' + (Resumo-Erro $r)) }
  $d = $r.Dados
  if ($d.deploy) { $d = $d.deploy }
  return [string]$d.id
}

function Ultimo-Deploy($render, [string]$servicoId) {
  $r = Chamar-Http -Metodo 'GET' -Url ($ApiRender + '/services/' + $servicoId + '/deploys?limit=1') -Cabecalhos $render.Cab
  if (-not $r.Ok) { return '' }
  $item = @($r.Dados) | Select-Object -First 1
  if ($null -eq $item) { return '' }
  if ($item.deploy) { return [string]$item.deploy.id }
  return [string]$item.id
}

function Nome-Status([string]$status) {
  switch ($status) {
    'created' { return 'na fila do Render' }
    'queued' { return 'na fila do Render' }
    'build_in_progress' { return 'construindo o sistema (instala e monta tudo)' }
    'update_in_progress' { return 'ligando o sistema e conectando ao banco' }
    'pre_deploy_in_progress' { return 'preparando' }
    'live' { return 'no ar' }
    'build_failed' { return 'a construção falhou' }
    'update_failed' { return 'o sistema não ligou' }
    'pre_deploy_failed' { return 'a preparação falhou' }
    'canceled' { return 'cancelado' }
    'deactivated' { return 'substituído por uma atualização mais nova' }
    'demorou' { return 'demorou demais' }
    'sem_deploy' { return 'o Render não começou a construção' }
  }
  if ($status) { return $status }
  return 'aguardando o Render'
}

# Acompanha a atualização até ficar no ar ou falhar. Se ela for trocada por uma mais nova, passa a acompanhar a nova.
# Devolve @{ Status; Criado } (Criado = quando o Render começou essa atualização, para ler só as mensagens dela).
function Acompanhar-Deploy($render, [string]$servicoId, [string]$deployId) {
  $inicio = Get-Date
  $ultimoStatus = ''
  $ultimaMensagem = Get-Date
  $atual = $deployId
  $criado = $null
  while ($true) {
    if (-not $atual) {
      $atual = Ultimo-Deploy $render $servicoId
      if (-not $atual -and ((Get-Date) - $inicio).TotalMinutes -ge 3) { return @{ Status = 'sem_deploy'; Criado = $null } }
    }
    $status = ''
    if ($atual) {
      $r = Chamar-Http -Metodo 'GET' -Url ($ApiRender + '/services/' + $servicoId + '/deploys/' + $atual) -Cabecalhos $render.Cab
      if ($r.Ok -and $r.Dados) {
        $d = $r.Dados
        if ($d.deploy) { $d = $d.deploy }
        $status = [string]$d.status
        $criado = Ler-Data $d.createdAt
      }
    }
    if ($status -and $status -ne $ultimoStatus) {
      Msg-Hora (Nome-Status $status)
      $ultimoStatus = $status
      $ultimaMensagem = Get-Date
    } elseif (((Get-Date) - $ultimaMensagem).TotalSeconds -ge 60) {
      $minutos = [int][Math]::Floor(((Get-Date) - $inicio).TotalMinutes)
      Msg-Hora ('ainda ' + (Nome-Status $ultimoStatus) + ' (' + $minutos + ' min)')
      $ultimaMensagem = Get-Date
    }
    if ($status -eq 'live') { return @{ Status = 'live'; Criado = $criado } }
    if ($status -eq 'canceled' -or $status -eq 'deactivated') {
      $outro = Ultimo-Deploy $render $servicoId
      if ($outro -and $outro -ne $atual) { $atual = $outro; $ultimoStatus = ''; continue }
      return @{ Status = $status; Criado = $criado }
    }
    if ($status -like '*failed') { return @{ Status = $status; Criado = $criado } }
    if (((Get-Date) - $inicio).TotalMinutes -ge 35) { return @{ Status = 'demorou'; Criado = $criado } }
    Start-Sleep -Seconds 10
  }
}

# Mensagens do servidor no Render (construção e sistema), em ordem. Com $desde, só as da atualização que começou ali
# (as de tentativas anteriores confundiriam o diagnóstico).
function Ler-Logs($render, [string]$servicoId, [int]$quantos, $desde) {
  $linhas = New-Object 'System.Collections.Generic.List[string]'
  $endereco = $ApiRender + '/logs?ownerId=' + $render.DonoId + '&resource=' + $servicoId + '&direction=backward&limit=' + $quantos
  $r = Chamar-Http -Metodo 'GET' -Url $endereco -Cabecalhos $render.Cab
  if (-not $r.Ok -or $null -eq $r.Dados -or $null -eq $r.Dados.logs) { return , $linhas }
  $limite = $null
  if ($null -ne $desde) { $limite = $desde.AddSeconds(-30) }
  foreach ($registro in @(@($r.Dados.logs) | Sort-Object { Ler-Data $_.timestamp })) {
    if ($null -ne $limite) {
      $quando = Ler-Data $registro.timestamp
      if ($null -ne $quando -and $quando -lt $limite) { continue }
    }
    $texto = [string]$registro.message
    $texto = $texto -replace '\x1b\[[0-9;]*m', ''
    $texto = $texto -replace '[\uD800-\uDFFF\u2600-\u27BF\uFE0F]', ''
    $linhas.Add($texto.TrimEnd())
  }
  return , $linhas
}

function Mostrar-Logs($linhas, [int]$quantas) {
  $uteis = @($linhas | Where-Object { $_ -and $_.Trim() })
  if ($uteis.Count -eq 0) { return }
  Msg-Info 'Últimas mensagens do servidor no Render:'
  $comeco = [Math]::Max(0, $uteis.Count - $quantas)
  for ($i = $comeco; $i -lt $uteis.Count; $i++) { Write-Host ('    | ' + $uteis[$i]) -ForegroundColor DarkGray }
}

# Lê as mensagens do sistema (em português, de server/index.js e server/db.js) para saber o que deu errado
function Diagnosticar($linhas) {
  $tudo = (@($linhas) -join "`n")
  if ($tudo -match 'cópia dos dados NÃO foi feita') {
    if ($tudo -match 'banco novo já tem dados') { return 'destino_com_dados' }
    return 'copia'
  }
  if ($tudo -match 'Senha do banco errada|ainda tem \[YOUR-PASSWORD\]') { return 'senha' }
  if ($tudo -match 'não achou o projeto|Tenant or user not found') { return 'supabase_pausado' }
  if ($tudo -match '(?im)dockerfile[^\n]*(no such file|not found|cannot find|could not find|does not exist)|(no such file|not found|could not find)[^\n]*dockerfile') { return 'dockerfile' }
  if ($tudo -match '(?i)could not read from remote|repository not found|clone|unable to access') { return 'acesso_repo' }
  return 'outro'
}

function Conferir-Sistema([string]$urlSistema) {
  $ultima = $null
  for ($i = 1; $i -le 6; $i++) {
    $r = Chamar-Http -Metodo 'GET' -Url ($urlSistema + $Config.CaminhoSaude + '?banco=1') -Cabecalhos @{}
    if ($r.Dados) { $ultima = $r.Dados }
    if ($r.Ok -and $r.Dados) { return $r.Dados }
    Start-Sleep -Seconds 10
  }
  return $ultima
}

# ---------------------------------------------------------------- o robô

function Rodar {
  Msg-Titulo ('ROBÔ DE HOSPEDAGEM - VJOY ESTOQUE (versão de ' + $Config.Versao + ')')
  Msg-Info 'Coloca o sistema no ar de graça:'
  Msg-Info '  - o código vai para o seu GitHub (repositório privado);'
  Msg-Info '  - o banco é o do Supabase (projeto vjoy-estoque, que você já criou);'
  Msg-Info '  - o servidor fica no Render (grátis, região Ohio, perto do banco).'
  Msg-Info 'Você faz só o que é seu: entrar nas contas, copiar 2 chaves e colar a senha do banco.'
  Msg-Info 'Chaves e senhas ficam só na memória enquanto o robô roda. Nada disso é gravado neste computador.'
  if (-not (Test-Path -LiteralPath (Join-Path $PastaCodigo 'package.json'))) {
    throw 'Não achei a pasta "sistema\vjoy-estoque" ao lado do robô. Extraia o zip inteiro numa pasta e rode de novo.'
  }

  $git = Passo-GitHub
  $senhaBanco = Passo-Supabase
  $railway = Passo-Railway
  $render = Passo-Render

  Msg-Titulo 'Agora é com o robô (de 10 a 20 minutos)'
  Msg-Info 'Não feche esta janela. Se clicar dentro dela, o Windows pausa: aperte ESC para continuar.'

  Msg-Info ''
  Msg-Info '1) Enviando o sistema para o GitHub'
  $repo = Achar-Repositorio $git
  Enviar-Codigo $git $repo

  Msg-Info ''
  Msg-Info '2) Preparando o servidor no Render'
  $svc = Achar-Servico $render
  $tipoAntigo = ''
  if ($svc) { $tipoAntigo = Runtime-Do $svc }
  if ($tipoAntigo -and $tipoAntigo -ne 'docker') {
    Msg-Aviso ('Já existe um servidor ' + $Config.NomeServico + ' no Render, mas não é do tipo Docker. Apague ele no Render')
    Msg-Aviso '(Settings > Delete Web Service) e rode o robô de novo.'
    throw 'Servidor antigo com outro tipo no Render.'
  }
  $deployId = ''
  if ($svc) {
    Msg-Ok ('Achei o servidor ' + $svc.name + ' no Render. Vou atualizar ele.')
    Atualizar-Servico $render $repo $svc
    $vars = Montar-Variaveis $senhaBanco $railway (Ler-Variaveis $render ([string]$svc.id))
    $r = Salvar-Variaveis $render ([string]$svc.id) $vars
    if (-not $r.Ok) { throw ('O Render não aceitou as variáveis do servidor. ' + (Resumo-Erro $r)) }
    $deployId = Disparar-Deploy $render ([string]$svc.id)
  } else {
    $vars = Montar-Variaveis $senhaBanco $railway $null
    $criado = Criar-Servico $render $repo $vars
    $svc = $criado.Servico
    $deployId = $criado.DeployId
    Msg-Ok ('Servidor criado no Render: ' + $svc.name + ' (grátis, Ohio, Docker).')
  }
  $servicoId = [string]$svc.id
  if (-not $servicoId) { throw 'O Render não devolveu o número do servidor. Rode o robô de novo.' }
  $urlSistema = ''
  if ($svc.serviceDetails -and $svc.serviceDetails.url) { $urlSistema = [string]$svc.serviceDetails.url }
  if (-not $urlSistema) { $urlSistema = 'https://' + $Config.NomeServico + '.onrender.com' }
  $urlSistema = $urlSistema.TrimEnd('/')
  $painel = [string]$svc.dashboardUrl
  if (-not $painel) { $painel = 'https://dashboard.render.com/web/' + $servicoId }

  Msg-Info ''
  Msg-Info '3) Construindo e ligando o sistema no Render (na primeira vez leva de 5 a 15 minutos)'
  $tentativas = 0
  $mudouDockerfile = $false
  while ($true) {
    $acompanhamento = Acompanhar-Deploy $render $servicoId $deployId
    $fim = [string]$acompanhamento.Status
    if ($fim -eq 'live') { break }
    $tentativas++
    if ($fim -eq 'demorou') {
      Msg-Aviso ('O Render está demorando mais que o normal. Veja no painel: ' + $painel)
      throw 'Parei de esperar o Render. Rode o robô de novo mais tarde ou mande um print do painel para a Claude.'
    }
    Msg-Erro ('O Render terminou assim: ' + (Nome-Status $fim) + '.')
    $logs = Ler-Logs $render $servicoId 200 $acompanhamento.Criado
    Mostrar-Logs $logs 25
    $diagnostico = 'outro'
    if (@($logs).Count -gt 0) { $diagnostico = Diagnosticar $logs }
    if ($tentativas -ge 5) { throw ('Já foram ' + $tentativas + ' tentativas sem o sistema ligar. Mande um print desta janela para a Claude.') }

    if ($diagnostico -eq 'senha') {
      Msg-Aviso 'O banco do Supabase recusou a senha.'
      $vars['DATABASE_PASSWORD'] = Pedir-SenhaBanco
    } elseif ($diagnostico -eq 'supabase_pausado') {
      Msg-Aviso 'O projeto do Supabase está pausado (projetos grátis pausam depois de 7 dias sem uso).'
      Msg-Info 'Vou abrir o Supabase: clique em "Restore project" e espere ele ligar (alguns minutos).'
      Abrir-Pagina ('https://supabase.com/dashboard/project/' + $Config.SupabaseProjeto)
      Esperar-Enter 'Quando o projeto estiver ligado de novo, aperte ENTER'
    } elseif ($diagnostico -eq 'destino_com_dados') {
      Msg-Aviso 'A cópia da Railway não foi feita porque o banco novo (Supabase) já tem dados.'
      Msg-Info '  [1] Apagar os dados do banco novo e copiar os da Railway por cima'
      Msg-Info '  [2] Manter o banco novo como está e não copiar'
      Msg-Info '  [3] Parar o robô'
      $opcao = Perguntar-Opcao 'Digite 1, 2 ou 3 e aperte ENTER' @('1', '2', '3')
      if ($opcao -eq '3') { throw 'Robô parado a seu pedido. Nada foi apagado.' }
      if ($opcao -eq '1') {
        Msg-Aviso 'Isso apaga tudo o que já foi cadastrado no sistema novo, e não tem volta.'
        $confirmacao = ([string](Read-Host -Prompt '  Para confirmar, digite APAGAR e aperte ENTER')).Trim()
        if ($confirmacao -cne 'APAGAR') { throw 'Não confirmado. Robô parado; nada foi apagado.' }
        $vars['MIGRAR_FORCAR'] = 'sim'
      } else {
        $vars.Remove('MIGRAR_DE')
        $railway.Url = ''
      }
    } elseif ($diagnostico -eq 'copia') {
      Msg-Aviso 'O Render não conseguiu ler o banco antigo da Railway (o motivo está nas mensagens acima).'
      Msg-Info 'Se o banco de lá estiver desligado: na Railway, clique no Postgres e em "Restart" (se ela pedir'
      Msg-Info 'assinatura, é o plano Hobby: decisão sua). Nada foi gravado no banco novo.'
      Msg-Info '  [1] Tentar a cópia de novo (depois de ligar o banco na Railway)'
      Msg-Info '  [2] Seguir sem os dados antigos (o sistema começa vazio)'
      Msg-Info '  [3] Parar o robô'
      $opcao = Perguntar-Opcao 'Digite 1, 2 ou 3 e aperte ENTER' @('1', '2', '3')
      if ($opcao -eq '3') { throw 'Robô parado a seu pedido. Rode de novo quando o banco da Railway estiver ligado.' }
      if ($opcao -eq '2') {
        $vars.Remove('MIGRAR_DE')
        $railway.Url = ''
        $railway.SenhaAdmin = Perguntar-SenhaAdmin
        $vars['ADMIN_LOGIN'] = 'admin'
        $vars['ADMIN_SENHA'] = $railway.SenhaAdmin
      }
    } elseif ($diagnostico -eq 'acesso_repo') {
      Pedir-AcessoAoRepositorio $repo
    } elseif ($diagnostico -eq 'dockerfile' -and -not $mudouDockerfile) {
      # o Render procurou o Dockerfile na raiz do repositório: indica o caminho completo da pasta do sistema
      $mudouDockerfile = $true
      Msg-Aviso 'O Render não achou o Dockerfile. Vou indicar o caminho completo da pasta do sistema e tentar de novo.'
      $ajuste = [ordered]@{ serviceDetails = [ordered]@{ envSpecificDetails = [ordered]@{ dockerfilePath = ('./' + $Config.PastaNoRepo + '/Dockerfile'); dockerContext = ('./' + $Config.PastaNoRepo) } } }
      $r = Chamar-Http -Metodo 'PATCH' -Url ($ApiRender + '/services/' + $servicoId) -Cabecalhos $render.Cab -CorpoJson (Para-Json $ajuste)
      if (-not $r.Ok) { Msg-Aviso ('O Render não aceitou o caminho do Dockerfile. ' + (Resumo-Erro $r)) }
    } else {
      Msg-Aviso 'Não reconheci o erro pelas mensagens.'
      Msg-Info ('Os detalhes estão no painel do Render (aba Logs): ' + $painel)
      Msg-Info 'Tire um print das mensagens e mande para a Claude.'
      Msg-Info '  [1] Tentar de novo'
      Msg-Info '  [2] O erro fala de GitHub ou repository: dar a permissão ao Render e tentar de novo'
      Msg-Info '  [3] Parar o robô'
      $opcao = Perguntar-Opcao 'Digite 1, 2 ou 3 e aperte ENTER' @('1', '2', '3')
      if ($opcao -eq '3') { throw 'Robô parado a seu pedido.' }
      if ($opcao -eq '2') { Pedir-AcessoAoRepositorio $repo }
    }
    $r = Salvar-Variaveis $render $servicoId $vars
    if (-not $r.Ok) { throw ('O Render não aceitou as variáveis do servidor. ' + (Resumo-Erro $r)) }
    Msg-Info 'Tentando de novo...'
    $deployId = Disparar-Deploy $render $servicoId
  }
  Msg-Ok ('O sistema está no ar: ' + $urlSistema)

  Msg-Info ''
  Msg-Info '4) Conferindo o banco e os dados'
  $saude = Conferir-Sistema $urlSistema
  if ($saude -and $saude.banco -eq 'ok') { Msg-Ok 'Banco do Supabase conectado.' }
  elseif ($saude -and $saude.banco) { Msg-Aviso ('O sistema ligou, mas o banco respondeu: ' + $saude.banco) }
  else { Msg-Aviso 'O sistema ligou, mas não consegui conferir o banco agora. Abra o endereço e veja se entra.' }
  $sobreCopia = 'Sem cópia da Railway: o sistema começou vazio, com o usuário admin.'
  if ($railway.Url) { $sobreCopia = 'Dados da Railway copiados.' }
  if ($saude -and $saude.migracao) {
    $estado = [string]$saude.migracao.status
    if ($estado -match 'conclu') { $sobreCopia = 'Dados da Railway copiados: ' + $saude.migracao.total + ' registro(s).' }
    elseif ($estado -match 'feita antes') { $sobreCopia = 'A cópia da Railway já tinha sido feita antes.' }
  }
  if ($railway.Url) { Msg-Ok $sobreCopia } else { Msg-Info $sobreCopia }

  Msg-Info ''
  Msg-Info '5) Limpando as variáveis que só serviam para o primeiro início'
  $tirar = @($VarsTemporarias | Where-Object { $vars.Contains($_) })
  if ($tirar.Count -gt 0) {
    foreach ($k in $tirar) { $vars.Remove($k) }
    $r = Salvar-Variaveis $render $servicoId $vars
    if ($r.Ok) { Msg-Ok ('Tirei do Render: ' + ($tirar -join ', ') + '.') }
    else { Msg-Aviso ('Não consegui tirar ' + ($tirar -join ', ') + ' do Render. Apague à mão em Environment. ' + (Resumo-Erro $r)) }
  } else {
    Msg-Ok 'Nada para limpar.'
  }

  $entrar = 'Entre com os mesmos usuários e senhas de antes (vieram da Railway).'
  if (-not $railway.Url) { $entrar = 'Entre com o usuário admin e a senha que você criou no robô (se já havia usuários, valem os de antes).' }
  $linhas = New-Object 'System.Collections.Generic.List[string]'
  $linhas.Add('VJOY ESTOQUE - RESULTADO DO ROBÔ DE HOSPEDAGEM (' + (Get-Date).ToString('dd/MM/yyyy HH:mm') + ')')
  $linhas.Add('')
  $linhas.Add('Endereço do sistema: ' + $urlSistema)
  $linhas.Add($entrar)
  $linhas.Add($sobreCopia)
  $linhas.Add('')
  $linhas.Add('Servidor no Render (grátis, Ohio): ' + $painel)
  $linhas.Add('Código no GitHub: https://github.com/' + $repo.Nome + ' (pasta ' + $Config.PastaNoRepo + ', ramo ' + $repo.Ramo + ')')
  $linhas.Add('Banco: Supabase, projeto ' + $Config.SupabaseProjeto + ' (Ohio, us-east-2)')
  $linhas.Add('')
  $linhas.Add('PRÓXIMOS PASSOS')
  $linhas.Add('1. Abra o endereço novo nos celulares da expedição e no PC da etiqueta e instale de novo')
  $linhas.Add('   ("Adicionar à tela inicial"). O endereço antigo da Railway não funciona mais.')
  $linhas.Add('2. Confira os dados (produtos, estoque, pedidos). Só depois disso apague o projeto da Railway.')
  $linhas.Add('3. Apague a chave do Render: sua foto > Account Settings > API Keys > Delete.')
  $linhas.Add('   A chave do GitHub vence sozinha em 30 dias.')
  $linhas.Add('4. O Render grátis dorme depois de 15 minutos sem uso: o primeiro acesso leva cerca de 1 minuto.')
  $linhas.Add('   Para manter acordado (opcional): UptimeRobot a cada 5 minutos em ' + $urlSistema + '/api/saude?banco=1')
  $linhas.Add('5. Daqui para frente, qualquer mudança no GitHub atualiza o Render sozinho.')
  $arquivoResultado = Join-Path $PastaRobo 'RESULTADO.txt'
  try {
    [IO.File]::WriteAllLines($arquivoResultado, [string[]]$linhas.ToArray(), (New-Object System.Text.UTF8Encoding($true)))
  } catch {
    Msg-Aviso ('Não consegui gravar o RESULTADO.txt: ' + $_.Exception.Message)
  }

  Msg-Titulo 'PRONTO! O SISTEMA ESTÁ NO AR'
  Msg-Info ('Endereço: ' + $urlSistema)
  Msg-Info $entrar
  Msg-Info ''
  Msg-Info 'Agora:'
  Msg-Info '  1. Abra o endereço novo nos celulares e no PC da etiqueta e instale de novo.'
  Msg-Info '  2. Confira os dados. Só depois apague o projeto da Railway.'
  Msg-Info '  3. Apague a chave do Render (sua foto > Account Settings > API Keys > Delete).'
  Msg-Info ('Resumo gravado em ' + $arquivoResultado + ' (sem senhas).')
  Abrir-Pagina $urlSistema
}

$codigoSaida = 0
try {
  Rodar
} catch {
  $codigoSaida = 1
  Write-Host ''
  Msg-Erro ([string]$_.Exception.Message)
  Write-Host ('  (detalhe técnico: linha ' + $_.InvocationInfo.ScriptLineNumber + ')') -ForegroundColor DarkGray
  Msg-Info 'Se não souber o que fazer, tire um print desta janela e mande para a Claude.'
  Msg-Info 'Pode rodar o robô de novo: ele continua de onde parou, sem duplicar nada.'
}
Write-Host ''
exit $codigoSaida
