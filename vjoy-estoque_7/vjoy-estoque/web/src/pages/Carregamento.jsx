import { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate, useParams, Link, useSearchParams } from 'react-router-dom';
import Scanner from '../components/Scanner.jsx';
import { EscolherCliente } from '../components/EscolherCliente.jsx';
import { Resultado, Carregando, ErroBox, Progresso, useCarregar, useDialog, useToast, Vazio, Cabecalho, Ajuda, Cartao, Modal } from '../components/ui.jsx';
import { get, post, baixarArquivo, semConexao } from '../api.js';
import { ACEITAR_CARREGAMENTO, PRECISA_SENHA, guardarLeitura, filaDo, alterarLeitura, descartarLeitura, sincronizar, identificarLocal, guardarCarregamento, carregamentoGuardado, aoMudarFila, atualizarCatalogo, buscarLocal } from '../offline.js';
import { feedback } from '../feedback.js';
import { useAtualizacao } from '../realtime.js';
import { useAuth } from '../auth.jsx';
import { fmtDataHora, fmtDia } from '../util.js';
import { veioDeLeitor } from '../leitor.js';
import { useConfigEtiqueta, ConfigEtiquetaModal, FaixaEtiqueta, AvisoSemEtiqueta, SemEtiquetaModal, EtiquetasDoCaminhao } from '../components/EtiquetaAuto.jsx';
import { atualizarEtiquetas, estacaoAbertaAqui, etiquetasDoProduto, imprimirReservando, reimprimirUltima } from '../etiqueta.js';

