# VJOY Estoque — controle físico pós-fabricação

Sistema web (PWA) para controlar o produto **depois que sai da fábrica embalado**:

```
ENTRADA (bipa cliente → bipa produto) → ESTOQUE na rua do cliente → SEPARAÇÃO → DOCA
→ CONFERÊNCIA por bipagem → SAÍDA (expedição) → ANÁLISE: ENTROU → SAIU → SOBROU
```

O sistema **não controla a produção**. Ele mostra onde há excesso (entrou mais do que o pedido pedia) para a gestão decidir.

---

## 1. Regras de importação (confirmadas em 30/09/2026 a partir do `modelo pedido.csv`)

| Regra | Decisão |
|---|---|
| Quais linhas entram | **Só `Tipo = PA`** (produto acabado: baú, box, auxiliar, colchão, conjugado). `SA` são componentes (estrutura, capa, faixa, TNT, grampo, kits) e são **ignoradas**. |
| O que é um pedido | **A base do campo `Número`**: `043334/K/001` → pedido `043334`, sub-pedido `K`, item `001`. `043334/1`, `/K` e `/L` são o mesmo pedido. |
| Chave única do item | O `Número` completo. Reimportar o mesmo arquivo **não duplica** pedido, item, entrada nem estoque. |
| Necessidade | `Qtde. Produzir`. Os campos `Qtde. Produzida`, `Perda`, `Data Baixa`, etc. vêm vazios e não são usados. O que entrou fisicamente vem da **bipagem**. |
| Código de barras do produto | O campo `Código` (ex.: `BBD07932LB`). Todas as unidades do mesmo produto têm o mesmo código, e cada leitura conta 1 unidade. |
| Cliente | Fica gravado **no item**, porque 6 pedidos do arquivo têm mais de um cliente. Nomes diferentes do mesmo cliente (ex.: `KINGSTAR COLCHOES` = `KING STAR`) viram apelidos, decididos na prévia. |
| Linhas pendentes | Linhas sem cliente, sem unidade, com quantidade inválida ou data inválida **não são importadas** e aparecem na prévia. |
| Possível duplicidade | Mesmo pedido + produto + quantidade + **cliente**, com emissão diferente. É importado, mas fica marcado como "dup?". |

Resultado com o arquivo real: 2.949 linhas → 1.893 PA / 1.056 SA ignoradas → **1.891 itens em 536 pedidos**, 64 clientes e 851 produtos. As 2 linhas pendentes são `003503/X/001` (sem cliente) e `044504/1/002` (sem unidade).

---

## 2. Arquitetura

```
 Celulares / tablets / PCs (PWA React)
      │  HTTPS (REST)  +  WebSocket (Socket.IO: "algo mudou" → telas atualizam sozinhas)
      ▼
 Servidor Node.js (Fastify) ── regras de negócio em transações, travas por produto/pedido
      ▼
 PostgreSQL ── razão de movimentações imutável (triggers impedem UPDATE/DELETE)
```

- **Stack:**
  - Frontend: React 19 + Vite + vite-plugin-pwa
  - Leitura de código: ZXing, com `BarcodeDetector` nativo quando existe
  - Etiquetas: JsBarcode (Code128)
  - Backend: Node 22 + Fastify + Socket.IO + `pg`
  - Banco: PostgreSQL 16
- **Um único serviço:** o Node serve a API e o app já compilado (`web/dist`).

### Estoque = soma das movimentações

Nada altera o saldo diretamente.

- Cada operação grava uma `movimentacoes` (cabeçalho: tipo, usuário, autorizado por, data/hora) com linhas em `movimentacao_itens`.
- Cada linha soma ou subtrai (`delta`) de um **saldo** = produto + cliente + rua + item de pedido (ou *livre*) + status.

| Operação | Linhas geradas |
|---|---|
| Entrada | `+1 ESTOQUE` |
| Separação | `−1 ESTOQUE` / `+1 SEPARADO` |
| Enviar à doca | `−n SEPARADO` / `+n DOCA` |
| Finalizar conferência | `−n DOCA` / `+n CONFERIDO` |
| Saída | `−n CONFERIDO` / `+n EXPEDIDO` |
| Ajuste | `±n ESTOQUE`, com motivo, qtd. anterior e final em `ajustes` |
| Vínculo de sobra | `−n` no item de origem (ou livre) / `+n` no item de destino |
| Transferência de rua | `−n` na rua antiga / `+n` na rua atual |

O **status do pedido** é calculado a partir desses saldos, nunca gravado, e por isso nunca fica inconsistente. Os status são:

Aguardando produção → Recebendo → Pronto p/ separar → Em separação → Na doca → Em conferência → Conferido → Expedido (ou Expedido parcial, ou Cancelado).

### Tabelas

`usuarios`, `localizacoes` (ruas), `clientes`, `cliente_aliases`, `produtos`, `importacoes`, `importacao_linhas`, `pedidos`, `pedido_itens`, `separacoes`, `conferencias`, `conferencia_itens`, `expedicoes`, `expedicao_conferencias`, `movimentacoes`, `movimentacao_itens`, `ajustes`, `leituras` (**toda** bipagem, certa ou errada), `logs` (auditoria).

Views: `v_saldos`, `v_item_resumo`.

Não existe tabela `entradas` separada: uma entrada é uma movimentação do tipo ENTRADA, e isso evita guardar a mesma informação duas vezes.

---

## 3. Fluxos e validações

- **Entrada:**
  1. Bipar o cliente. O sistema mostra a **RUA** grande.
  2. Bipar o produto. O sistema valida e registra, e a tela volta para o próximo produto.
  - Se o produto tem pedido em aberto desse cliente, a unidade é vinculada ao item.
  - ⚠️ **Acima do pedido** → pede confirmação e registra como excedente/sobra.
  - ⚠️ **Produto de outro cliente** → oferece "Trocar para o cliente X", ou continuar **com autorização** (login e senha de Gestão ou Admin).
  - ⚠️ **Sem pedido** → confirmação; a unidade fica como estoque livre.
  - ❌ Código inexistente, cliente sem rua ou cliente inativo são bloqueados.
  - Opção "exigir bipar o cliente antes de cada produto".
- **Separação:**
  - O operador abre o pedido e vê os itens agrupados por **rua → cliente**, depois bipa cada unidade retirada.
  - ❌ Produto que não é do pedido, quantidade excedida e estoque insuficiente são bloqueados.
  - Estoque livre do mesmo cliente é vinculado automaticamente (a operação fica rastreável).
  - "Enviar para a doca": se o pedido estiver incompleto, pede confirmação.
- **Conferência:**
  - Tabela Produto × Esperado × Conferido.
  - ✓ Leitura correta mostra `1/2`, `2/2`.
  - ❌ Produto incorreto ou quantidade excedida: a leitura não conta.
  - ❌ Produto que não consta na doca também é bloqueado.
  - Só finaliza com **todos = esperado**. Finalizar incompleta é possível só com autorização.
- **Saída:** só sai o que foi conferido (tentar expedir sem conferência é bloqueado e fica registrado). Ao sair, o sistema mostra **⚠️ N UNIDADES SOBRARAM** quando for o caso.
- **Sobras / Excedentes:** saldo físico cujo item já foi todo expedido, cujo pedido foi cancelado, ou que entrou sem pedido. Na tela de sobras é possível:
  - "Usar em pedido": vincula a sobra a outro item e mostra quanto ainda falta produzir.
  - "Ajustar": ajuste com motivo obrigatório.

---

## 4. Perfis

| Perfil | Pode |
|---|---|
| Administrador | tudo, inclusive usuários |
| Estoque | entrada, consulta, estoque |
| Expedição | separação, consulta, estoque, rotas de entrega, rastreamento, Minha viagem |
| Conferência | conferência e registro de saída |
| Gestão | dashboard, relatórios, rastreabilidade, sobras/vínculos, ajustes, importação, cadastros, autorizar divergências, rotas de entrega, rastreamento (e a configuração deles) |
| Motorista | só a tela Minha viagem (rota do dia, entregas e envio da localização) |

As permissões são verificadas **no servidor** em toda requisição.

---

## 5. Leitura de código de barras

- **Leitor USB/Bluetooth:** funciona como teclado. O campo de leitura fica sempre focado e cada leitura termina com Enter. No celular, o teclado virtual não abre (use o botão "⌨️ Digitar" se precisar digitar).
- **📷 BIPAR CÓDIGO:**
  - Abre a câmera traseira em modo contínuo: lê, valida, mostra verde/vermelho/amarelo e volta a ler sozinha.
  - Tem botão de lanterna quando o aparelho suporta.
  - Para contar a mesma etiqueta de novo, é preciso tirar a câmera do quadro e apontar outra vez. Isso evita contar a mesma unidade duas vezes.
- **Feedback:** som (pode ser desligado no menu) e vibração.
- ⚠️ **A câmera só funciona em HTTPS.** No Railway o HTTPS já vem pronto.

## 6. PWA

- Instalação no Android/Chrome: menu → "Instalar app".
- Instalação no iPhone/Safari: Compartilhar → "Adicionar à Tela de Início".
- Abre em tela cheia.
- As operações precisam de conexão (Wi-Fi da fábrica). Isso é proposital: vários aparelhos trabalhando offline gerariam saldos conflitantes. Sem conexão, aparece uma faixa de aviso no topo.

---

## 7. Publicar no Railway

1. Crie um projeto no Railway e adicione **PostgreSQL**.
2. Adicione um serviço a partir deste código: envie para um repositório GitHub e escolha "Deploy from GitHub repo". O `railway.json` e o `Dockerfile` já configuram o build.
3. Crie as variáveis do serviço:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `JWT_SECRET` = um texto longo e aleatório
   - `ADMIN_LOGIN` e `ADMIN_SENHA`: o primeiro administrador
   - `TZ_EMPRESA=America/Sao_Paulo`
4. Faça o deploy. As tabelas são criadas automaticamente na primeira inicialização (`server/migrations`).
5. Em *Settings → Networking*, gere o domínio público (HTTPS).
6. Entre como admin, crie os usuários, importe o CSV, cadastre as **ruas**, associe cada cliente a uma rua e imprima as etiquetas em Cadastros → Etiquetas.

Use **1 réplica**: o tempo real (Socket.IO) funciona em memória.

## 8. Rodar localmente

```bash
npm install
npm run build          # compila o app (web/dist)
DATABASE_URL=postgres://usuario:senha@localhost/vjoy JWT_SECRET=dev npm start
# abre em http://localhost:3000  (admin / admin123 se ADMIN_SENHA não for definido)
```

Desenvolvimento com recarga: `npm run dev` (API na porta 3000) e `cd web && npm run dev` (app em http://localhost:5173).

## 9. Testes

`tests/e2e.js` roda o fluxo completo com o **CSV real**:

- importação e reimportação;
- entrada com excedente, cliente divergente e autorização;
- separação, doca, conferência (incorreto e excedido), saída;
- sobra de 2 unidades e vínculo da sobra a outro pedido;
- ajuste;
- 8 entradas simultâneas;
- relatórios e rastreio.

```bash
./tests/run.sh    # sobe um servidor de teste na porta 3100 com banco limpo "vjoyestoque_test"
```

## 10. Versão de teste (sem servidor)

`cd web && npx vite build --config vite.demo.config.js` gera `web/dist-teste/`: o mesmo app e as mesmas regras (`server/services`, `server/routes`), com o PostgreSQL rodando **dentro do navegador** (PGlite/WebAssembly). Serve para testar as telas sem publicar: os dados ficam só naquele navegador. Usuários de teste: `admin/admin123`, `estoque`, `expedicao`, `conferencia`, `gestao` (senha `1234`).

## 11. Fluxo simplificado (outubro/2026)

- **Entrada:** o operador escolhe o cliente **pelo nome** (digita e toca na lista; se não existir, "Usar novo cliente" cadastra na hora) e bipa os produtos. O produto é reconhecido pelo código de barras e a descrição vem do catálogo carregado da base (`004_catalogo_produtos.sql`, 852 produtos PA). Rua é opcional. Produto sem pedido em aberto entra direto como estoque do cliente, sem pergunta.
- **Saída:** menu **Saída** → escolhe o pedido → bipa cada produto (o sistema confere com o pedido e com o estoque) → **DAR SAÍDA DO PEDIDO**. Baixa o estoque e registra a expedição. Separação/doca/conferência continuam disponíveis para quem quiser usar o fluxo completo.
- Códigos de barras de outro sistema: vincular na hora da bipagem ou importar lista em **Produtos**.

## 12. Pedidos mensais, carregamento e romaneio (outubro/2026)

- **Pedidos mensais** (menu Gestão → 🗓️ Pedidos mensais, ou tocando no nome do cliente em Clientes): cada cliente tem a lista do mês, por exemplo 500 CBOT088, 500 BBK07932P e 500 CBOT128. Para montar a lista, suba uma planilha `.xlsx` ou `.csv` com as colunas **Código** e **Quantidade** (cabeçalhos repetidos no meio são ignorados) ou digite as linhas. A tela mostra Pedido / Carregado / Falta / Em estoque por produto e permite navegar entre os meses.
- **Carregamento** (🚛 no menu de operação): escolha o cliente (placa e motorista são opcionais) e bipe cada peça que sobe no caminhão. A tela mostra o que está no caminhão, o pedido do mês e quanto falta. "−1" tira uma peça. Se a peça não tem entrada no estoque, o sistema pergunta e registra a entrada que faltou. Se passa do pedido do mês, também pergunta.
- **FINALIZAR CARREGAMENTO**: baixa o estoque do cliente e baixa o **romaneio em PDF** (código, descrição, unidade, quantidade, total, campos de assinatura) para enviar ao faturamento. O PDF dos carregamentos anteriores fica na lista do Carregamento e no pedido mensal do cliente.
- **Bipagem:** depois de cada leitura abre uma **tela de confirmação** com o código do produto (o que aparece embaixo do código de barras) e a descrição em letras grandes. Você confirma (ou aperta Enter / bipa de novo), ajusta a quantidade ou toca em "Não é este — ler de novo". Essa tela pode ser desligada na própria tela de bipagem. A câmera agora só aceita os formatos de código de produto, exige duas leituras iguais seguidas (evita código errado) e lê em resolução maior.

## 13. Carregamento sem internet (outubro/2026)

- **Cada leitura confirmada é gravada no servidor na hora.** Se o app fechar sozinho, o caminhão continua "EM CARREGAMENTO". Ao abrir de novo o Carregamento, é só tocar nele e continuar.
- **Se a internet cair**, o operador continua bipando normalmente:
  - A tela de confirmação usa a cópia do catálogo guardada no celular, que é atualizada a cada 6 h quando há internet.
  - A leitura fica **salva no aparelho**, com data e hora da bipagem. Ela continua lá mesmo se o app fechar ou o celular reiniciar.
  - Quando a conexão volta, as leituras são enviadas sozinhas e em ordem. O aparelho tenta a cada 8 s, ao voltar a internet e ao reabrir o app.
- **Nunca duplica:** cada leitura tem uma chave única. Se o envio se repetir (por exemplo, quando o servidor gravou mas a resposta não chegou ao celular), ela conta uma vez só (tabela `envios_aparelho`, migração 007).
- **Leituras que precisam de decisão** ficam no quadro amarelo com "Carregar mesmo assim" / "Descartar". São os casos de peça sem entrada no estoque, quantidade acima do pedido do mês ou código fora da base.
- Não dá para **finalizar** o caminhão enquanto houver leituras guardadas no celular.
- Abrir o app sem internet não desconecta o usuário: ele só sai se o login realmente expirar.
- O histórico (Rastreio) mostra "lido sem internet em …" nessas leituras.

## 14. Leitor físico (USB/Bluetooth) — comportamento

- O leitor funciona como teclado: digita o código e manda **Enter** (ou **Tab**, os dois são aceitos). Não precisa tocar na tela: o campo de leitura fica sempre com o foco.
- **Bipagem rápida:** se o operador bipar a próxima peça antes de o sistema terminar a anterior, a leitura entra numa fila. Nenhuma se perde.
- **Tela de confirmação aberta:**
  - Bipar a **mesma** peça (ou apertar Enter) confirma.
  - Bipar **outra** peça descarta a leitura da tela e mostra a nova, com o aviso "leitura anterior descartada". Assim uma leitura errada nunca é confirmada sem querer.
- **Pergunta aberta** (sem estoque, acima do pedido etc.): o Enter do leitor **não responde a pergunta**. A leitura é ignorada, com um aviso, e a pessoa precisa tocar no botão.
- **Leitor Bluetooth no celular:** pareie em modo teclado (HID). O teclado da tela não abre enquanto a opção "Digitar" estiver desligada.

### Leitor que "não lê": o que o sistema faz e como testar

- Acima do campo de leitura aparece **🟢 Leitor pronto** ou **🔴 Leitor parado — clique aqui**. Vermelho quer dizer que a janela do navegador não está selecionada (por exemplo, o cursor está na barra de endereço ou em outro programa). Basta clicar ali.
- **🔧 Leitor de código de barras: opções e teste → 🧪 Testar meu leitor** mostra cada tecla que o leitor envia e diz o que fazer. Nada é registrado durante o teste.
- **Leitor sem Enter no final:** quando a opção "Enviar sozinho quando o leitor não manda Enter" está ligada (já vem ligada), o sistema percebe que a rajada de teclas terminou e envia sozinho. Uma pessoa digitando devagar não dispara o envio.
- **Leitor que termina com Tab ou Ctrl+J** também é aceito. O Ctrl+J não abre mais a tela de downloads do Chrome.
- **Foco fora do campo:** se o leitor bipar com o foco num botão ou numa caixinha de marcar, a leitura é capturada mesmo assim.
- **Leitor USB no modo serial (COM):** no Chrome ou Edge do computador, use "Conectar leitor USB no modo serial (COM)". O navegador pergunta qual porta usar uma vez e depois reconecta sozinho. A configuração usada é 9600 baud.

## 15. Câmera mais rápida (outubro/2026)

- **Motor novo:** ZXing-C++ em WebAssembly (`zxing-wasm`), servido pelo próprio sistema, sem site externo. Ele substitui a versão em JavaScript, que era lenta. No Android/Chrome continua sendo usado o leitor nativo do aparelho, que é o mais rápido.
- **Só a área da mira é analisada.** São menos pixels, então cada quadro é lido em poucos milissegundos. No Android, quando há várias etiquetas no quadro, vale a mais próxima do centro.
- **Lê QR code e Data Matrix** além dos códigos de barras (Code 128, Code 39/93, EAN, UPC, ITF, Codabar).
- **Leitura dupla só onde é preciso:** só os formatos sem dígito verificador (Code 39, ITF, Codabar) exigem duas leituras iguais.
- **🔍 Zoom** (1x / 1,5x / 2x / 3x), quando o celular permite, para etiqueta pequena ou distante.
- **Tela de confirmação instantânea:** a descrição vem da cópia do catálogo no aparelho, sem esperar o servidor.
- **Teste:** com uma câmera simulada, a tela de confirmação apareceu entre 0,1 e 0,2 s depois de abrir a câmera. Três etiquetas diferentes (barras, QR, inclinada e desfocada) foram lidas uma vez cada.

## 16. Carregamento sem nenhuma confirmação (outubro/2026)

- **Bipou, carregou.** Não aparece tela de confirmação nem pergunta. Cada bipagem leva cerca de 0,15 s, e 5 bipagens seguidas entram em menos de 0,5 s.
- **Peça sem entrada no estoque** ou **acima do pedido do mês** é carregada mesmo assim. O resultado aparece em amarelo, com o aviso, e fica registrado no histórico (`CARREGADO_COM_ALERTA`, com o motivo).
- **Código de barras que não está na base:**
  - A tela mostra o código que o código de barras retornou e um campo **"Digite o código do produto"**, com sugestões da base enquanto a pessoa digita.
  - Ao carregar, a etiqueta fica **ligada ao produto** (`produto_codigos`, origem BIPAGEM, com o usuário). Nas próximas bipagens ela é reconhecida sozinha.
  - O quadro não trava a bipagem: dá para continuar bipando outras peças e resolver depois.
- Sem internet funciona igual: as leituras guardadas são enviadas sem pedir decisão. Só as etiquetas desconhecidas pedem o código do produto.
- Na **Entrada**, a tela de confirmação agora vem desligada (pode ser ligada na própria tela). As regras de entrada (acima do pedido, cliente diferente com autorização) continuam.

## 17. Dados de teste zerados para o início do uso real (02/10/2026)

A migração `009_zerar_dados_de_teste.sql` apaga **uma única vez**, no primeiro deploy desta versão, todos os dados de teste de **estoque e carregamento**:

- entradas, saídas e ajustes (o estoque fica zerado);
- carregamentos e romaneios (o próximo caminhão volta a ser o Nº 00001);
- histórico de bipagens, separações, conferências e expedições.

**Mantém:** catálogo de produtos, clientes, ruas, pedidos importados, pedidos mensais, usuários e o log de auditoria. A zeragem fica registrada no log como `DADOS_ZERADOS`.

Os celulares descartam sozinhos as leituras de teste que tinham guardado sem internet (`sistema_config.base_versao`, migração 008). A migração fica registrada em `_migracoes`, então reiniciar ou publicar de novo **não** zera outra vez.

## 18. Interface mais fácil (outubro/2026)

**Navegação**
- Menu organizado por tarefa: *Dia a dia*, *Acompanhar*, *Fluxo por etapas*, *Gestão* e *Cadastros*. Cada item tem uma frase dizendo para que serve (aparece no menu do celular e ao passar o mouse no computador).
- Barra de baixo do celular com nomes curtos: Início, Entrada, Carregar, Saída, Menu.

**Tela inicial**
- "O que você quer fazer agora?" com as tarefas do dia em cartões grandes.
- Aviso no topo quando há caminhão sendo carregado, com o botão **Continuar**.
- Números do dia, caminhões em andamento e o andamento dos pedidos do mês.

**Todas as telas**
- Cabeçalho com uma frase explicando a tela.
- Caixa **💡 Como funciona** (fechada por padrão).
- Filtros com nome.
- Mensagens de "nada aqui ainda" que dizem o que fazer.
- Termos como rua, doca, separado e sobra explicados na própria tela.

**Telas de operação**
- **Escolher o cliente sem digitar:** a lista aparece pronta para tocar. Primeiro vêm os clientes com pedido do mês em aberto (no carregamento, com "faltam X"), depois os usados recentemente no aparelho, depois todos de A a Z. No celular o teclado não abre sozinho, para não cobrir a lista.
- **Caixa de leitura mais simples:** "Pronto para bipar", campo e **CÂMERA**. O botão **Digitar** só aparece no celular. As opções do leitor ficam em "⚙️ Leitor de código de barras".
- **Leitor com o cursor fora do campo:** a primeira tecla já leva o cursor para o campo e a leitura cai inteira nele (antes podia se dividir em duas).

**Desfazer leituras e entradas**
- **Carregamento — ↩ Desfazer última leitura:** um toque tira do caminhão a última peça bipada. Se essa peça tinha gerado entrada automática no estoque (porque não havia entrada), essa entrada também é desfeita com um ajuste, e o estoque não fica com peça que não existe. O mesmo vale para o "−1" da tabela.
- **Entrada — ↩ Desfazer esta entrada:** aparece logo abaixo do resultado, e em "Minhas últimas entradas" para as entradas das últimas 2 horas.
  - Regras: quem registrou desfaz em até 2 horas; a gestão desfaz a qualquer momento.
  - Só funciona se as peças ainda estão paradas no estoque, ou seja, não foram separadas nem carregadas.
  - Nada é apagado: é lançado um ajuste "Entrada #N desfeita", e a lista mostra a entrada como *desfeita*.
- **Fim do carregamento:** botão **Começar outro carregamento**.

**Outros**
- Fonte Inter embutida no sistema (funciona sem internet).

## 19. Hospedagem grátis: Render (servidor) + Neon (banco) — mudança a partir da Railway

**Por que mudar.** Na Railway, depois do período de teste a conta passa para um plano de US$ 1 por mês, que não sustenta servidor e banco ligados. Os bancos de contas de teste são **apagados 30 dias depois que os créditos acabam**.

**Destino grátis**
- **Neon (banco PostgreSQL):** plano Free permanente, sem cartão. Tem 1 GB por projeto e 100 CU-horas por mês. O banco "dorme" depois de 5 minutos sem uso e acorda em menos de 1 segundo.
- **Render (servidor):** serviço web Free com 512 MB, que dorme depois de 15 minutos sem acesso (acorda em cerca de 1 minuto). São 750 horas grátis por mês, o suficiente para um serviço ligado o mês inteiro. O banco grátis do próprio Render expira em 30 dias, por isso o banco fica no Neon.

**Cópia dos dados sem instalar nada (`MIGRAR_DE`)**

Se a variável `MIGRAR_DE` tiver o endereço público do banco antigo (na Railway: serviço Postgres → *Variables* → `DATABASE_PUBLIC_URL`), o servidor novo faz o seguinte ao ligar:
1. Cria as tabelas no banco novo.
2. Copia **todas** as tabelas do banco antigo, com os mesmos números (IDs). O carregamento Nº 00012 continua 00012, os usuários e senhas continuam os mesmos, e as etiquetas ligadas continuam ligadas.
3. Ajusta os contadores para continuar do último número.
4. Grava uma marca em `sistema_config` (`migracao_concluida`). Com isso, reiniciar com `MIGRAR_DE` ainda definida **não copia de novo**.

Garantias:
- Tudo acontece numa transação única: ou copia tudo ou nada.
- Se o banco novo já tiver uso (clientes, entradas, carregamentos…), a cópia **não é feita**, para não misturar nem apagar dados. `MIGRAR_FORCAR=sim` apaga o banco novo e copia por cima.
- Se não conseguir ler o banco antigo, o servidor **não liga**. O log mostra o motivo, para ninguém trabalhar num banco incompleto.
- O resultado aparece em `GET /api/saude`, no campo `migracao`, e nos logs. Depois de conferir, apague `MIGRAR_DE`.

Também dá para rodar a cópia à mão: `MIGRAR_DE=<antigo> DATABASE_URL=<novo> node server/index.js`.

**SSL automático** (`server/db.js`, `configConexao`):
- Neon (`*.neon.tech`): SSL com certificado verificado.
- Outros endereços públicos, como o da Railway: SSL sem verificar o certificado. Se o servidor não aceitar SSL, a cópia tenta sem.
- Local ou `*.railway.internal`: sem SSL.
- `DATABASE_SSL=true|false` força o comportamento.

**Render — configuração do serviço web**

| Campo | Valor |
|---|---|
| Root Directory | `vjoy-estoque` (a pasta do projeto dentro do repositório) |
| Language | Docker (usa o `Dockerfile`) |
| Instance Type | Free |
| Region | Virginia (US East), a mesma região do banco no Neon (AWS US East 1) |
| Health Check Path | `/api/saude` |
| Variáveis | `DATABASE_URL` (Neon), `JWT_SECRET` (texto longo aleatório), `TZ_EMPRESA=America/Sao_Paulo`, `MIGRAR_DE` (só na primeira vez) |

Se o Render não oferecer o plano Free com Docker, use *Language: Node*, com Build `npm ci && cd web && npm ci --include=dev && npx vite build` e Start `node server/index.js`. O Node 22 vem do `.node-version`.

**Manter acordado (opcional):** um monitor grátis (UptimeRobot ou cron-job.org) chamando `https://SEU-APP.onrender.com/api/saude` a cada 5–10 minutos evita a espera de cerca de 1 minuto no primeiro acesso. Esse endereço não consulta o banco, então o Neon continua dormindo quando ninguém usa e não gasta as horas grátis.

**Economia de tráfego (novembro/2026).** Render e Neon dão 5 GB de tráfego por mês no plano grátis. Na versão anterior, cada bipagem fazia todas as telas abertas recarregarem tudo, e isso passaria de 20 GB por mês. Agora:
- `GET /dashboard` soma as sobras no banco, sem trazer a lista inteira: de 165 KB para 10 KB lidos do banco por atualização.
- `GET /pedidos-mensais` calcula os totais em uma consulta só: de 78 KB para 2 KB.
- `GET /carregamentos?hoje=1` traz só os caminhões em andamento e os finalizados hoje. A tela inicial usa esse filtro.
- `GET /produtos/offline` fica 30 min em memória e é limpo quando algum produto ou etiqueta muda.
- Respostas JSON e texto acima de 1,4 KB vão compactadas com gzip (hook `onSend` em `server/index.js`), cerca de 10 vezes menores.
- `useAtualizacao` (`web/src/realtime.js`): a primeira mudança atualiza a tela em 0,3 s; durante bipagens seguidas, no máximo uma atualização a cada 10 s (Estoque e Sobras, 30 s). Tela escondida não atualiza e recarrega uma vez quando volta a aparecer. As telas de bipar já recarregam sozinhas depois de cada leitura feita nelas.

Calculado a partir do tráfego medido em cada tela, com 20 clientes, 200 caminhões e 2.000 leituras por dia (um celular bipando, tela inicial e painel abertos o dia todo): cerca de 1,5 GB por mês na Neon e 0,3 GB na Render. As saídas de `/dashboard`, `/pedidos-mensais` e `/carregamentos` ficaram idênticas byte a byte às da versão anterior.

**Cópia pelo endereço do sistema antigo (plano grátis da Railway).** No plano grátis, o Postgres da Railway não pode ter acesso público (`DATABASE_PUBLIC_URL`) e as conexões que saem de lá podem ser limitadas. Por isso a cópia também funciona pelo HTTPS do próprio sistema antigo:
- `MIGRAR_DE=https://<endereço do sistema antigo>` (o mesmo do navegador; sem `https://` também serve), mais `MIGRAR_LOGIN` e `MIGRAR_SENHA` de um administrador de lá.
- O servidor novo faz login no antigo e chama `GET /api/migracao/exportar` (só ADMIN). O antigo devolve um retrato único do banco (transação `REPEATABLE READ READ ONLY`), com todas as tabelas e os valores como texto puro, compactado com gzip. Com 20 clientes, 200 caminhões e 2.700 leituras, são 1,9 MB, ou 250 KB no fio. A exportação fica registrada em `logs` (`BANCO_EXPORTADO`).
- A gravação no banco novo é a mesma da cópia direta: transação única, mesmos IDs, sequências ajustadas, marca `migracao_concluida`.
- **O sistema antigo precisa estar nesta versão**, que tem a rota. Basta subir o zip no GitHub e a Railway atualizar. Na versão anterior, o log avisa que a rota não existe.
- Com a marca gravada, o servidor nem procura mais o sistema antigo, então liga mesmo que a Railway já tenha sido apagada. A cópia direta pelo banco também ganhou isso.
- Testado: cópia idêntica tabela a tabela (só muda a linha nova de `logs` no antigo e a marca no novo), login com a senha copiada, numeração continuando. Também os erros: senha errada, usuário que não é administrador, versão antiga sem a rota, falta de login e senha, e reinício com o sistema antigo desligado. Em todos os erros, nada é gravado.

**Proteção da migração 009 (03/11/2026).** `009_zerar_dados_de_teste.sql` só apaga se o banco ainda não tem uso real. Se existir movimentação, carregamento ou leitura a partir de 03/10/2026, nada é apagado e fica o log `ZERAR_TESTES_PULADO`. Isso protege um banco antigo que nunca recebeu a 009 (ex.: Railway numa versão anterior) ao atualizar para esta versão. Testado com um banco na migração 006:
- Com dados de novembro: nada foi apagado.
- Só com dados de setembro: zerou, como antes.
- Banco vazio: liga normal.

A cópia avisa (⚠️) quando a limpeza não rodou ou foi pulada na origem.

## 20. Etiqueta automática na impressora térmica (TLP 2844) — exatamente como foi desenhada (16/11/2026)

Ao bipar uma peça no **Carregamento**, o computador da impressora imprime a etiqueta do produto (uma por peça). Liga só no PC onde a térmica está ligada (USB); os celulares continuam bipando sem imprimir. A peça entra no caminhão do mesmo jeito, com ou sem etiqueta.

**A etiqueta sai exatamente como foi desenhada no ZebraDesigner** (pedido de 16/11/2026). O sistema não desenha etiqueta nenhuma: guarda o arquivo de cada etiqueta e imprime ele. O modelo V-JOY desenhado pelo sistema (versão de 13/11) foi retirado; os GTINs da migração 010 continuam no banco, mas não são mais impressos.

**Arquivos aceitos** (tela **Etiquetas → Térmica (ao bipar)**):
- **.prn** (recomendado): o arquivo que o ZebraDesigner gera ao imprimir "em arquivo", em ZPL. São os mesmos comandos que ele manda para a impressora, então a etiqueta sai idêntica, inclusive tamanho, posição e rotação. O tamanho vem do próprio arquivo (`^PW` e `^LL`).
- PDF/PNG: viram imagem preto e branco a 8 pontos/mm (203 dpi), no tamanho real. Servem, mas só o .prn garante a etiqueta idêntica.
- Os `.nlbl` do ZebraDesigner vêm trancados (só o próprio programa abre); por isso o caminho é gerar o .prn nele.

**Gerar o .prn no ZebraDesigner** (desde 25/11, sem precisar da opção "imprimir em arquivo" nem trocar a porta da impressora de verdade — veja o §23): uma vez só, criar no Windows a impressora **TLP 2844 - Arquivo** (mesmo driver ZDesigner, porta `FILE: (Imprimir em arquivo)`); para cada etiqueta, mandar imprimir 1 cópia nessa impressora e salvar com qualquer nome terminando em .prn (ex.: `C:\Etiquetas\1.prn`). O produto vem da tela onde o arquivo é enviado (lista "Faltam etiquetas" ou aviso do Carregamento), do nome do arquivo ou do código de barras desenhado na etiqueta.

**Ligar cada etiqueta ao produto:**
- Pelo nome do arquivo: o nome inteiro, ou uma parte com letras e números (código) ou 8 a 14 números (código de barras). Palavra comum não liga.
- Nome com a descrição: o cartão mostra até 3 produtos de descrição parecida; um toque liga (confira antes).
- No Carregamento, produto sem etiqueta entra numa faixa amarela que não trava a bipagem. **Enviar ou escolher etiqueta**: enviar o arquivo ali mesmo (fica ligado ao produto e imprime na hora) ou abrir as enviadas (as de nome mais parecido primeiro), com a **prévia** da escolhida; ao usar, imprime todas as que faltaram daquele produto.
- O mesmo desenho para vários produtos: "usar também em outro produto" (cria uma cópia ligada ao outro produto).
- Etiqueta só para um cliente: escolher o cliente no cartão.
- Várias etiquetas no mesmo produto (ex.: VOLUME 1 e VOLUME 2): saem todas, em ordem de nome, para cada peça.

**Dois jeitos de imprimir** (escolha por computador, em Configurar):
- **Direto na impressora (Zebra Browser Print), recomendado.** O programa gratuito da Zebra recebe o .prn e entrega para a impressora como está: sai idêntica ao ZebraDesigner e sem janela.
  - Instalar o Zebra Browser Print (site da Zebra, versão Windows) e deixar aberto (fica perto do relógio).
  - Na primeira vez, aceitar este site no Browser Print. Se o Chrome perguntar se o site pode acessar outros aplicativos do computador, clicar em Permitir.
  - Em Configurar: Direto na impressora → a impressora aparece → Imprimir etiqueta de teste.
  - Etiqueta que veio de PDF/PNG vai como imagem ZPL (`^GFA`) no tamanho do rolo configurado.
- **Pelo navegador.** O .prn é desenhado ponto a ponto no navegador (Zebrash, renderizador de ZPL em WebAssembly) e vai pelo driver do Windows no tamanho do próprio arquivo, pixel por pixel. Para sair sem janela:
  1. TLP 2844 como impressora padrão (desligar "Permitir que o Windows gerencie a impressora padrão").
  2. Papel do tamanho do rolo nas Preferências de impressão.
  3. Atalho com `chrome --kiosk-printing --user-data-dir="%LOCALAPPDATA%\VJOY-Impressao" --app=<endereço>/carregamento` (texto pronto na tela, botão Copiar).

**No Carregamento:** faixa verde com o jeito de imprimir, a última impressão e **↻ Reimprimir** (papel enroscou ou o Browser Print estava fechado: imprime de novo sem bipar de novo, sem carregar peça a mais). A lista fica copiada no computador (`localStorage`, atualizada a cada 6 h e ao abrir) e os arquivos são baixados antes; o desenhador (7 MB) fica guardado pelo PWA depois do primeiro uso.

**Limites:** campo que muda a cada impressão no ZebraDesigner (data, lote, série) sai com o valor que estava no .prn. Só .prn em ZPL (o formato da EMMA 193); .prn em EPL é recusado com explicação.

**Técnico:**
- Tabela `etiquetas_imagem` (011, +`formato` na 012): `formato` = `PRN` (bytes do .prn como vieram; `largura_px`/`altura_px` = `^PW`/`^LL`) ou `PNG`. mm = pontos ÷ 8 (203 dpi) ou ÷ 12 (300 dpi).
- `/etiquetas-produto/offline` agora devolve `itens: []` (o modelo V-JOY não sai nem num aparelho com a versão anterior) e `imagens: [código, cliente, id, nome, mm largura, mm altura, formato]`.
- Rotas:
  - `GET /etiquetas-imagem` (`?para=CÓDIGO` ordena pelo nome mais parecido com a descrição do produto) e `/etiquetas-imagem/:id/imagem` (PNG ou `application/octet-stream` para .prn; cache longo, o arquivo de um id nunca muda).
  - `GET /etiquetas-imagem/:id/sugestoes`.
  - `POST /etiquetas-imagem` (`formato`, até 8 MB; .prn até 2 MB), `PUT /etiquetas-imagem/:id` (`produto_codigo`, `cliente_id`, `copiar`; também o operador do carregamento) e `POST /etiquetas-imagem/:id/excluir`.
- Impressão direta (`web/src/zebra.js`): Zebra Browser Print em `http://127.0.0.1:9100` (`/available`, `/default?type=printer`, `/write` com `{ device, data }` em `text/plain`). O .prn vai igual, só com `^PQ` (cópias) e **sem `^JUS`**: o ZebraDesigner manda `^JUS` (gravar configuração na memória permanente) a cada impressão; a cada peça bipada isso desgastaria a memória da impressora, e a etiqueta sai igual sem ele.
- Desenho do ZPL: `zpl-renderer-js` 5.0.0 (MIT, Zebrash em WebAssembly) num Worker (`web/src/zpl-trabalhador.js`). O bloco só de configuração do ZebraDesigner é juntado ao da etiqueta antes de desenhar. A prévia gira 180° quando os campos vêm invertidos (o ZebraDesigner costuma mandar a etiqueta girada).
- Arquivos: `server/services/etiquetasImagem.js`, `semelhanca.js`, `server/migrations/012_etiquetas_prn.sql`; `web/src/etiqueta.js`, `zebra.js`, `zpl-trabalhador.js`, `components/EtiquetaAuto.jsx`, `pages/EtiquetasTermica.jsx`.
- Testado:
  - Num navegador de verdade, 25 verificações. Com o .prn real da EMMA 193, o desenho do sistema bateu ponto a ponto com as imagens e linhas do arquivo (267.665 pontos, 0 diferentes).
  - Na impressão direta, com um Zebra Browser Print simulado (as mesmas rotas), chegou na impressora o .prn idêntico (só sem `^JUS`). Também: Browser Print fechado e reaberto, Reimprimir, produto sem etiqueta com prévia, celular sem impressão, nenhum erro no console.
  - API: 36 verificações, incluindo o .prn voltando byte por byte.
  - Versão de teste no navegador: envio, prévia, impressão e exclusão.
  - Ainda falta uma impressão real na TLP 2844 com o Browser Print de verdade.

## 21. Rotas de entrega, rastreamento e Minha viagem (17/11/2026)

Pedido de 16/11/2026: "uma aba de rastreamento de motoristas, temos tags nos caminhões, e uma aba que faz a rota igual Rota Brasil". Depois: "faça do melhor jeito possível" (revisão e melhorias no mesmo dia). Só serviços grátis. Menu **Entregas**.

**Rotas de entrega** (Gestão e Expedição):
- Monta pela carga: os carregamentos do dia escolhido **e do dia anterior** (o caminhão carregado à tarde entrega na manhã seguinte) aparecem agrupados pela placa, e **Usar na rota** põe os clientes do caminhão como paradas (e escolhe o caminhão). Ou rota avulsa: cliente, endereço digitado ou link do Google Maps colado.
- O sistema escolhe a **melhor ordem das entregas** (menor tempo: exata até 11 paradas, aproximação boa acima disso) ou mantém a ordem que você colocou.
- Mostra o mapa com o caminho e as paradas numeradas, km, tempo dirigindo, tempo total (com a descarga em cada cliente), horário de chegada e saída em cada cliente, a volta para a fábrica, os **pedágios** com o valor do caminhão (valor por eixo × eixos), o **diesel** (km ÷ consumo × preço) e o custo da viagem.
- **Evitar pedágios:** opção que desvia das praças quando dá. **Comparar com e sem pedágio** calcula a mesma ordem de entregas pelos dois caminhos e mostra lado a lado km, tempo, pedágio, diesel e custo (com a economia ou o gasto a mais); **Usar esta** troca o mapa, o roteiro e o envio ao motorista pela escolhida.
- **Enviar ao motorista:** **WhatsApp** abre a conversa com o celular do motorista (cadastrado no caminhão) e a mensagem pronta: entregas na ordem com o horário previsto, volta, pedágio, o link do Google Maps e o link do Minha viagem. **Copiar texto** para colar em outro lugar. **Imprimir roteiro** sai numa folha A4 só com o roteiro (entregas, endereços, horários, km, pedágios, totais, espaço para nome e assinatura de quem recebeu e para observações).
- **Pedágios:** a posição das praças vem do OpenStreetMap, mas o preço não existe em nenhum serviço grátis. O valor por eixo (= tarifa do carro) é informado **uma vez por praça**, na tabela do resultado ou na aba Pedágios, e fica guardado. Ida e volta pela mesma praça pagam duas vezes; as cabines da mesma praça contam uma vez; "cobra" desmarcado tira a praça do total.
- **Endereço dos clientes** (uma vez por cliente): CEP → rua, bairro e cidade (ViaCEP); **Achar no mapa** (OpenStreetMap) e conferir o alfinete (arrastar se precisar); ou colar o link do Google Maps do lugar.
- **Caminhões** (Gestão): placa, eixos, consumo, motorista, **celular do motorista** (para o WhatsApp), link do rastreador (para as tags do localizador do Google, o botão **Usar o localizador do Google** preenche `https://www.google.com/android/find`) e, opcional, **altura, largura, comprimento, peso total e peso por eixo**.
- **Configurar** (Gestão): saída dos caminhões (fábrica), preço do diesel, minutos de descarga por cliente e a chave do OpenRouteService.
- **Carro × caminhão:** sem chave, caminho e tempo são de carro (servidor público do OSRM). Com a chave grátis do OpenRouteService (cadastro com e-mail em openrouteservice.org; 2.000 rotas por dia), o cálculo passa a ser de caminhão e **considera as medidas e o peso cadastrados** (desvia de viaduto baixo, ponte e rua onde o caminhão não passa). Recomendado cadastrar. Se o serviço não achar caminho com as medidas ou não conseguir desviar do pedágio, a rota sai sem essa opção e a tela avisa.

**Rastreamento** (Gestão e Expedição): mapa com a última posição de cada caminhão (verde até 5 min, amarelo até 1 h, cinza mais antiga), de onde veio, velocidade, **parado há quanto tempo ou em movimento** e entregas confirmadas hoje. **Trajeto do dia** mostra **perto de onde o caminhão está** (rua e cidade), por onde passou (linha roxa), a rota planejada (tracejada), km rodados, tempo em movimento, as **paradas de 5 min ou mais** (horário, duração e o cliente da rota, se foi perto dele) e as entregas. **Rastreador ↗** abre o localizador (ou a página do rastreador) do caminhão; **Colar posição** aceita o link do Google Maps — inclusive o link de rotas que sai do localizador do Google, do qual vale o ponto de chegada (onde a tag está), nunca o de saída —, a coordenada em número ou em graus (26°55'09.8"S 49°03'57.2"W) ou a mensagem com latitude e longitude. Atualiza sozinho a cada 20 s com a tela aberta.

**De onde vem a posição de cada caminhão:**
1. **Celular do motorista, tela Minha viagem:** o motorista entra com o perfil Motorista, escolhe o caminhão e toca em Iniciar viagem. A posição vai a cada minuto (ou a cada 150 m) enquanto a tela estiver aberta; a tela não apaga sozinha. Sem internet, fica guardada no celular e vai quando a conexão voltar. Um site não consegue mandar a posição com a tela desligada.
2. **App grátis Traccar Client** (Android e iPhone), funciona com a tela desligada: identificador = placa; URL do servidor = endereço mostrado no Rastreamento (só a Gestão vê); frequência 60 s. O endereço aceita até 30 posições por minuto por caminhão.
3. **Tags no localizador do Google** (app Encontre meu dispositivo / Find Hub), que é o que a empresa usa: a posição não chega sozinha e não tem como chegar — o Google não oferece nenhuma forma de outro sistema ler a posição das tags (não existe API e a posição é criptografada de ponta a ponta). A tag também só se atualiza quando um celular Android passa perto dela. Uso no sistema: link do localizador no caminhão (**Rastreador ↗**) e **Colar posição** com o link de rotas ou do lugar no Google Maps. Para acompanhar a viagem de verdade, use 1 ou 2.
   - Rastreador com chip e plataforma própria (não é o caso das tags do Google): se a plataforma enviar posições para outro sistema (webhook ou API de envio), usa o mesmo endereço do item 2, com a placa como identificação.

**Minha viagem** (Motorista; a Expedição também vê): rota de hoje do caminhão, mapa, próxima entrega destacada com a **distância até ela** (em linha reta, pelo GPS), **navegação dentro do app** (desde 23/11, veja o §22) ou Google Maps / Waze até cada cliente e **✓ Entreguei** (hora e posição; sem internet fica guardada e vai depois, sem duplicar). **Chegou perto do cliente** (150 m): o celular vibra, a entrega fica em destaque e lembra de tocar em Entreguei — nunca confirma sozinho. O motorista só vê Início e Minha viagem, e o Início leva direto para Minha viagem.

**Custo e regras de uso:** OpenStreetMap, OSRM, ViaCEP, Overpass e OpenRouteService (plano grátis) não cobram. OpenStreetMap: no máximo 1 pedido por segundo, com a identificação do sistema, endereços e lugares repetidos ficam na memória, e o "perto de onde está" só é consultado quando alguém abre o caminhão. Pedágios: uma consulta pequena ao Overpass por pedaço de ~150 km da rota. Posições ficam 120 dias. Para gastar menos do plano grátis do servidor e do banco, as posições não avisam os outros aparelhos (o Rastreamento consulta a cada 20 s só com a tela aberta).

**Técnico:**
- Migração `013_frota_rotas_rastreamento.sql`: `veiculos`; endereço e `lat`/`lon` em `clientes`; `pracas_pedagio` (`osm_id` = nó do OpenStreetMap, via com id negativo; `valor_eixo`, `ignorar`); `rotas` (paradas e resultado em JSONB); `posicoes` (fonte `CELULAR`, `APP`, `RASTREADOR` ou `MANUAL`); `entregas` (única por rota e parada); perfil `MOTORISTA`.
- Migração `014_rotas_caminhao_whatsapp.sql`: em `veiculos`, `altura_m`, `largura_m`, `comprimento_m`, `peso_t`, `peso_eixo_t` e `telefone` (55 + DDD + número); índice em `carregamentos(criado_em)`.
- Permissões novas: `rotas` e `rastreamento` (Gestão, Expedição), `motorista` (Motorista, Expedição). Configuração, caminhões e chave de conexão pedem `cadastros` (Gestão).
- Serviços: `server/services/geo.js` (ViaCEP; Nominatim com fila de 1,1 s, busca e reverso; OpenRouteService `driving-hgv` com chave — `options.avoid_features: ["tollways"]` e `options.vehicle_type: "hgv"` + `options.profile_params.restrictions` em metros e toneladas — ou OSRM com `exclude=toll`; se o serviço recusar a opção, tenta sem ela, primeiro largando o desvio de pedágio e só depois as medidas; Overpass por caixas de ~150 km com `barrier=toll_booth` e cabine a até 80 m do traçado; coordenadas em links do Google Maps, inclusive o link curto, seguindo o redirecionamento só dentro do Google e sem baixar a página — ordem de leitura: alfinete `!3d!4d`, `/place/lat,lon`, `destination`/`daddr`, `q`/`query`, graus/minutos/segundos e só por último o centro do mapa `@lat,lon`; link de rotas `/maps/dir/` usa só o destino: `destination=`, último trecho `lat,lon` ou o último par `!1d` (longitude) `!2d` (latitude), e se não achar devolve nada em vez da origem ou do centro), `ordemEntrega.js` (Held-Karp até 11 paradas; vizinho mais perto + 2-opt acima), `rotas.js`, `rastreamento.js` (parado/andando pelas posições das últimas 6 horas; limite de 30 posições por minuto por caminhão no endereço sem login).
- Endereços dos serviços trocáveis por variáveis (usado nos testes): `GEO_VIACEP_URL`, `GEO_NOMINATIM_URL`, `GEO_OSRM_URL`, `GEO_ORS_URL`, `GEO_OVERPASS_URL`. A chave do OpenRouteService também pode vir de `ORS_CHAVE`.
- Rotas da API:
  - `GET /geo/cep/:cep`, `GET /geo/endereco` (`texto`, ou `logradouro`, `numero`, `bairro`, `cidade`, `uf`), `GET /geo/onde?lat=&lon=` (rua e cidade da posição), `POST /geo/link`.
  - `GET/PUT /rotas/config`, `GET /veiculos` (`?todos=1`), `POST /veiculos`, `PUT /veiculos/:id`, `GET /rotas/clientes`, `PUT /rotas/clientes/:id`, `GET /rotas/carregamentos?data=` (o dia e o anterior, com `dia_anterior`).
  - `POST /rotas/calcular` (`evitar_pedagio`; devolve `desvio_pedagio`, `restricoes`, `restricoes_usadas`, `aviso_rota`), `GET/PUT /pedagios`, `GET /rotas` (`?data=&veiculo_id=`), `POST /rotas`, `GET /rotas/hoje?veiculo_id=`, `GET /rotas/:id`, `POST /rotas/:id/excluir`.
  - `GET /rastreamento/frota` (com `situacao` = `parado`/`andando` e `parado_desde`), `GET /rastreamento/trajeto?veiculo_id=&data=`, `POST /rastreamento/posicoes`, `POST /rastreamento/colar`, `POST /rastreamento/entregas`, `GET /rastreamento/conexao`, `POST /rastreamento/conexao/trocar`.
  - Sem login (chave de 24 caracteres no endereço): `GET/POST /api/rastreamento/entrada/<chave>`. Aceita OsmAnd (`?id=PLACA&lat=&lon=&timestamp=&speed=`, velocidade em nós), o JSON do Traccar Client novo (`device_id`, `location.coords`), JSON genérico (`placa`, `lat`, `lon`, `data_hora`, `velocidade` em km/h) ou texto com link do Google Maps (`?placa=`). Trocar a chave invalida a antiga; mais de 30 posições por minuto do mesmo caminhão: 429.
  - Número de caminhão ou rota inválido (ex.: "abc") vira aviso 400/404, não erro interno.
- Cliente: `web/src/components/Mapa.jsx` (Leaflet 1.9.4 e o mapa do OpenStreetMap, baixados só nas telas novas), `pages/Rotas.jsx`, `Rastreamento.jsx`, `Motorista.jsx`, `rotas-util.js`, `estilo-rotas.css`. A folha do roteiro é desenhada fora da tela e só aparece na impressão.
- Testado sem internet, com os serviços de mapa simulados nas mesmas rotas e formatos:
  - API: 117 verificações (ordem igual à melhor por força bruta, km, horários, pedágio por eixo, ida e volta, cabine desenhada como via, praça que não cobra, falhas dos serviços, chave do OpenRouteService, posições do celular, entrega sem duplicar, entradas OsmAnd/JSON/texto, chave errada e troca de chave) e mais 35 das melhorias (evitar pedágio no OSRM e no OpenRouteService, servidor que recusa o desvio, medidas enviadas e o caminho sem elas quando não há rota, matriz sem opções, celular normalizado, medidas inválidas, perto de onde está com memória, parado/andando, limite de 30 por minuto, carregamentos de ontem, ids inválidos).
  - Navegador de verdade: 61 verificações nas três telas (incluindo comparação com e sem pedágio, WhatsApp com a mensagem certa, folha impressa, medidas do caminhão, paradas do dia, aviso de chegada e o celular sem internet). Mais 13 verificações abrindo todas as telas do menu com os 6 perfis.
  - Versão de teste no navegador: 15 verificações. Links do Google Maps: link curto, redirecionamento para fora do Google recusado, endereço com % quebrado, link de rotas (destino em número, em `destination=`, com nome e par codificado, sem destino → nada), lugar pela coordenada, `q=` antes do centro, graus/minutos/segundos.
  - Ordem das entregas: 200 casos aleatórios (até 8 paradas, com e sem volta) iguais à força bruta; 11 paradas em menos de 10 ms.
  - Ainda falta usar com os serviços de verdade (internet) e o app Traccar Client num celular. Os formatos de `exclude=toll` (OSRM) e de `avoid_features`/`restrictions` (OpenRouteService) seguem a documentação desses serviços; se algum recusar, a rota sai sem a opção e com aviso.

## 22. Pesquisar produto, Localizar tags e navegação dentro do app (23/11/2026)

Pedido de 23/11/2026: "na aba produto, precisa ter pesquisar produto, e preciso que você faça a parte localizar a tag dos caminhões mesmo que seja uma aba de redirecionamento, e a roteirização também precisa funcionar dentro do app". Respostas: navegação dentro do app (curvas com voz, km e tempo que faltam, recálculo ao sair da rota); Localizar tags como tela com botão; o sistema roda na Railway (conta nova).

**Pesquisar produto:**
- **Produtos** (Cadastros): "🔎 Pesquisar produto" — código, código de barras (inclusive os ligados ao produto), código do laboratório ou palavras da descrição, **em qualquer ordem, com ou sem acento** e sem diferença de maiúsculas ("baú plus" acha BAU LINHO PLUS 088). Pesquisa enquanto digita, depois de uma pausa. O código igual ao digitado vem primeiro. **Onde está** abre o produto no Consultar.
- **Consultar código** (Dia a dia; Estoque, Expedição, Conferência e Gestão): "Pesquisar produto pelo nome", para quem está sem a etiqueta — até 30 produtos com as peças na empresa; tocar no produto mostra o mesmo resultado de bipar (onde está, quanto tem, pedidos em aberto).
- As outras telas que procuram produto (ligar código de barras, etiquetas) usam a mesma pesquisa.

**Localizar tags** (menu Entregas; Gestão e Expedição): botão grande **Abrir o localizador do Google** (aba nova; no Android também o app), a lista dos caminhões com a última posição que o sistema tem, **Abrir no localizador**, **Colar posição** (o link de rotas do Google Maps; vale o ponto de chegada, que é onde a tag está) e **Ver no mapa** (abre o caminhão no Rastreamento). O passo a passo fica na própria tela. Lembrete: o Google não deixa outros sistemas lerem a posição das tags (§21).

**Navegação dentro do app** (Minha viagem → **🧭 Navegar no app**):
- Tela cheia: em cima a próxima manobra (seta, distância e a frase — "Vire à esquerda na Rua XV de Novembro", "Na rotatória, pegue a segunda saída", "Chegada em 2. Cliente X") e a seguinte, se vier logo depois; no meio o mapa seguindo o caminhão (seta no sentido da rota; o zoom aproxima na cidade e afasta na estrada; arrastar o mapa para de seguir e aparece **Centralizar**); embaixo o cliente, km, tempo e horário de chegada, e os botões **Voz**, **Recalcular** e **Sair**.
- **Voz em português** com a voz do próprio celular (grátis): cada manobra de longe, perto e na hora (mais cedo na estrada), "Siga em frente por 12 quilômetros" nos trechos longos, "Você chegou em …", "Entrega confirmada. Próximo destino: …". O botão Voz desliga e fica lembrado no celular.
- **Saiu da rota** (3 posições seguidas longe do caminho, por 5 s ou mais, considerando a precisão do GPS): "Recalculando a rota." e caminho novo a partir de onde o caminhão está (no máximo um recálculo automático a cada 15 s).
- **Chegou no cliente** (a 40 m do fim do trecho ou a 60 m do cliente): a faixa fica verde, o celular vibra e fala, e aparece **✓ Entreguei**; depois de confirmar, segue para a próxima entrega e, no fim, para a volta à fábrica. Entrega confirmada antes de chegar ao lugar: recalcula sem passar por lá.
- Liga a viagem junto (a posição vai para o escritório) e começa na hora com a última posição do GPS. Sem internet: continua com o caminho já baixado (sem recálculo). Google Maps e Waze continuam em cada entrega, como alternativa.
- O caminho segue as regras da rota salva: caminhão (OpenRouteService com a chave, considerando as medidas) ou carro (OSRM), e desvia de pedágio se a rota foi salva assim.
- WhatsApp para o motorista: "Navegar pelo app e confirmar as entregas (Minha viagem): link".

**Técnico:**
- `POST /rotas/:id/navegacao` (`motorista` ou `rotas`), corpo `{ lat, lon, feitas: [ordens] }`. Devolve:
  - `coordenadas`: traçado simplificado a 3 m sem perder os pontos das manobras e dos fins de trecho, com 6 casas;
  - `passos`: `i` (índice do ponto da manobra), `tipo` (partida, curva, fim_da_via, manter, entrar, sair, convergir, rotatoria, sair_rotatoria, retorno, nome, continuar, chegada), `lado`, `grau`, `saida`, `nome`, `ref`, `destino`, `distancia_m`, `duracao_s`, `perna` e `texto`;
  - `destinos`: as entregas que faltam, na ordem da rota, e a volta, com `fim` (índice do fim do trecho), km e tempo.
  
  Entregas já confirmadas (no servidor ou guardadas no celular) ficam de fora; sem nada a fazer: `fim: true`. No máximo 12 por minuto por usuário (429 `MUITOS_RECALCULOS`); sem posição: 400 `SEM_POSICAO`.
- `server/services/geo.js`: `tracado(..., { passos: true })` — OSRM `steps=true` (type/modifier → tipo, lado e grau; placas de `destinations`; índice pelo `maneuver.location`) ou OpenRouteService `language: "pt"` (tipos 0–13 e `way_points`). Frases em `textoDoPasso` ("na"/"no" conforme a via; saída da rotatória por extenso). `simplificarComFixos`.
- `web/src/navegacao.js` (funções puras): onde o caminhão está na rota (segmento mais perto; um trecho atrás da posição anterior, ou mais de 3 km à frente, só ganha se estiver 60 m mais perto, para não pular de sentido numa ida e volta pela mesma estrada), próxima manobra, metros e tempo que faltam (pela duração de cada passo), fora da rota, o que falar e quando.
- `web/src/components/Navegacao.jsx`: a tela, o GPS (`watchPosition` de alta precisão), a voz (`speechSynthesis`, pt-BR) e o mapa (Leaflet). `components/ColarPosicao.jsx` (Rastreamento e Localizar tags) e `pages/LocalizarTags.jsx`; o Rastreamento abre um caminhão pelo endereço (`/rastreamento?veiculo=ID`).
- Pesquisa de produto: `GET /produtos?busca=&limite=` (`pesquisarProdutos`: cada palavra precisa aparecer em algum campo; acentos tirados com `translate(lower(...))`, sem extensão do Postgres; `%`, `_` e `\` escapados). `GET /consulta/:codigo?tipo=produto` não confunde com cliente ou rua de mesmo código.
- Nenhuma migração nova.
- Testado sem internet (serviços de mapa simulados; para a navegação, um caminho em L com uma curva por trecho, nos formatos do OSRM e do OpenRouteService):
  - API: 42 verificações (pesquisa de produto; navegação: manobras, frases, índices, fins de trecho, entregas feitas, volta, OSRM e OpenRouteService com medidas e desvio de pedágio, erros, permissões e limite).
  - Funções da navegação e frases: 46 verificações.
  - Navegador de verdade, dirigindo com o GPS simulado num celular: 37 verificações (aviso da curva com voz, depois da curva, saiu da rota e recalculou, chegou, Entreguei, próxima entrega, voz desligada, Centralizar e Sair; pesquisa no Consultar e em Produtos; Localizar tags com colar posição e Ver no mapa).
  - Os testes anteriores continuam passando: API 117 + 35, navegador 68, todas as telas com os 6 perfis 13, versão de teste 18.
  - Ainda falta usar com os serviços de verdade, num celular na rua: as frases dependem dos dados de cada serviço (nomes de rua do OpenStreetMap).

## 23. Etiqueta automática mais fácil de preparar (25/11/2026)

Pedido de 25/11/2026: "não tem imprimir para arquivo", "vai dar muito trabalho salvar um por um", "me dê uma solução mais fácil".

- **Não precisa fazer todas as etiquetas.** Etiquetas → Térmica mostra **📋 Faltam etiquetas**: os produtos que saíram nos carregamentos dos últimos 60 dias e ainda não têm etiqueta, do que mais sai para o que menos sai, com **📤 Enviar arquivo** em cada um (a etiqueta já fica ligada ao produto).
- **No Carregamento**, produto bipado sem etiqueta: o aviso amarelo tem **Enviar ou escolher etiqueta** → **📤 Enviar o arquivo da etiqueta**. Ela fica ligada ao produto bipado e as etiquetas que faltaram saem na hora. Quem carrega o caminhão (perfis com `saida`: Estoque, Expedição, Conferência) também pode enviar.
- **Arquivo com qualquer nome** (1.prn, 2, …). O produto vem de onde o arquivo foi enviado (lista ou aviso), do nome do arquivo ou do **código de barras desenhado na etiqueta** (EAN/GTIN — o texto do ZebraDesigner vem como imagem no .prn, mas o código de barras vem em ZPL). O tipo é descoberto pelo conteúdo (ZPL, PDF, PNG ou JPG), então arquivo sem extensão também serve.
- **Sem a opção "imprimir para arquivo" no ZebraDesigner:** criar uma vez no Windows a impressora **TLP 2844 - Arquivo**: Impressoras e scanners → Adicionar impressora → "A impressora que eu quero não está na lista" → "Adicionar uma impressora local ou de rede com configurações manuais" → porta existente `FILE: (Imprimir em arquivo)` → o mesmo driver ZDesigner da TLP 2844 ("usar o driver já instalado") → nome TLP 2844 - Arquivo. No ZebraDesigner, imprimir 1 cópia nessa impressora e salvar com qualquer nome terminando em .prn. A impressora de verdade não muda. Na primeira etiqueta, comparar com a impressa pelo ZebraDesigner; se a escuridão ou a velocidade da impressora nova forem diferentes, igualar em Preferências de impressão.
- Correção: arquivo com o nome exato do código (ex.: `BBK079PKLF.prn`) não ligava ao produto (o ".prn" entrava no código); agora liga.

**Técnico:**
- `GET /etiquetas-imagem/faltando?dias=60` (`cadastros` ou `saida`): itens de carregamentos não cancelados no período, de produtos sem nenhuma etiqueta, somados por produto (quantidade e número de carregamentos), até 200.
- `POST /etiquetas-imagem` aceita `saida` além de `cadastros` e devolve `ligada_por` (`produto`, `nome`, `codigo_de_barras` ou null). `codigosDoPrn` lê o `^FD` dos campos de código de barras (`^B…`, menos `^BY`), sem os prefixos do QR (`QA,`) e do Code 128 (`>;`); liga quando o código (com ou sem o zero da frente) bate com um produto só (código, código de barras principal, códigos ligados ou GTIN de `produto_etiquetas`).
- `web/src/etiquetaArquivo.js`: preparo do arquivo (tipo pelo conteúdo) e o passo a passo da impressora "TLP 2844 - Arquivo", usados na Térmica e no aviso do Carregamento.
- Nenhuma migração nova.
- Testes: API 18 (códigos de barras do .prn, nomes de arquivo, GTIN com zero, permissões, lista do que falta com período, carregamento cancelado e produto já com etiqueta); navegador 12 (lista com envio no produto, vários arquivos ligando pelo código de barras, aviso do Carregamento com arquivo sem extensão imprimindo na hora pelo Zebra Browser Print simulado e de novo na leitura seguinte). A etiqueta exata (25 verificações), a versão de teste das etiquetas e todas as telas com os 6 perfis continuam passando.

## 24. Estação de etiquetas: bipa no celular, a lista vai se formando e imprime tudo de uma vez (25/11/2026)

Pedidos de 25/11/2026: "lembrando que estamos bipando no celular" e "quando for bipando vai formando uma lista e imprime tudo de uma vez".

- A TLP 2844 fica no USB de um computador e quem carrega o caminhão bipa no celular. A tela **🖨️ Estação de etiquetas** (menu Dia a dia) fica aberta nesse computador. Conforme os celulares bipam no Carregamento, a lista **Para imprimir** vai se formando ali, por caminhão: produto, peças no caminhão, já impressas e para imprimir.
- **Tudo de uma vez** (o jeito padrão): na estação, **Imprimir tudo** (ou **Imprimir** em cada caminhão) — sai tudo de uma vez, produto por produto (uma etiqueta por peça). O botão fica só no computador da impressora (26/11/2026, escolha da usuária). No celular, a barra **🏷️ Etiquetas** do Carregamento só informa: quantas faltam imprimir, quantas já saíram, quantas estão sem etiqueta e onde elas saem. Quer cada peça saindo assim que é bipada? Em "Quando imprimir", escolha **Na hora**.
- **Uma vez, no computador da impressora:** instalar o Zebra Browser Print → Estação de etiquetas → "Configurar impressora e imprimir teste" → "Direto na impressora" → imprimir o teste → dar um nome ao computador → **Ligar a estação** (assim os celulares mostram em qual computador as etiquetas saem). Ao abrir de novo, liga sozinha. No modo "Na hora", a tela pode ficar atrás de outras janelas mas o computador não pode dormir (a tela pede para ficar acesa). A lista e o "Imprimir tudo" funcionam com a estação ligada ou desligada.
- **A mesma peça nunca sai duas vezes:** quem imprime reserva antes no servidor (outra estação, outro clique ou o Carregamento do computador da impressora não pegam as mesmas peças). A que não sair (Browser Print fechado, impressora sem etiqueta) **volta para a lista**, com o aviso "A última etiqueta não saiu" e **Imprimir de novo**.
- A lista fica no servidor: a estação pode fechar e abrir sem perder nada. Peça retirada do caminhão (Desfazer, Tirar do caminhão) sai da lista sozinha. **Não imprimir** tira da lista as de um caminhão sem imprimir (ex.: cliente que não usa etiqueta). Caminhão fechado continua na lista por 3 dias.
- **Produto sem etiqueta:** aparece em amarelo na lista, com "Enviar ou escolher etiqueta"; as que faltam saem na hora. No celular a barra mostra "N sem etiqueta".
- **No celular**, a barra diz onde as etiquetas saem: "Vão para a lista da Estação de etiquetas (nome do computador): lá, toque em Imprimir tudo", "Saem na Estação (nome) assim que você bipa" (modo Na hora) ou, em amarelo, "As etiquetas ficam na lista. No computador da impressora, abra Estação de etiquetas e toque em Imprimir tudo" (nenhuma estação ligada). Muda na hora quando a estação liga, desliga ou muda o modo.
- **No próprio computador da impressora**, o Carregamento com "Imprimir etiqueta ao bipar" continua imprimindo a peça bipada ali (reservando, sem duplicar) e tem **Imprimir agora** para as que ficaram; com a Estação aberta no mesmo computador, quem decide é ela. Leitura feita sem internet nesse computador: a etiqueta sai quando a leitura for enviada.
- Duas estações ligadas: as duas avisam (nada sai em dobro, mas as etiquetas podem se dividir entre as impressoras).
- Quem abre a estação: Estoque, Expedição, Conferência, Gestão e Administrador (permissão `etiquetas`).

**Técnico:**
- Migração `016_etiquetas_por_caminhao.sql`: tabela `carregamento_etiquetas (carregamento_id, produto_id, impressas)`. Para imprimir = `carregamento_itens.quantidade − impressas`. As peças que já estavam nos caminhões quando a versão entrou contam como impressas. (A `015_leituras_quantidade.sql`, da primeira versão da estação, continua: guarda a quantidade de cada leitura.)
- `server/services/estacaoEtiquetas.js`: `GET /estacao-etiquetas/pendentes[?carregamento_id=&estacao=&nome=]` (caminhões abertos e fechados há até 3 dias; `tem_etiqueta` por produto); `POST /estacao-etiquetas/reservar {carregamento_id, itens?: [{produto_id | codigo, quantidade}], dispensar?}` com o caminhão travado (`FOR UPDATE`), devolve só o concedido; `POST /estacao-etiquetas/devolver`; `POST /estacao-etiquetas/ligar|desligar` e `GET /estacao-etiquetas/estado` (estações ligadas com o nome e o modo de cada uma: `lista` ou `hora`; a estação manda o modo no `ligar` e no `pendentes`). O pedido de impressão pelo celular (`POST /carregamentos/:id/imprimir-etiquetas`), da primeira versão desta tela, saiu: imprimir é no computador da impressora. `GET /carregamentos/:id` traz `etiquetas_impressas` e `tem_etiqueta` em cada item. Registro das estações só na memória do servidor.
- `web/src/etiqueta.js`: `imprimirReservando` (reserva → imprime → devolve o que não saiu) e `imprimirQuantidade` (lotes de 50). Etiqueta de imagem maior que o rolo configurado sai no tamanho dela (antes encolhia). `web/src/pages/EstacaoEtiquetas.jsx`, `EtiquetasDoCaminhao` no Carregamento. O aviso de desligada ao fechar a página vai com `keepalive` e passa pelo service worker (regra `NetworkOnly` em `web/vite.config.js`); sem isso o Chrome o perde.
- Testes: API 49 (lista se formando, o celular sem pedido de impressão, reserva sem duplicar inclusive duas ao mesmo tempo, devolução, peça retirada, dispensar, por código, cancelado e fechado há mais de 3 dias, estações com o modo de cada uma, permissões, migração 017 e EAN-13); navegador 39 (celular Pixel 7 e estação: lista, o celular só informando e sem botão, "Imprimir" do caminhão saindo com ^PQ2, "Imprimir tudo", produto sem etiqueta, modo na hora com o celular dizendo "assim que você bipa", impressora sem responder, desfazer, não imprimir, computador da impressora bipando sem duplicar, estação desligada imprimindo a lista, duas estações, tela estreita).

## 25. As etiquetas que ela mandou e "guardar sozinho" as do ZebraDesigner (26/11/2026)

Pedido de 26/11/2026: "vc n consegue pegar os modelos que mandei de etiqueta e armazenar?". Resposta da usuária: guardar as 5 da EMMA.

- **Já guardadas (migração `017_etiquetas_emma.sql`)**, todas no tamanho da etiqueta da EMMA (100 x 70 mm, 203 dpi):
  - **KING 193X203**: o .prn do ZebraDesigner, exatamente como veio.
  - **SOLTEIRO 88X188**, **SOLT ESPEC 96X203** e **QUEEN 158X198**: do "Etiquetas emma Rev 2.0.pdf" (a revisão com os SKUs certos). Cada página virou um arquivo de impressora igual ao da 193: mesma escala do código de barras (5 pontos por barra fina, como o `^BY5` da 193), girada 180° como a 193 sai e com os mesmos ajustes de tinta e velocidade. As barras foram acertadas nos 5 pontos e os quatro códigos foram conferidos com o leitor do sistema na prévia desenhada pelo próprio sistema.
  - Essas quatro estão ligadas aos produtos do catálogo (código = EAN da etiqueta sem o último número: 425182253890, …891, …893, …894). Produto que já tiver etiqueta própria fica só com a dele.
  - **CASAL 138X188**: guardada, mas **sem produto**. Só existe no PDF avulso "ETIQUETA 138", onde o SKU está "EBB8R138188MKP" (8 no lugar do B; nas outras esse erro foi corrigido na Rev 2.0, e na Rev 2.0 a página da 138 repete a do 96). Se o SKU estiver certo, ligue com um toque (na lista da estação: "Enviar ou escolher etiqueta" → escolher "EMMA 138…"); se não, mande a certa.
- **KINGSTAR (228 arquivos .nlbl) e as antigas (.lbl):** são arquivos trancados do ZebraDesigner (criptografados); só ele abre. Cada uma precisa ser impressa uma vez para arquivo. Para não salvar e enviar uma por uma: **Etiquetas → Térmica → 📂 Guardar sozinho as etiquetas do ZebraDesigner** (também na Estação de etiquetas): criar a pasta `C:\Etiquetas`, apontar a impressora **TLP 2844 - Arquivo** para a porta local `C:\Etiquetas\etiqueta.prn` (Local Port: o Windows grava sem perguntar o nome), escolher a pasta na tela e imprimir as etiquetas no ZebraDesigner. Cada uma entra na hora, ligada ao produto pelo código de barras de dentro dela; se não ligar, escolhe-se o produto ali mesmo. Funciona no Chrome e no Edge. Comece pelos produtos de "Faltam etiquetas".
- Ligação pelo código de barras: o EAN-13 da etiqueta também liga ao produto cadastrado com os 12 primeiros números (como os da EMMA: 425182253894 = EAN 4251822538943), só com o dígito verificador certo.
- PDF de página inteira (como os da EMMA: A4 com a etiqueta ocupando a folha) enviado pela tela vai no tamanho da folha. As da EMMA vindas de PDF foram ajustadas aqui ao tamanho da etiqueta; para uma etiqueta idêntica à do ZebraDesigner, o melhor é imprimir dele pela captura acima.

**Técnico:**
- `web/src/components/GuardarEtiquetas.jsx`: `showDirectoryPicker` (pasta lembrada no IndexedDB; "Continuar vigiando" pede a permissão de novo), volta a cada 1,5 s, arquivo novo ou gravado por cima só é enviado quando parar de mudar, os que já estavam na pasta ficam num botão à parte, arquivo que não é ZPL é ignorado, nome repetido ganha a hora. Envio por `POST /etiquetas-imagem` (ligação pelo código de barras) e `PUT /etiquetas-imagem/:id` para escolher o produto.
- As da EMMA: gerador em Python (pdftoppm + PIL; `:Z64:` = zlib + base64 + CRC-16/XMODEM, o formato que o ZebraDesigner usou na 193). Teste no navegador, 17 verificações: as 5 aparecem em Etiquetas → Térmica (4 ligadas, a 138 sem produto), a prévia de cada uma (o .prn guardado, desenhado pelo sistema) tem 799 x 559 pontos, fica de pé, e o código de barras lê o EAN certo com o leitor do sistema; imprimir manda o arquivo guardado sem `^JUS`.
- Testes: pasta simulada no navegador, 15 verificações (ligação pelo EAN-13, gravado por cima, arquivo ainda sendo gravado, .txt ignorado, antigos, escolher o produto, também na estação). Continuam passando: etiqueta exata 25, etiqueta fácil (API 18 e navegador 12), versão de teste (etiquetas com a estação e as da EMMA; rotas 18), navegação (API 42, unidade 46, navegador 37), rotas (API 117), melhorias (API 35) e todas as telas com os 6 perfis.

## 26. Etiqueta nova substitui a anterior sozinha (26/11/2026)

Pedido de 26/11/2026: "faça isso pra mim" (refazer uma etiqueta no ZebraDesigner e mandar de novo não pode deixar as duas saindo a cada peça).

- Quando chega uma etiqueta para um produto que já tem etiqueta, **a nova fica no lugar da anterior**. Vale para o "Guardar sozinho", o "Enviar etiquetas", o "Ligar" de um cartão e o "usar também em outro produto". A anterior não é apagada: fica guardada no fim da lista, marcada **"Substituída em (data) por uma etiqueta nova de (produto)"**.
- **Manter as duas** (produto com volume 1 e volume 2 em arquivos separados): aparece logo na tela onde a nova entrou (Guardar sozinho e resumo do Enviar etiquetas). No cartão da substituída também há **usar as duas** e **voltar a usar esta** (a antiga volta e a nova vira a substituída).
- **Excluiu a nova** (veio errada)? A que ela tinha substituído volta a valer sozinha, se o produto ficou sem nenhuma.
- A etiqueta só de um cliente e a geral continuam convivendo: a troca é só entre as do mesmo cliente (ou entre as gerais). Mudar uma etiqueta de cliente troca a que já valia para o cliente novo. "Desligar" só tira do produto, sem marcar como substituída.
- "Só as sem produto" não conta as substituídas; na janela de escolher etiqueta elas aparecem com "substituída (era de …)".

**Técnico:**
- Migração `018_etiquetas_substituidas.sql`: `etiquetas_imagem.substituida_em`, `substituida_produto_id` e `substituida_por`.
- `server/services/etiquetasImagem.js`: `substituirAnteriores` (tira o produto das outras do mesmo produto e cliente e marca de qual produto eram e por qual foram trocadas). `POST /etiquetas-imagem` e `PUT /etiquetas-imagem/:id` aceitam `manter: true` (não troca nada) e devolvem `substituidas: [{ id, nome }]`. Ligar de novo uma substituída tira a marca. `POST /etiquetas-imagem/:id/excluir` devolve `voltaram` (as que voltaram a valer). A cópia dos computadores (`/etiquetas-produto/offline`) só tem as ligadas, então a substituída não imprime.
- Testes: API 18 (troca pelo produto e pelo código de barras, impressão só com a nova, cliente × geral, manter as duas, usar as duas, voltar a usar, cópia para outro produto, excluir a nova traz a anterior, desligar, mudar o cliente, permissões); navegador 12 (Guardar sozinho com a versão refeita e "Manter as duas", resumo do Enviar etiquetas, cartão da substituída com "voltar a usar esta" e "usar as duas", excluir a nova). Continuam passando: estação (API 49 e navegador 39), etiquetas da EMMA 17, Guardar sozinho 15, etiqueta fácil (18 e 12), etiqueta exata, versão de teste e todas as telas com os 6 perfis.

## 27. Robô que converte as .nlbl pelo próprio ZebraDesigner (26/11/2026)

Pedido de 26/11/2026: "quero que vc mude de nlbl pra prm" → "vc consegue fazer um robô pra descriptografar?" (não: o .nlbl é trancado e a trava não é quebrada) → "sim" ao robô que usa o próprio ZebraDesigner.

- `ferramentas/robo-etiquetas/` (entregue como `robo-etiquetas.zip`; não faz parte do sistema publicado). `1-Preparar-impressora.bat` (uma vez, como administrador) cria a impressora **TLP 2844 - Robo** com o driver da TLP 2844 de verdade e a porta local `C:\Etiquetas\robo\etiqueta.prn`, copia as preferências da de verdade e faz um teste (o arquivo tem que sair em ZPL). `2-Converter-etiquetas.bat` abre cada .nlbl da pasta escolhida no ZebraDesigner, aperta Ctrl+P, escolhe a TLP 2844 - Robo e clica em Imprimir; o .prn vai para `C:\Etiquetas\prontas` com o nome da etiqueta e o ZebraDesigner fecha sem salvar. No sistema: Etiquetas → Térmica → Enviar etiquetas.
- A "TLP 2844 - Arquivo" e a pasta `C:\Etiquetas` do Guardar sozinho não mudam. A impressora padrão (a estação imprime nela) é conferida a cada etiqueta e volta no fim.
- Só clica em Imprimir com a TLP 2844 - Robo escolhida e conferida; fora do WPF escolhe só pelo teclado; cliques com tempo-limite; nunca aperta Enter; não imprime sem ver o nome da etiqueta na janela. T = teste com 3; A = todas, continuando de onde parou. Erro → `C:\Etiquetas\robo\diagnostico.txt` e `relatorio.csv`.
- **Não testado no Windows nem no ZebraDesigner**; conferido por leitura e por checagem estrutural em Python. Detalhes no projeto: `claude/robo-etiquetas/decisoes.md`.

## 28. Banco no Supabase e servidor no Render (03/12/2026)

Pedido de 03/12/2026: "meu plano gratis do railway acabou vc consegue ver o banco de dados dele e fazer no supabase?" → "me passa o passo a passo". Respostas: a Railway não abre mais; **começar do zero** (sem pagar a Railway para tirar os dados); servidor no **Render grátis**.

- Com o plano acabado, a Railway desliga o banco e ninguém de fora lê os dados. Para tirar depois: plano Hobby por um mês, ligar o acesso público do Postgres e usar `MIGRAR_DE` (seção Hospedagem) — só enquanto o banco novo estiver sem uso (a cópia não mistura; `MIGRAR_FORCAR=sim` apaga o novo). Começando do zero, o sistema sobe com o catálogo e as etiquetas da EMMA (migrações); o administrador vem de `ADMIN_LOGIN`/`ADMIN_SENHA`.
- **Supabase (só o banco):** o projeto dela ficou em **us-east-2 (Ohio)**; o Render vai na mesma região. Endereço do **Session pooler** (`postgresql://postgres.<id>:[YOUR-PASSWORD]@aws-1-us-east-2.pooler.supabase.com:5432/postgres`). A conexão direta `db.<id>.supabase.co` só tem IPv6, e o Render não tem IPv6.
- **Render (o programa):** Web Service Free, Docker, Root Directory `vjoy-estoque`, região **Ohio** (a do banco), Health Check `/api/saude`. Variáveis: `DATABASE_URL` (o endereço do pooler como o Supabase mostra, com `[YOUR-PASSWORD]`), `DATABASE_PASSWORD` (a senha do banco), `JWT_SECRET`, `TZ_EMPRESA=America/Sao_Paulo`, `ADMIN_LOGIN`, `ADMIN_SENHA`.
- **Mudanças no código (`server/db.js`, `server/index.js`):**
  - `DATABASE_PASSWORD` entra no lugar de `[YOUR-PASSWORD]` (com @, #, /, : ou % sem precisar codificar);
  - 8 conexões no pooler do Supabase (o Session pooler grátis aceita 15 clientes); `DATABASE_POOL_MAX` muda;
  - `pool.on('error')`: conexão parada que o banco fecha não derruba o servidor;
  - **proteção da Data API do Supabase** a cada início (`protegerSupabase`): se existem os papéis `anon`/`authenticated`, liga RLS em todas as tabelas do sistema (sem políticas) e tira as permissões desses papéis, inclusive das tabelas futuras. O sistema é dono das tabelas e continua lendo tudo; a chave anon do projeto não lê nada. Fora do Supabase não faz nada;
  - erros explicados ao ligar: falta de senha, senha errada, projeto pausado ("Tenant or user not found"), conexão direta IPv6, limite do pooler;
  - `/api/saude?banco=1` também consulta o banco (monitor a cada 5 min mantém o Render e o Supabase acordados).
- **Limites do grátis:** Render dorme depois de 15 min sem acesso (~1 min para acordar; 750 h/mês dão para ficar ligado o mês todo). Supabase Free: 500 MB e pausa o projeto depois de 7 dias sem uso (os dados ficam; "Restore project" no painel).
- Testes num banco "como o Supabase" (usuário sem superusuário; `anon`, `authenticated` e `service_role` com as permissões automáticas do Supabase; senha com @ : / # ? %): as 18 migrações; proteção (anon e authenticated recebem "permission denied", 0 tabelas sem RLS, tabela nova sem permissão para anon, service_role continua lendo); fumaça 19/19 (login, usuário, cliente, entrada, carregamento com bipagem, reenvio sem duplicar, finalizar, romaneio em PDF, estoque, painel, estação, as 5 da EMMA, exportação, logs); reinício sem refazer nada; funções do endereço 8/8; erros de senha explicados.

## 29. Carregamento por pedido, com senha para o que não está no pedido (04/12/2026)

Pedido de 04/12/2026: "Vamos subir os pedidos no sistema e quando o pessoal da expedição for bipar pro carregamento, eles escolhem o pedido que vão carregar, e se ficar verde e aparecer carregado o produto que bipamos está no pedido e se não tiver, ele vai ficar vermelho e aparecer, produto não está no pedido deseja carregar mesmo assim? e solicitar a senha 9446". Respostas: um caminhão pode levar **vários pedidos** (do mesmo cliente); produto do pedido **acima da quantidade** também fica vermelho e pede a senha; **pedido opcional** (sem pedido, funciona como antes).

- Os pedidos são os de **Importar pedidos** (arquivo do sistema da fábrica). No **Novo carregamento**: digitar o número do pedido (com ou sem os zeros da frente; pedido com mais de um cliente pergunta qual) ou escolher o cliente. Aparecem os pedidos em aberto do cliente com o que falta, para marcar um ou mais. Na tela do pedido há o botão "🚛 Carregar no caminhão". No caminhão: "Trocar pedidos", ou "📋 Conferir por pedido" quando nenhum foi escolhido.
- **Bipagem com pedido:**
  - no pedido e ainda faltando → verde "CARREGADO" + "Pedido X: n de m deste produto · faltam k" (a entrada automática de estoque vira só uma linha ℹ️);
  - fora do pedido → vermelho "PRODUTO NÃO ESTÁ NO PEDIDO" + janela "Deseja carregar mesmo assim?" com a senha;
  - acima da quantidade → "o pedido … é de m e já foram carregadas m";
  - senha certa → entra em amarelo "liberado com senha" e fica registrado quem liberou (`logs`: CARREGADO_COM_SENHA); errada ou "Não carregar" → não entra.
- Cada peça conta para o pedido mais antigo que ainda precisa dela (`carregamento_pedido_itens`). Dois caminhões no mesmo pedido não contam a mesma peça (a mesma trava por produto da bipagem). Tirar do caminhão desconta primeiro o que passou do pedido; trocar os pedidos reconta o caminhão. Caminhão cancelado deixa de contar; finalizado continua contando.
- **Senha de liberação:** começa 9446; a gestão troca no fim da tela Carregamento (4 a 8 números, guardada com bcrypt em `sistema_config`). 5 senhas erradas em 5 minutos bloqueiam aquele usuário por 5 minutos. O leitor "digitando" um código no campo da senha não gasta tentativa.
- **Sem internet:** o celular confere pelo pedido que guardou (verde ou vermelho na hora). A senha digitada vai junto com a leitura e o servidor confere quando a conexão volta; senha errada volta para "Carregar com a senha".
- Romaneio: pedidos no cabeçalho e a linha "Fora do pedido ou acima dele (liberado com senha)". A lista de carregamentos mostra os pedidos de cada caminhão.
- **Técnico:**
  - migração **019** (`carregamento_pedidos`, `carregamento_pedido_itens`);
  - rotas `GET /carregamentos/pedidos-do-cliente/:cliente_id`, `GET /carregamentos/pedido-por-numero/:numero`, `POST /carregamentos/:id/pedidos`, `GET|POST /senha-liberacao` (gestão);
  - bipagem: `codigo: 'LIBERAR'` (409, `dados.tipo` FORA_DO_PEDIDO/ACIMA_DO_PEDIDO, `precisaSenha`); para carregar, mandar o tipo em `confirmar` e a senha em `senha_liberacao`. Erros: `SENHA_ERRADA` (409), `MUITAS_TENTATIVAS` (429). A resposta traz `pedido` e `liberado`.
- **Testes:**
  - API, 50 verificações: pedidos do cliente, número com e sem zeros, pedido de outro cliente ou cancelado recusado, verde, divisão entre pedidos, acima e fora com e sem senha, logs, 2º caminhão, tirar, trocar pedidos, sem pedido, reenvio do celular, limite de tentativas, troca da senha, lista, romaneio (texto do PDF), finalizar, cancelar, exportação;
  - navegador no celular, 29: número do pedido, marcar outro, verde, vermelho com senha errada/certa/"não carregar"/leitor no campo, acima, sem internet com senha certa e errada, trocar pedidos, finalizar avisando o que falta, sem pedido, botão na tela do pedido, gestão troca a senha, nenhum erro no console;
  - versão de teste (PGlite), 9;
  - fumaça geral 19/19 num banco limpo.

## 30. Robô de hospedagem: põe o sistema no ar sozinho (04/12/2026)

Pedido de 04/12/2026: "faça um robo pra fazer todos esse passos pra mim" → "faça um robozin" → "tem que ser algum robo". Ela usa outro computador como principal, então nada de Chrome conectado: um programa para Windows, igual ao robô das etiquetas. Pasta `ferramentas/robo-hospedagem/` (`INICIAR-ROBO.bat`, `robo-hospedagem.ps1`, `LEIA-ME.txt`); o zip para ela leva também `sistema/vjoy-estoque` (o código inteiro).

- **Com a pessoa (o robô abre cada página e explica):** chave do GitHub (página de token clássico já com `repo` marcado; vence em 30 dias), senha do banco do Supabase (ou N para abrir a troca de senha), o `DATABASE_PUBLIC_URL` da Railway se quiser os dados antigos, chave do Render (Account Settings → API Keys). Tudo digitado fica escondido e só na memória; nada é gravado no computador além do `RESULTADO.txt` (sem senhas).
- **Railway:** antes de seguir, o robô testa se o banco responde (pergunta de abertura do Postgres, `SSLRequest`, sem senha). Desligado: explica (plano acabou; Restart, ou Hobby, decisão dela) e oferece testar de novo, seguir assim mesmo ou começar vazio. Sem cópia, pede a senha do usuário `admin` (vira `ADMIN_SENHA`, só vale com o banco vazio).
- **GitHub (API REST, um commit só):** acha o repositório que tem `vjoy-estoque/Dockerfile` (os com "vjoy"/"estoque" no nome primeiro); se não houver, usa ou cria o privado `vjoy-estoque-sistema`. Compara o SHA-1 de cada arquivo com o que está lá e só manda o que mudou; texto UTF-8 vai direto no `git/trees` (até 700 mil caracteres por pedido), imagens e arquivos com BOM vão como blob base64; arquivos que saíram desta versão saem da pasta (`sha: null`). Fora da pasta `vjoy-estoque` nada muda.
- **Render (API v1):** procura o serviço `vjoy-estoque`. Novo: `web_service`, `runtime: docker`, `plan: free`, `region: ohio`, `rootDir: vjoy-estoque`, `healthCheckPath: /api/saude`, variáveis `DATABASE_URL` (pooler us-east-2 com `[YOUR-PASSWORD]`), `DATABASE_PASSWORD`, `JWT_SECRET` (gerado no robô), `TZ_EMPRESA`, `MIGRAR_DE` (se houver) e `ADMIN_LOGIN`/`ADMIN_SENHA` (se começar vazio). Já existe: ajusta repositório, pasta e saúde, junta as variáveis (mantém `JWT_SECRET` e as outras) e dispara uma atualização. Repositório privado sem acesso: abre `dashboard.render.com/web/new` para ela conectar o GitHub e tenta de novo.
- **Acompanha** a atualização (segue a mais nova se uma for trocada) e, se falhar, lê os logs (`/v1/logs`, só os desta atualização) e reconhece as mensagens do próprio sistema: senha errada (pede de novo), Supabase pausado (abre o Restore), cópia não feita (tentar de novo / seguir vazio / parar), banco novo com dados (apagar só digitando APAGAR → `MIGRAR_FORCAR=sim`, ou não copiar), Dockerfile não achado (passa o caminho completo uma vez), sem acesso ao repositório. O resto mostra as últimas linhas e o link do painel. No ar: confere `/api/saude?banco=1` (banco e `migracao`), tira `MIGRAR_*`/`ADMIN_*` do Render, grava o `RESULTADO.txt` e abre o endereço.
- Rodar de novo continua de onde parou: o repositório e o serviço são achados, e o GitHub só recebe o que mudou.
- **Conferido sem Windows nem as contas dela** (não há PowerShell aqui): verificador próprio (`check_ps.py`: delimitadores, strings, aspas curvas, variáveis com maiúsculas diferentes ou sem valor, `"$var:"`, variáveis automáticas, comandos inexistentes, saída solta em função, BOM/CRLF), que pegou os 6 erros plantados de propósito; a lógica de arquivos refeita em Python (JSON volta byte a byte nos 125 textos, SHA igual ao `git hash-object`, 4 pedidos de árvore); os padrões do diagnóstico contra as mensagens reais do sistema (7 casos). As APIs do GitHub e do Render não foram chamadas daqui: o primeiro uso é o teste de verdade.