const mesNome = (m) => (m ? new Date(m + 'T12:00:00Z').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
export const baixarRomaneio = (id) => baixarArquivo(`/carregamentos/${id}/pdf`, `romaneio-${String(id).padStart(5, '0')}.pdf`);

export function CarregamentoLista() {
  const nav = useNavigate();
  const toast = useToast();
  const { pode } = useAuth();
  const [novo, setNovo] = useState(null); // {cliente}
  const [placa, setPlaca] = useState(''), [motorista, setMotorista] = useState('');
  const [pedidosSel, setPedidosSel] = useState([]); // pedidos que vão neste caminhão (opcional, um ou mais)
  const [numPedido, setNumPedido] = useState('');
  const [cliDoPedido, setCliDoPedido] = useState(null); // pedido com produtos de mais de um cliente: { pedido, clientes }
  const pedidosCli = useCarregar(() => (novo?.id ? get(`/carregamentos/pedidos-do-cliente/${novo.id}`) : Promise.resolve([])), [novo?.id]);
  const clientes = useCarregar(() => get('/clientes').then((l) => l.filter((c) => c.status === 'ATIVO')), []);
  // clientes com pedido do mês em aberto aparecem primeiro na lista
  const mensais = useCarregar(() => get('/pedidos-mensais').catch(() => null), []);
  const destaques = (mensais.dados?.pedidos || []).filter((p) => p.total_falta > 0)
    .sort((a, b) => b.total_falta - a.total_falta)
    .map((p) => ({ cliente_id: p.cliente_id, texto: `faltam ${Number(p.total_falta).toLocaleString('pt-BR')} no mês`, tom: 'amarelo' }));
  const { dados, carregando, erro, recarregar } = useCarregar(async () => {
    try { const l = await get('/carregamentos'); try { localStorage.setItem('vjoy_car_lista', JSON.stringify(l.filter((x) => x.status === 'ABERTO'))); } catch {} return l; }
    catch (e) { if (!semConexao(e)) throw e; try { return JSON.parse(localStorage.getItem('vjoy_car_lista')) || []; } catch { return []; } }
  }, []);
  const [params] = useSearchParams();
  useEffect(() => { // vindo do pedido mensal: cliente já escolhido
    const id = +params.get('cliente');
    const cli = id && (clientes.dados || []).find((x) => x.id === id);
    if (cli) setNovo(cli);
  }, [params, clientes.dados]);
  // número do pedido digitado (ou vindo da tela do pedido): escolhe o cliente e já marca o pedido
  const escolherDoPedido = (pedido, cli) => {
    setNovo((clientes.dados || []).find((x) => x.id === cli.id) || { id: cli.id, nome: cli.nome, codigo: cli.codigo });
    setPedidosSel([pedido.id]); setCliDoPedido(null); setNumPedido('');
  };
  const buscarPedido = async (n) => {
    const numero = String(n ?? numPedido).trim();
    if (!numero) return;
    try {
      const r = await get(`/carregamentos/pedido-por-numero/${encodeURIComponent(numero)}`);
      if (r.clientes.length === 1) escolherDoPedido(r.pedido, r.clientes[0]); else setCliDoPedido(r);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const pedidoUrl = params.get('pedido');
  useEffect(() => { if (pedidoUrl && clientes.dados) buscarPedido(pedidoUrl); }, [pedidoUrl, clientes.dados]); // eslint-disable-line react-hooks/exhaustive-deps
  useAtualizacao(() => recarregar(true));
  const criar = async () => {
    try {
      const c = await post('/carregamentos', { ...(novo.id ? { cliente_id: novo.id } : { cliente_nome: novo.nome }), placa, motorista, pedido_ids: pedidosSel });
      nav('/carregamento/' + c.id);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const abertos = (dados || []).filter((c) => c.status === 'ABERTO');
  const finalizados = (dados || []).filter((c) => c.status === 'FINALIZADO');
  const pdf = (id) => baixarRomaneio(id).catch((e) => toast(e.message, 'ERRO'));
  const emAndamento = (
      <Cartao titulo={<>🟠 Em andamento <span className="chip">{abertos.length}</span></>} descricao="Caminhões começados e ainda não finalizados. Toque para continuar bipando.">
        {!abertos.length ? (
          <Vazio icone="🚛" titulo="Nenhum caminhão sendo carregado">Escolha o cliente em “Novo carregamento”, acima, para começar.</Vazio>
        ) : (
          <div className="andamento op-andamento">
            {abertos.map((c) => (
              <Link key={c.id} to={'/carregamento/' + c.id} className="andamento-item">
                <span className="chip azul">Nº {String(c.id).padStart(5, '0')}</span>
                <span style={{ minWidth: 0 }}>
                  <b>{c.cliente}</b>
                  <div className="muted pequeno"><b>{c.pecas}</b> peças · {c.placa ? '🚛 ' + c.placa : 'sem placa'}{c.motorista ? ' · ' + c.motorista : ''}{c.pedidos ? ' · 📋 ' + c.pedidos : ''} · desde {fmtDataHora(c.criado_em)}</div>
                </span>
                <span className="btn btn-primario btn-p">Continuar ›</span>
              </Link>
            ))}
          </div>
        )}
      </Cartao>
  );
  const novoCarregamento = (
  <section className="cartao op-novo">
    <div className="op-novo-cabeca">
      <h2 className="cartao-titulo">➕ Novo carregamento</h2>
      <ol className="op-trilha" aria-label="Passos">
        <li className={novo ? 'feito' : 'ativo'}><span>1</span>Cliente</li>
        <li className={novo ? 'ativo' : ''}><span>2</span>Pedido e placa</li>
        <li className={novo ? 'ativo' : ''}><span>3</span>Começar</li>
      </ol>
    </div>
    {!novo ? (
      <>
        <form className="op-busca-pedido" onSubmit={(e) => { e.preventDefault(); buscarPedido(); }}>
          <label htmlFor="num-pedido">Tem o número do pedido?</label>
          <div className="linha-flex">
            <input id="num-pedido" value={numPedido} onChange={(e) => setNumPedido(e.target.value)} placeholder="Ex.: 043334" autoComplete="off" />
            <button className="btn btn-leve" disabled={!numPedido.trim()}>Buscar pedido</button>
          </div>
        </form>
        <EscolherCliente clientes={clientes.dados || []} onEscolher={(cli) => { setNovo(cli); setPedidosSel([]); }} titulo="Ou escolha o cliente" dica="Toque no cliente. Se ele não aparecer, procure pelo nome." destaques={destaques} />
      </>
    ) : (
      <div className="form op-novo-form">
        <div className="cliente-card"><div><div className="muted pequeno">Cliente</div><div className="cliente-nome">{novo.nome}</div><div className="muted pequeno">{novo.novo ? 'Cliente novo — será cadastrado agora' : 'Código ' + novo.codigo}</div></div>
          <button className="btn btn-leve" onClick={() => { setNovo(null); setPedidosSel([]); }}>Trocar</button></div>
        {novo.id && (
          <div className="op-pedidos-escolha">
            <div className="op-pedidos-titulo">📋 Pedidos que vão neste caminhão <span className="muted pequeno">(opcional — um ou mais)</span></div>
            <ListaPedidos estado={pedidosCli} sel={pedidosSel} setSel={setPedidosSel} vazio="Nenhum pedido em aberto deste cliente. Sem pedido, o carregamento funciona como antes." />
            {pedidosSel.length > 0 && <div className="op-pedidos-aviso">Produto do pedido fica verde. Fora do pedido ou acima da quantidade fica vermelho e só carrega com a senha.</div>}
          </div>
        )}
        <div className="op-novo-campos">
          <label>Placa do caminhão <span className="muted pequeno">(opcional)</span><input id="placa" value={placa} onChange={(e) => setPlaca(e.target.value.toUpperCase())} placeholder="ABC1D23" autoCapitalize="characters" /></label>
          <label>Motorista <span className="muted pequeno">(opcional)</span><input id="motorista" value={motorista} onChange={(e) => setMotorista(e.target.value)} placeholder="Nome do motorista" /></label>
        </div>
        <button className="btn btn-primario btn-bloco btn-g" onClick={criar}>🚛 Começar a carregar</button>
      </div>
    )}
  </section>
  );
  return (
    <div className="pagina pagina-op op-carregamentos">
      <Cabecalho icone="🚛" titulo="Carregamento" descricao="Bipe o que sobe no caminhão. No fim, o romaneio em PDF sai pronto para o faturamento." />
      <Ajuda id="carregamento" passos={[
        'Digite o número do pedido ou toque no cliente (quem tem pedido do mês em aberto aparece primeiro). Placa e motorista são opcionais.',
        'Marque os pedidos que vão no caminhão (um ou mais, opcional). Com pedido: produto do pedido fica verde; fora dele ou acima da quantidade fica vermelho e só carrega com a senha.',
        'Sem pedido: bipou, carregou. Peça sem entrada no estoque ou acima do pedido do mês entra com aviso amarelo.',
        'Etiqueta não reconhecida? Digite o código do produto no quadro que aparece.',
        'Bipou por engano? Toque em “Desfazer” logo abaixo da leitura (ou em “−1” na tabela “No caminhão”).',
        'FINALIZAR baixa o estoque do cliente e baixa o romaneio (PDF) para o faturamento.',
      ]}>Sem internet, as leituras ficam guardadas no celular e são enviadas sozinhas quando a conexão voltar.</Ajuda>

      {abertos.length > 0 && emAndamento}
      {novoCarregamento}

      <ErroBox erro={erro} />
      {carregando && !dados ? <Carregando /> : (
        <>
          {!abertos.length && emAndamento}

          <Cartao titulo={<>✅ Finalizados <span className="chip">{finalizados.length}</span></>} descricao="Caminhões fechados. Baixe o romaneio em PDF para o faturamento.">
            {!finalizados.length ? (
              <Vazio icone="📄" titulo="Nenhum carregamento finalizado">Quando você finalizar um caminhão, ele aparece aqui com o romaneio para baixar.</Vazio>
            ) : (
              <div className="op-finalizados">
                {finalizados.slice(0, 30).map((c) => (
                  <div key={c.id} className="op-fin">
                    <div className="op-fin-texto">
                      <div><span className="op-fin-num">Nº {String(c.id).padStart(5, '0')}</span> <b>{c.cliente}</b></div>
                      <div className="muted pequeno"><b>{c.pecas}</b> peças · {c.placa ? '🚛 ' + c.placa : 'sem placa'} · {fmtDataHora(c.finalizado_em)} · {c.usuario}</div>
                    </div>
                    <div className="op-fin-acoes">
                      <Link to={'/carregamento/' + c.id} className="btn btn-leve btn-p">Ver</Link>
                      <button className="btn btn-leve btn-p" onClick={() => pdf(c.id)} title="Baixar romaneio em PDF">📄 PDF</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Cartao>
        </>
      )}
      {pode('gestao') && <SenhaLiberacaoCartao />}
      {cliDoPedido && (
        <Modal titulo={`Pedido ${cliDoPedido.pedido.numero}: de qual cliente?`} onFechar={() => setCliDoPedido(null)}>
          <p className="muted pequeno">Este pedido tem produtos de mais de um cliente. O caminhão é de um cliente só.</p>
          <div className="lista-botoes">
            {cliDoPedido.clientes.map((cl) => (
              <button key={cl.id} className="btn btn-leve btn-bloco" onClick={() => escolherDoPedido(cliDoPedido.pedido, cl)}><b>{cl.nome}</b> <span className="muted pequeno">· {cl.pedida} peças</span></button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Lista de pedidos do cliente com caixinhas (escolher os pedidos do caminhão) */
function ListaPedidos({ estado, sel, setSel, vazio }) {
  if (estado.carregando && !estado.dados) return <div className="muted pequeno">Carregando pedidos…</div>;
  if (estado.erro) return <div className="muted pequeno">{semConexao(estado.erro) ? 'Sem internet: não dá para escolher pedidos agora.' : estado.erro.message}</div>;
  if (!(estado.dados || []).length) return <div className="muted pequeno">{vazio}</div>;
  return (
    <div className="op-pedidos-lista">
      {estado.dados.map((p) => (
        <label key={p.id} className={'op-pedido-item' + (sel.includes(p.id) ? ' marcado' : '')}>
          <input type="checkbox" checked={sel.includes(p.id)} onChange={(e) => setSel((l) => (e.target.checked ? [...l, p.id] : l.filter((x) => x !== p.id)))} />
          <span><b>Pedido {p.numero}</b>
            <span className="muted pequeno"> · {fmtDia(p.emissao)} · {p.falta ? `faltam ${p.falta} de ${p.pedida} peças` : `completo (${p.pedida} peças)`} · {p.produtos} produto{p.produtos === 1 ? '' : 's'}</span></span>
        </label>
      ))}
    </div>
  );
}

/** Gestão: a senha pedida para carregar produto fora do pedido (começa com 9446) */
function SenhaLiberacaoCartao() {
  const toast = useToast();
  const info = useCarregar(() => get('/senha-liberacao'), []);
  const [nova, setNova] = useState('');
  const salvar = async (e) => {
    e.preventDefault();
    try { await post('/senha-liberacao', { senha: nova }); setNova(''); toast('Senha de liberação trocada'); info.recarregar(); } catch (er) { toast(er.message, 'ERRO'); }
  };
  return (
    <Cartao className="op-senha" titulo="🔑 Senha de liberação" descricao="Pedida quando bipam um produto fora do pedido ou acima da quantidade do pedido.">
      {info.dados && <div className="muted pequeno">{info.dados.padrao ? 'Senha atual: a padrão, 9446.' : `Trocada em ${fmtDataHora(info.dados.atualizado_em)}.`}</div>}
      <form className="linha-flex" onSubmit={salvar}>
        <input type="password" inputMode="numeric" autoComplete="new-password" value={nova} onChange={(e) => setNova(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="Nova senha (4 a 8 números)" aria-label="Nova senha de liberação" />
        <button className="btn btn-leve" disabled={nova.length < 4}>Trocar senha</button>
      </form>
    </Cartao>
  );
}

/** Produto fora do pedido (ou acima dele): pergunta e pede a senha de liberação */
function SenhaLiberacao({ dados, onConfirmar, onCancelar }) {
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState(null);
  const [env, setEnv] = useState(false);
  const [bloqueado, setBloqueado] = useState(false);
  const ref = useRef(null);
  const tempos = useRef([]);
  useEffect(() => { ref.current?.focus(); }, []);
  const enviar = async (e) => {
    e.preventDefault();
    if (!senha || env || bloqueado) return;
    // o leitor (que funciona como teclado) "digitou" um código aqui: não gasta tentativa de senha
    if (veioDeLeitor(tempos.current)) { tempos.current = []; setSenha(''); setErro('Isso foi o leitor lendo um código. Digite a senha no teclado.'); return; }
    setEnv(true);
    const r = await onConfirmar(senha);
    setEnv(false);
    if (r?.erro) { setErro(r.erro); setSenha(''); tempos.current = []; setBloqueado(!!r.bloqueado); ref.current?.focus(); }
  };
  const fora = dados.tipo === 'FORA_DO_PEDIDO';
  const cod = dados.produto?.codigo || dados.produto_codigo || dados.codigo;
  return (
    <Modal tom="erro" titulo={fora ? '⛔ Produto não está no pedido' : '⛔ Acima do pedido'} onFechar={onCancelar}
      rodape={<>
        <button type="button" className="btn btn-leve" onClick={onCancelar}>Não carregar</button>
        <button type="submit" form="form-liberar" className="btn btn-perigo" disabled={!senha || env || bloqueado}>{env ? '…' : 'Carregar com a senha'}</button>
      </>}>
      <div className="lib-produto"><b>{String(cod).toUpperCase()}</b>{dados.quantidade > 1 ? ` × ${dados.quantidade}` : ''}{dados.produto?.descricao && <div className="muted pequeno">{dados.produto.descricao}</div>}</div>
      <p className="lib-pergunta">{dados.mensagem}</p>
      {dados.offline && <p className="muted pequeno">Sem internet: a peça fica guardada no celular e a senha é conferida quando a conexão voltar.</p>}
      <form id="form-liberar" onSubmit={enviar}>
        <label>Senha de liberação
          <input ref={ref} className="lib-senha" type="password" inputMode="numeric" autoComplete="off" value={senha} aria-label="Senha de liberação"
            onKeyDown={(e) => { if (e.key.length === 1) tempos.current.push(performance.now()); }}
            onChange={(e) => { setSenha(e.target.value.replace(/\D/g, '').slice(0, 8)); setErro(null); }} />
        </label>
      </form>
      {erro && <div className="lib-erro" role="alert">❌ {erro}</div>}
    </Modal>
  );
}

/** Trocar os pedidos de um caminhão aberto (o que já subiu é recontado nos pedidos novos) */
function TrocarPedidos({ c, onFechar, onSalvo }) {
  const toast = useToast();
  const atuais = (c.pedidos || []).map((p) => p.id);
  const [sel, setSel] = useState(atuais);
  const lista = useCarregar(() => get(`/carregamentos/pedidos-do-cliente/${c.cliente_id}?incluir=${atuais.join(',')}`), []);
  const [salvando, setSalvando] = useState(false);
  const salvar = async () => {
    setSalvando(true);
    try { await post(`/carregamentos/${c.id}/pedidos`, { pedido_ids: sel }); toast(sel.length ? 'Pedidos do caminhão atualizados' : 'Caminhão sem pedido: confere como antes'); onSalvo(); }
    catch (e) { toast(e.message, 'ERRO'); } finally { setSalvando(false); }
  };
  return (
    <Modal titulo="📋 Pedidos deste caminhão" onFechar={onFechar}
      rodape={<><button className="btn btn-leve" onClick={onFechar}>Voltar</button><button className="btn btn-primario" onClick={salvar} disabled={salvando}>Salvar</button></>}>
      <p className="muted pequeno">Marque os pedidos que vão neste caminhão. O que já foi bipado é conferido de novo com os pedidos marcados.</p>
      <ListaPedidos estado={lista} sel={sel} setSel={setSel} vazio="Nenhum pedido em aberto deste cliente." />
    </Modal>
  );
}

export function CarregamentoTela() {
  const { id } = useParams();
  const nav = useNavigate();
  const dialog = useDialog();
  const toast = useToast();
  const { pode } = useAuth();
  const [res, setRes] = useState(null);
  const [desconhecidos, setDesconhecidos] = useState([]); // códigos de barras que não estão na base
  const [ultima, setUltima] = useState(null); // última peça carregada — para o botão "Desfazer"
  const [desfazendo, setDesfazendo] = useState(false);
  const [liberar, setLiberar] = useState(null); // produto fora do pedido esperando a senha: { codigo, quantidade, produto_codigo, produto, tipo, mensagem, offline, filaChave }
  const [trocarPedidos, setTrocarPedidos] = useState(false);
  // etiqueta automática (ligada só no computador da impressora térmica; nos celulares as etiquetas saem na Estação de etiquetas)
  const cfgEtq = useConfigEtiqueta();
  // produtos bipados que ficaram sem etiqueta: [{ produto_id, codigo, descricao, cliente_id, quantidade }] (a quantidade soma as leituras)
  const [semEtq, setSemEtqLista] = useState([]);
  const falhouRef = useRef(null); // última impressão que não saiu (voltou para a lista): o "Reimprimir" tenta de novo essa
  const aguardando = useRef([]); // leituras guardadas sem internet neste computador: a etiqueta sai quando forem enviadas
  const imprimirLocalRef = useRef(null);
  const semEtqRef = useRef([]);
  const mudarSemEtq = useCallback((f) => { semEtqRef.current = f(semEtqRef.current); setSemEtqLista(semEtqRef.current); }, []);
  const [resolvendo, setResolvendo] = useState(null); // produto na janela "Etiqueta de …"
  const [configEtq, setConfigEtq] = useState(false);
  useEffect(() => { if (cfgEtq.ativo) atualizarEtiquetas(true); }, [cfgEtq.ativo]);
  const { dados: c, carregando, erro, recarregar } = useCarregar(async () => {
    try { const d = await get('/carregamentos/' + id); guardarCarregamento(d); return d; }
    catch (e) { const salvo = semConexao(e) && carregamentoGuardado(id); if (salvo) return { ...salvo, semInternet: true }; throw e; }
  }, [id]);
  useAtualizacao(() => recarregar(true));
  // leituras guardadas no aparelho (sem internet) para este caminhão
  const [fila, setFila] = useState(() => filaDo(id));
  useEffect(() => {
    let antes = filaDo(id).length;
    const desliga = aoMudarFila(() => {
      const f = filaDo(id); setFila(f);
      if (f.length < antes) {
        recarregar(true);
        // leituras guardadas sem internet que acabaram de ser enviadas: agora dá para reservar e imprimir a etiqueta delas
        const ficaram = new Set(f.map((x) => x.chave));
        const enviadas = aguardando.current.filter((a) => !ficaram.has(a.chave));
        aguardando.current = aguardando.current.filter((a) => ficaram.has(a.chave));
        for (const a of enviadas) imprimirLocalRef.current?.(a);
      }
      antes = f.length;
    });
    setFila(filaDo(id)); atualizarCatalogo(); sincronizar();
    return desliga;
  }, [id, recarregar]);
  const mostrar = useCallback((nivel, titulo, linhas, sub) => { feedback(nivel); setRes({ nivel, titulo, linhas, chave: Date.now() }); return { nivel, titulo, sub }; }, []);
  if (carregando && !c) return <Carregando />;
  if (erro && !c) return <div className="pagina"><ErroBox erro={erro} /></div>;

  // Computador da impressora com "Imprimir etiqueta ao bipar": a etiqueta da peça bipada sai aqui. Reserva antes no servidor —
  // a peça que já saiu na Estação de etiquetas não sai de novo — e devolve para a lista o que não saiu. Sem etiqueta cadastrada,
  // entra na faixa de aviso (a peça entra no caminhão do mesmo jeito).
  const somarSemEtq = (item) => mudarSemEtq((l) => {
    const k = l.findIndex((x) => x.codigo === item.codigo);
    if (k < 0) return [item, ...l];
    const n = [...l]; n[k] = { ...n[k], quantidade: n[k].quantidade + item.quantidade, produto_id: n[k].produto_id ?? item.produto_id }; return n;
  });
  const imprimirLocal = async (item) => {
    const dados = { produto_id: item.produto_id ?? null, codigo: item.codigo, descricao: item.descricao, cliente_id: c.cliente_id, quantidade: item.quantidade };
    if (!etiquetasDoProduto(dados.codigo, dados.cliente_id)?.length) await atualizarEtiquetas(true).catch(() => {}); // pode ter sido enviada agora no escritório
    if (!etiquetasDoProduto(dados.codigo, dados.cliente_id)?.length) return somarSemEtq(dados);
    try {
      const r = await imprimirReservando(id, { itens: [dados.produto_id ? { produto_id: dados.produto_id, quantidade: dados.quantidade } : { codigo: dados.codigo, quantidade: dados.quantidade }] });
      const ruim = r.itens.find((x) => x.estado === 'erro');
      falhouRef.current = ruim ? { ...dados, produto_id: ruim.produto_id, quantidade: ruim.quantidade - (ruim.impressas || 0) } : null;
    } catch (e) {
      falhouRef.current = dados;
      toast(semConexao(e) ? 'Sem internet: a etiqueta sai quando a conexão voltar (toque em Reimprimir).' : e.message, 'ALERTA');
    }
  };
  imprimirLocalRef.current = (a) => (cfgEtq.ativo && !estacaoAbertaAqui() ? imprimirLocal(a) : null);
  const etiquetaAoBipar = (produto, quantidade) => {
    // a Estação de etiquetas aberta neste computador é quem imprime (do jeito escolhido nela): aqui não imprime em dobro
    if (!cfgEtq.ativo || !produto?.codigo || estacaoAbertaAqui()) return;
    imprimirLocal({ produto_id: produto.id, codigo: produto.codigo, descricao: produto.descricao, quantidade });
  };
  // Reimprimir: depois de uma falha, tenta de novo a que não saiu (sem duplicar); senão, imprime de novo a última que saiu
  const reimprimir = () => { const f = falhouRef.current; if (f) imprimirLocal(f); else reimprimirUltima(); };
  const dispensarSemEtq = async (cod) => {
    const it = semEtqRef.current.find((x) => x.codigo === cod);
    mudarSemEtq((l) => l.filter((x) => x.codigo !== cod));
    if (!it) return;
    // não vai imprimir: sai também da lista da Estação de etiquetas
    await post('/estacao-etiquetas/reservar', { carregamento_id: id, dispensar: true,
      itens: [it.produto_id ? { produto_id: it.produto_id, quantidade: it.quantidade } : { codigo: it.codigo, quantidade: it.quantidade }] }).catch(() => {});
  };
  const metaDe = (codigo) => c.pedido_mensal?.itens.find((i) => i.codigo === codigo);
  const temPedidos = (c.pedidos || []).length > 0;
  // sem internet, com pedidos: confere pelo que o celular guardou do pedido (o que falta menos o que já está guardado aqui)
  const conferirLocal = (cod, qtd) => {
    const it = (c.pedido_itens || []).find((x) => x.codigo === cod);
    const guardadas = filaDo(id).filter((x) => !x.senha_liberacao && (x.produto?.codigo || x.produto_codigo || String(x.codigo).toUpperCase()) === cod).reduce((n, x) => n + x.quantidade, 0);
    const resta = (it?.falta || 0) - guardadas;
    if (resta >= qtd) return null;
    if (!it) return { tipo: 'FORA_DO_PEDIDO', mensagem: `${cod}: produto não está no pedido. Deseja carregar mesmo assim?` };
    const ja = it.pedida - resta;
    return { tipo: 'ACIMA_DO_PEDIDO', mensagem: `${cod}: o pedido é de ${it.pedida} e ${ja === 1 ? 'já foi carregada 1' : `já foram carregadas ${ja}`}. Deseja carregar mesmo assim?` };
  };
  const linhaPedido = (pd) => pd && `📋 Pedido ${pd.pedidos.join(', ')}: ${pd.carregado} de ${pd.pedida} deste produto${pd.resta > 0 ? ` · faltam ${pd.resta}` : ' · completo ✓'}`;
  const mostrarCarregado = (r, extra) => mostrar(r.nivel, `${r.liberado ? 'CARREGADO COM SENHA' : 'CARREGADO'} +${r.quantidade}`, [
    { texto: r.produto.codigo, destaque: true }, r.produto.descricao,
    r.liberado ? '⚠️ ' + r.mensagem : linhaPedido(r.pedido),
    extra,
    `Neste caminhão: ${r.no_caminhao} · Total do caminhão: ${r.total} peças`,
    r.aviso ? 'ℹ️ ' + r.aviso : (!r.pedido && r.nivel === 'ALERTA' ? '⚠️ ' + r.mensagem : null),
  ], `${r.produto.codigo} · ${r.no_caminhao} no caminhão`);
  const pedirSenha = (dados) => {
    setLiberar(dados);
    return mostrar('ERRO', dados.tipo === 'FORA_DO_PEDIDO' ? 'PRODUTO NÃO ESTÁ NO PEDIDO' : 'ACIMA DO PEDIDO',
      [{ texto: String(dados.produto?.codigo || dados.produto_codigo || dados.codigo).toUpperCase(), destaque: true }, dados.produto?.descricao, dados.mensagem], 'fora do pedido');
  };
  const pendentes = fila.reduce((n, x) => n + x.quantidade, 0);
  const naFila = (codigo) => fila.filter((x) => (x.produto?.codigo || x.codigo) === codigo).reduce((n, x) => n + x.quantidade, 0);
  const guardar = (codigo, quantidade, produto, produto_codigo, { confirmar, senha_liberacao, conferirPedido = true } = {}) => {
    const cod = produto?.codigo || (produto_codigo ? String(produto_codigo).toUpperCase() : null);
    if (conferirPedido && temPedidos && cod) {
      const fora = conferirLocal(cod, quantidade);
      if (fora) return pedirSenha({ codigo, quantidade, produto, produto_codigo, ...fora, offline: true });
    }
    let item;
    try { item = guardarLeitura({ carregamento_id: id, codigo, quantidade, produto, produto_codigo, confirmar, senha_liberacao }); }
    catch (e) { return mostrar('ERRO', 'NÃO FOI POSSÍVEL GUARDAR', [e.message]); }
    setUltima({ tipo: 'fila', chave: item.chave, codigo: produto?.codigo || String(codigo).toUpperCase(), quantidade });
    if (cfgEtq.ativo && (produto?.codigo || produto_codigo)) aguardando.current.push({ chave: item.chave, codigo: produto?.codigo || String(produto_codigo).toUpperCase(), descricao: produto?.descricao || '', quantidade });
    sincronizar();
    if (temPedidos && cod && !senha_liberacao) {
      return mostrar('SUCESSO', `CARREGADO +${quantidade}`, [{ texto: cod, destaque: true }, produto?.descricao, '📋 Está no pedido.', '📴 Sem internet: guardado neste celular, vai sozinho quando a conexão voltar.'], `${cod} guardado`);
    }
    return mostrar('ALERTA', `📴 GUARDADO NO APARELHO +${quantidade}`, [{ texto: produto?.codigo || codigo.toUpperCase(), destaque: true }, produto?.descricao || 'Descrição aparece quando a internet voltar',
      senha_liberacao ? '⚠️ Fora do pedido: a senha é conferida quando a conexão voltar.' : null, 'Sem internet: a leitura está salva neste celular e será enviada sozinha quando a conexão voltar.'], `${produto?.codigo || codigo} guardado`);
  };
  // atualização da tabela sem travar a próxima bipagem
  const recarregarDepois = () => { clearTimeout(window.__vjoyRecarga); window.__vjoyRecarga = setTimeout(() => recarregar(true), 250); };
  // SEM CONFIRMAÇÃO: bipou, carregou. Alertas (sem entrada no estoque, acima do pedido) ficam registrados e aparecem na tela.
  const enviar = async (codigo, quantidade = 1, extra = {}) => {
    const produto = extra.produto || identificarLocal(extra.produto_codigo || codigo);
    if (filaDo(id).some((x) => x.estado === 'PENDENTE')) return guardar(codigo, quantidade, produto, extra.produto_codigo);
    try {
      const r = await post(`/carregamentos/${id}/bipar`, { codigo, quantidade, confirmar: ACEITAR_CARREGAMENTO, produto_codigo: extra.produto_codigo });
      recarregarDepois();
      setUltima({ tipo: 'servidor', produto_id: r.produto.id, codigo: r.produto.codigo, quantidade: r.quantidade });
      etiquetaAoBipar(r.produto, r.quantidade);
      return mostrarCarregado(r);
    } catch (e) {
      if (e.codigo === 'LIBERAR') return pedirSenha({ codigo, quantidade, produto_codigo: extra.produto_codigo, produto: e.dados?.produto, tipo: e.dados?.tipo, mensagem: e.message });
      if (e.codigo === 'CODIGO_INEXISTENTE') {
        const lido = String(codigo).trim().toUpperCase();
        setDesconhecidos((l) => [{ chave: Date.now() + Math.random(), codigo: lido, quantidade }, ...l.filter((x) => x.codigo !== lido)].slice(0, 10));
        return mostrar('ERRO', 'CÓDIGO NÃO ENCONTRADO', [{ texto: lido, destaque: true }, 'Este é o código que o código de barras retornou. Digite o código do produto no quadro abaixo para carregar.'], `Lido: ${lido}`);
      }
      if (semConexao(e)) return guardar(codigo, quantidade, produto, extra.produto_codigo);
      return mostrar('ERRO', 'NÃO CARREGADO', [e.message]);
    }
  };
  const lerProduto = (codigo) => enviar(codigo, 1);
  // código de barras desconhecido: o operador digita o código do produto (e o sistema passa a reconhecer essa etiqueta)
  const resolverDesconhecido = async (d, produtoCodigo) => {
    const pc = String(produtoCodigo || '').trim().toUpperCase();
    if (!pc) return;
    try {
      const r = await post(`/carregamentos/${id}/bipar`, { codigo: d.codigo, quantidade: d.quantidade, confirmar: ACEITAR_CARREGAMENTO, produto_codigo: pc });
      setDesconhecidos((l) => l.filter((x) => x.chave !== d.chave));
      atualizarCatalogo(true); recarregarDepois();
      setUltima({ tipo: 'servidor', produto_id: r.produto.id, codigo: r.produto.codigo, quantidade: r.quantidade });
      etiquetaAoBipar(r.produto, r.quantidade);
      mostrarCarregado(r, `Etiqueta ${d.codigo} agora é reconhecida como ${r.produto.codigo}.`);
      return true;
    } catch (e) {
      if (e.codigo === 'LIBERAR') {
        setDesconhecidos((l) => l.filter((x) => x.chave !== d.chave));
        pedirSenha({ codigo: d.codigo, quantidade: d.quantidade, produto_codigo: pc, produto: e.dados?.produto, tipo: e.dados?.tipo, mensagem: e.message });
        return true;
      }
      if (semConexao(e)) { setDesconhecidos((l) => l.filter((x) => x.chave !== d.chave)); guardar(d.codigo, d.quantidade, identificarLocal(pc), pc); return true; }
      mostrar('ERRO', 'NÃO CARREGADO', [e.message]);
      return false;
    }
  };
  const decidir = async (x, aceitar, produtoCodigo) => {
    if (!aceitar) {
      if (await dialog({ titulo: 'Descartar leitura?', tom: 'erro', mensagem: `${x.produto?.codigo || x.codigo} ×${x.quantidade} não será carregado.`, confirmar: 'Descartar' })) {
        aguardando.current = aguardando.current.filter((a) => a.chave !== x.chave);
        descartarLeitura(x.chave);
      }
      return;
    }
    if (produtoCodigo) alterarLeitura(x.chave, { estado: 'PENDENTE', produto_codigo: produtoCodigo.trim().toUpperCase(), mensagem: null });
    else alterarLeitura(x.chave, { estado: 'PENDENTE', confirmar: [...new Set([...(x.confirmar || []), ...ACEITAR_CARREGAMENTO, x.tipo].filter(Boolean))], mensagem: null });
    sincronizar();
  };
  // senha digitada na janela vermelha: carrega a peça (ou guarda no celular, se a internet caiu)
  const confirmarLiberacao = async (senha) => {
    const L = liberar;
    const confirmar = [...ACEITAR_CARREGAMENTO, L.tipo];
    if (L.filaChave) {
      alterarLeitura(L.filaChave, { estado: 'PENDENTE', confirmar, senha_liberacao: senha, precisaSenha: false, mensagem: null });
      setLiberar(null); sincronizar();
      return { ok: true };
    }
    const guardarComSenha = () => { setLiberar(null); guardar(L.codigo, L.quantidade, L.produto, L.produto_codigo, { confirmar, senha_liberacao: senha, conferirPedido: false }); return { ok: true }; };
    if (L.offline) return guardarComSenha();
    try {
      const r = await post(`/carregamentos/${id}/bipar`, { codigo: L.codigo, quantidade: L.quantidade, confirmar, produto_codigo: L.produto_codigo, senha_liberacao: senha });
      setLiberar(null);
      if (L.produto_codigo) atualizarCatalogo(true);
      recarregarDepois();
      setUltima({ tipo: 'servidor', produto_id: r.produto.id, codigo: r.produto.codigo, quantidade: r.quantidade });
      etiquetaAoBipar(r.produto, r.quantidade);
      mostrarCarregado(r);
      return { ok: true };
    } catch (e) {
      if (semConexao(e)) return guardarComSenha();
      feedback('ERRO');
      return { erro: e.message, bloqueado: e.codigo === 'MUITAS_TENTATIVAS' };
    }
  };
  const recusarLiberacao = () => {
    const L = liberar;
    setLiberar(null);
    if (!L.filaChave) mostrar('ERRO', 'NÃO CARREGADO', [{ texto: String(L.produto?.codigo || L.produto_codigo || L.codigo).toUpperCase(), destaque: true }, 'A peça não entrou no caminhão.']);
  };
  // um toque desfaz a última peça carregada (sem pergunta: é a correção de um engano)
  const desfazer = async () => {
    const u = ultima;
    if (!u || desfazendo) return;
    setDesfazendo(true);
    try {
      if (u.tipo === 'fila') descartarLeitura(u.chave);
      else {
        const produto_id = u.produto_id || c.itens.find((i) => i.codigo === u.codigo)?.produto_id;
        await post(`/carregamentos/${id}/retirar`, { produto_id, quantidade: u.quantidade });
        recarregar(true);
      }
      setUltima(null);
      mostrar('ALERTA', `↩ DESFEITO −${u.quantidade}`, [{ texto: u.codigo, destaque: true }, 'Tirado do caminhão. Pode bipar a peça certa.']);
    } catch (e) {
      mostrar('ERRO', 'NÃO FOI POSSÍVEL DESFAZER', [semConexao(e) ? 'Sem internet agora. Use o “−1” na tabela quando a conexão voltar.' : e.message]);
    } finally { setDesfazendo(false); }
  };
  const retirar = async (it) => {
    const ok = await dialog({ titulo: 'Tirar do caminhão?', mensagem: `Retirar 1 unidade de ${it.codigo} deste carregamento.`, confirmar: 'Retirar 1' });
    if (!ok) return;
    try { await post(`/carregamentos/${id}/retirar`, { produto_id: it.produto_id, quantidade: 1 }); recarregar(true); } catch (e) { toast(e.message, 'ERRO'); }
  };
  const finalizar = async () => {
    if (filaDo(id).length) { feedback('ERRO'); toast('Ainda há leituras guardadas no celular. Espere a internet voltar para enviar antes de finalizar.', 'ERRO'); return; }
    const faltam = temPedidos ? (c.pedido_itens || []).reduce((n, i) => n + i.falta, 0) : 0;
    const ok = await dialog({ titulo: 'Finalizar carregamento', tom: faltam ? 'alerta' : 'ok', mensagem: `Fechar o caminhão com ${c.total} peças (${c.itens.length} produtos)? O estoque do cliente será baixado e o romaneio em PDF será gerado.` +
      (faltam ? ` Atenção: ainda faltam ${faltam} peça(s) dos pedidos ${c.pedidos.map((x) => x.numero).join(', ')}.` : ''), confirmar: '✓ Finalizar e gerar PDF' });
    if (!ok) return;
    try {
      await post(`/carregamentos/${id}/finalizar`, {});
      feedback('SUCESSO'); toast('Carregamento finalizado');
      await baixarRomaneio(id).catch(() => {});
      recarregar(true);
    } catch (e) { feedback('ERRO'); toast(e.message, 'ERRO'); }
  };
  const cancelar = async () => {
    if (!(await dialog({ titulo: 'Cancelar carregamento?', tom: 'erro', mensagem: 'Os produtos bipados neste caminhão serão descartados (o estoque não muda).', confirmar: 'Cancelar carregamento', cancelar: 'Voltar' }))) return;
    try { await post(`/carregamentos/${id}/cancelar`); nav('/carregamento'); } catch (e) { toast(e.message, 'ERRO'); }
  };

  const aberto = c.status === 'ABERTO';
  const pm = c.pedido_mensal;
  const num = String(c.id).padStart(5, '0');
  const noPedido = pm ? pm.total_carregado + (aberto ? c.total : 0) : 0; // finalizado: já está somado no pedido do mês
  const pdf = () => baixarRomaneio(c.id).catch((e) => toast(e.message, 'ERRO'));
  const faltaPedido = pm ? pm.itens.filter((i) => !i.fora_do_pedido && i.pedido - i.carregado - (c.itens.find((x) => x.produto_id === i.produto_id)?.quantidade || 0) > 0) : [];
  const pedidoDe = (produto_id) => (c.pedido_itens || []).find((x) => x.produto_id === produto_id);
  const totPedidos = (c.pedido_itens || []).reduce((n, i) => n + i.pedida, 0);
  const feitoPedidos = (c.pedido_itens || []).reduce((n, i) => n + i.pedida - i.falta, 0);
  const faltaDosPedidos = (c.pedido_itens || []).filter((i) => i.falta > 0);
  const painelFila = (c.semInternet || fila.length > 0) && (
    <div className={'painel-fila' + (fila.some((x) => x.estado !== 'PENDENTE') ? ' atencao' : '')}>
      <div className="pf-titulo">{fila.some((x) => x.estado !== 'PENDENTE') ? '⚠️ Leituras guardadas precisam da sua decisão' : c.semInternet ? '📴 Sem internet' : '📤 Enviando leituras guardadas'}{fila.length ? ` — ${pendentes} peça(s) guardada(s) neste celular` : ''}</div>
      <div className="muted pequeno">Pode continuar bipando: tudo fica salvo no aparelho, mesmo se o app fechar, e é enviado sozinho quando a conexão voltar.</div>
      {fila.map((x) => (
        <div key={x.chave} className={'pf-item ' + x.estado.toLowerCase()}>
          <div><b>{x.produto?.codigo || x.codigo}</b> ×{x.quantidade} <span className="muted pequeno">{x.produto?.descricao || ''} · {fmtDataHora(x.lido_em)}</span></div>
          {x.estado === 'PENDENTE' ? <span className="muted pequeno">⏳ aguardando envio</span> : (
            <div className="pf-decisao">
              <div className="pequeno">⚠️ {x.mensagem}</div>
              <div className="linha-botoes">
                {x.estado === 'CONFIRMAR' && (x.precisaSenha
                  ? <button className="btn btn-perigo btn-p" onClick={() => setLiberar({ codigo: x.codigo, quantidade: x.quantidade, produto: x.produto, produto_codigo: x.produto_codigo, tipo: PRECISA_SENHA.includes(x.tipo) ? x.tipo : 'FORA_DO_PEDIDO', mensagem: x.mensagem, filaChave: x.chave })}>Carregar com a senha</button>
                  : <button className="btn btn-alerta btn-p" onClick={() => decidir(x, true)}>Carregar mesmo assim</button>)}
                {!['CODIGO_INEXISTENTE', 'PRODUTO_DIGITADO_INEXISTENTE'].includes(x.tipo) && <button className="btn btn-leve btn-p" onClick={() => decidir(x, false)}>Descartar</button>}
              </div>
              {['CODIGO_INEXISTENTE', 'PRODUTO_DIGITADO_INEXISTENTE'].includes(x.tipo) && (
                <DigitarProduto lido={x.codigo} quantidade={x.quantidade} compacto onCarregar={(pc) => { decidir(x, true, pc); return true; }} onDescartar={() => decidir(x, false)} />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
  return (
    <div className={'pagina pagina-op op-caminhao' + (aberto ? '' : ' op-caminhao-fim')}>
      <div className="op-topo">
        <Link to="/carregamento" className="cab-voltar op-voltar">← Carregamentos</Link>
        <div className="op-cab-chips">
          <span className="chip azul">🚛 Nº {num}</span>
          {c.placa && <span className="chip" title="Placa">{c.placa}</span>}
          {c.motorista && <span className="chip" title="Motorista">👤 {c.motorista}</span>}
          {!aberto && <span className="chip verde">✓ Finalizado</span>}
        </div>
      </div>
      <div className="op-cabeca op-cab-caminhao">
        <h1 className="op-titulo">{c.cliente}</h1>
        <div className="contador op-contador"><b>{c.total + pendentes}</b><small>peças</small></div>
      </div>
      {temPedidos ? (
        <div className="op-pedido-mes op-pedidos-caminhao">
          <div className="op-pedido-mes-txt"><span>📋 {c.pedidos.length === 1 ? 'Pedido' : 'Pedidos'} {c.pedidos.map((x) => x.numero).join(', ')}</span><span><b>{feitoPedidos}</b> de {totPedidos} carregadas</span></div>
          <Progresso feito={feitoPedidos} total={totPedidos} />
          {aberto && !c.semInternet && <button type="button" className="btn btn-leve btn-p op-trocar-pedidos" onClick={() => setTrocarPedidos(true)}>Trocar pedidos</button>}
        </div>
      ) : pm ? (
        <div className="op-pedido-mes">
          <div className="op-pedido-mes-txt"><span>🗓️ Pedido de {mesNome(c.mes)}</span><span><b>{noPedido}</b> de {pm.total_pedido} carregadas</span></div>
          <Progresso feito={noPedido} total={pm.total_pedido} />
        </div>
      ) : <div className="muted pequeno op-sem-pedido">Sem pedido do mês para este cliente — as peças entram normalmente.</div>}
      {!temPedidos && aberto && !c.semInternet && <button type="button" className="btn btn-leve btn-p op-escolher-pedido" onClick={() => setTrocarPedidos(true)}>📋 Conferir por pedido</button>}

      {aberto && <Ajuda id="caminhao" titulo="Como bipar" passos={temPedidos ? [
        'Bipe cada peça que sobe. Verde e CARREGADO = o produto está no pedido.',
        'Vermelho = produto fora do pedido, ou o pedido já foi todo carregado. Só carrega com a senha de liberação; sem a senha, a peça não entra.',
        'Etiqueta não reconhecida: digite o código do produto no quadro vermelho.',
        'Bipou errado? Toque em “Desfazer última leitura”, logo abaixo do resultado.',
        'Terminou? FINALIZAR baixa o estoque e baixa o romaneio (PDF) com os pedidos.',
      ] : [
        'Bipe cada peça que sobe. Não há confirmação: bipou, carregou.',
        'Aviso amarelo = peça sem entrada no estoque ou acima do pedido. Ela entra no caminhão mesmo assim.',
        'Etiqueta não reconhecida: digite o código do produto no quadro vermelho.',
        'Bipou errado? Toque em “Desfazer última leitura”, logo abaixo do resultado.',
        'Terminou? FINALIZAR baixa o estoque e baixa o romaneio (PDF).',
      ]} />}

      <div className="op-caminhao-grade">
        <div className="op-col-bipar">
          {aberto && cfgEtq.ativo && <FaixaEtiqueta cfg={cfgEtq} onConfigurar={() => setConfigEtq(true)} onReimprimir={reimprimir} />}
          {aberto && cfgEtq.ativo && semEtq.length > 0 && (
            <AvisoSemEtiqueta pendentes={semEtq} onResolver={setResolvendo} onDescartar={dispensarSemEtq} />
          )}
          {!c.semInternet && c.status !== 'CANCELADO' && <EtiquetasDoCaminhao c={c} local={cfgEtq.ativo} />}
          {aberto ? <Scanner titulo="BIPAR PEÇA QUE SOBE" onLeitura={lerProduto} /> : (
            <div className="resultado ok op-fim">
              <div className="resultado-titulo">✓ Carregamento finalizado</div>
              <div className="resultado-linha">Fechado em {fmtDataHora(c.finalizado_em)}. O estoque do cliente já foi baixado.</div>
              <div className="op-fim-numeros">
                <div><b>{c.total}</b><span>peças</span></div>
                <div><b>{c.itens.length}</b><span>produtos</span></div>
              </div>
              <button className="btn btn-primario btn-bloco btn-g" onClick={pdf}>📄 Baixar romaneio (PDF)</button>
              <div className="muted pequeno">Envie o romaneio para o faturamento.</div>
              <Link to="/carregamento" className="btn btn-leve btn-bloco op-proximo">🚛 Começar outro carregamento</Link>
            </div>
          )}
          <Resultado r={res} />
          {aberto && ultima && (
            <button type="button" className="btn btn-leve btn-bloco op-desfazer" onClick={desfazer} disabled={desfazendo}>
              ↩ Desfazer última leitura <span className="op-desfazer-info">{ultima.codigo} ×{ultima.quantidade}</span>
            </button>
          )}
          {aberto && desconhecidos.map((d) => (
            <DigitarProduto key={d.chave} lido={d.codigo} quantidade={d.quantidade}
              onCarregar={(pc) => resolverDesconhecido(d, pc)} onDescartar={() => setDesconhecidos((l) => l.filter((x) => x.chave !== d.chave))} />
          ))}
          {painelFila}
          {aberto && !cfgEtq.ativo && (
            <button type="button" className="btn btn-leve btn-p op-etq-ligar" onClick={() => setConfigEtq(true)}>🖨️ Imprimir etiqueta ao bipar (impressora térmica)</button>
          )}
        </div>

        <div className="op-col-tabela">
          <Cartao className="op-no-caminhao" semPadding titulo={<>📦 No caminhão <span className="chip">{c.itens.length} produto{c.itens.length === 1 ? '' : 's'}</span></>}
            descricao={temPedidos ? 'Verde = completo no pedido. Vermelho = fora do pedido ou acima dele (liberado com senha).' : pm ? 'Verde = pedido do mês completo. Amarelo = produto fora do pedido.' : 'Peças bipadas neste caminhão.'}>
            {!c.itens.length ? (
              <Vazio icone="📦" titulo="Nenhuma peça bipada ainda">{aberto ? 'Bipe a primeira peça no campo de leitura.' : 'Este caminhão foi fechado sem peças.'}</Vazio>
            ) : (
              <div className="tabela-rolagem sem-borda"><table className="tabela tabela-op op-tabela-caminhao">
                <thead><tr><th>Produto</th><th className="num"><span className="so-desk">No caminhão</span><span className="so-mob">Caminhão</span></th><th className="num"><span className="so-desk">{temPedidos ? 'Pedido' : 'Pedido do mês'}</span><span className="so-mob">Pedido</span></th><th className="num">Falta</th>{aberto && <th><span className="sr-op">Tirar</span></th>}</tr></thead>
                <tbody>
                  {temPedidos && c.itens.map((i) => {
                    const pd = pedidoDe(i.produto_id), fora = i.quantidade - (i.no_pedido || 0);
                    return (
                      <tr key={i.produto_id} className={fora > 0 ? 'linha-fora' : pd && pd.falta === 0 ? 'linha-ok' : ''}>
                        <td><b>{i.codigo}</b><div className="muted pequeno">{i.descricao}</div>{fora > 0 && <div className="op-fora">⛔ {fora} {pd ? 'acima do pedido' : 'fora do pedido'} (liberado com senha)</div>}</td>
                        <td className="num op-qtd"><b>{i.quantidade}</b></td>
                        <td className="num">{pd ? pd.pedida : '—'}</td>
                        <td className="num">{pd ? (pd.falta === 0 ? <span className="op-ok">✓ 0</span> : pd.falta) : '—'}</td>
                        {aberto && <td><button className="btn btn-leve btn-p op-menos1" onClick={() => retirar(i)} title="Tirar 1 do caminhão" aria-label={'Tirar 1 de ' + i.codigo}>−1</button></td>}
                      </tr>
                    );
                  })}
                  {!temPedidos && c.itens.map((i) => {
                    const falta = Math.max(0, i.pedido_mes - i.carregado_antes - i.quantidade);
                    return (
                      <tr key={i.produto_id} className={i.pedido_mes && falta === 0 ? 'linha-ok' : !i.pedido_mes && pm ? 'linha-alerta' : ''}>
                        <td><b>{i.codigo}</b><div className="muted pequeno">{i.descricao}</div></td>
                        <td className="num op-qtd"><b>{i.quantidade}</b></td>
                        <td className="num">{i.pedido_mes || '—'}</td>
                        <td className="num">{i.pedido_mes ? (falta === 0 ? <span className="op-ok">✓ 0</span> : falta) : '—'}</td>
                        {aberto && <td><button className="btn btn-leve btn-p op-menos1" onClick={() => retirar(i)} title="Tirar 1 do caminhão" aria-label={'Tirar 1 de ' + i.codigo}>−1</button></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table></div>
            )}
          </Cartao>
          {temPedidos && aberto && (
            <details className="historico" open={faltaDosPedidos.length > 0 && faltaDosPedidos.length <= 8}>
              <summary>📋 Ainda falta dos pedidos ({faltaDosPedidos.length} produto{faltaDosPedidos.length === 1 ? '' : 's'})</summary>
              {!faltaDosPedidos.length && <div className="hist-linha muted">Nada faltando — pedidos completos.</div>}
              {faltaDosPedidos.map((i) => <div key={i.produto_id} className="hist-linha"><b>{i.codigo}</b> — falta {i.falta} de {i.pedida} <span className="muted">· {i.descricao}</span></div>)}
            </details>
          )}
          {pm && aberto && !temPedidos && (
            <details className="historico">
              <summary>🗓️ Ainda falta do pedido do mês ({pm.itens.filter((i) => i.falta > 0).length} produtos)</summary>
              {!faltaPedido.length && <div className="hist-linha muted">Nada faltando — pedido do mês completo.</div>}
              {faltaPedido.map((i) => {
                const f = i.pedido - i.carregado - (c.itens.find((x) => x.produto_id === i.produto_id)?.quantidade || 0);
                return <div key={i.produto_id} className="hist-linha"><b>{i.codigo}</b> — falta {f} <span className="muted">· em estoque: {i.em_estoque}</span></div>;
              })}
            </details>
          )}
        </div>
      </div>

      {aberto && (
        <div className="barra-acao">
          <button className="btn btn-sucesso btn-bloco btn-g op-finalizar" disabled={!c.total && !fila.length} onClick={finalizar}>✓ FINALIZAR CARREGAMENTO ({c.total + pendentes} peças)</button>
        </div>
      )}
      {aberto && (
        <div className="op-barra-sec">
          <button className="btn btn-leve" disabled={!c.total} onClick={pdf}>📄 Prévia do romaneio</button>
          <button className="btn btn-leve op-cancelar" onClick={cancelar}>Cancelar carregamento</button>
        </div>
      )}
      {/* fora da coluna do leitor: ela fica "grudada" na tela (sticky) e a janela ficaria por baixo da tabela */}
      {configEtq && <ConfigEtiquetaModal podeCadastrar={pode('cadastros')} onFechar={() => setConfigEtq(false)} />}
      {liberar && <SenhaLiberacao key={liberar.filaChave || liberar.codigo + liberar.tipo} dados={liberar} onConfirmar={confirmarLiberacao} onCancelar={recusarLiberacao} />}
      {trocarPedidos && <TrocarPedidos c={c} onFechar={() => setTrocarPedidos(false)} onSalvo={() => { setTrocarPedidos(false); recarregar(true); }} />}
      {resolvendo && (
        <SemEtiquetaModal key={resolvendo.codigo} item={resolvendo} onFechar={() => setResolvendo(null)}
          onSalvo={(it) => {
            setResolvendo(null);
            // imprime todas as que faltaram deste produto (a lista guarda a quantidade somada das leituras)
            const p = semEtqRef.current.find((x) => x.codigo === it.codigo) || it;
            mudarSemEtq((l) => l.filter((x) => x.codigo !== it.codigo));
            imprimirLocal(p);
          }} />
      )}
    </div>
  );
}

/** Etiqueta não reconhecida: mostra o código que o código de barras retornou e deixa digitar o código do produto */
function DigitarProduto({ lido, quantidade = 1, onCarregar, onDescartar, compacto }) {
  const [txt, setTxt] = useState('');
  const [env, setEnv] = useState(false);
  const sugestoes = buscarLocal(txt);
  const enviar = async (cod) => {
    const v = (cod ?? txt).trim();
    if (!v || env) return;
    setEnv(true);
    const ok = await onCarregar(v);
    setEnv(false);
    if (ok) setTxt('');
  };
  return (
    <div className={'digitar-produto' + (compacto ? ' compacto' : '')}>
      {!compacto && <div className="dp-titulo">❓ Etiqueta não reconhecida — digite o código do produto</div>}
      <div className="dp-lido">A etiqueta leu: <b>{lido}</b>{quantidade > 1 ? ` (×${quantidade})` : ''}</div>
      <form className="linha-flex" onSubmit={(e) => { e.preventDefault(); enviar(); }}>
        <input className="dp-input" value={txt} onChange={(e) => setTxt(e.target.value.toUpperCase())} placeholder="Digite o código do produto (ex.: CBOT088)" autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} aria-label="Código do produto" />
        <button className="btn btn-primario" disabled={!txt.trim() || env}>{env ? '…' : 'Carregar'}</button>
      </form>
      {sugestoes.length > 0 && (
        <div className="dp-sugestoes">
          {sugestoes.map((p) => <button key={p.codigo} type="button" className="item-vincular" onClick={() => enviar(p.codigo)}><b>{p.codigo}</b><span className="muted pequeno">{p.descricao}</span></button>)}
        </div>
      )}
      <div className="linha-flex"><span className="muted pequeno">Depois disso, esta etiqueta é reconhecida sozinha nas próximas leituras.</span>
        <button type="button" className="btn btn-leve btn-p" onClick={onDescartar}>Descartar</button></div>
    </div>
  );
}
