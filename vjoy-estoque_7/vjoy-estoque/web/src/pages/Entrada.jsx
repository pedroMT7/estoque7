import { useCallback, useEffect, useState } from 'react';
import Scanner from '../components/Scanner.jsx';
import { Resultado, useDialog, Cabecalho, Ajuda, Cartao, Vazio } from '../components/ui.jsx';
import { get, post, ApiError } from '../api.js';
import { feedback } from '../feedback.js';
import { tratarCodigoDesconhecido, dicaSemPermissao } from '../components/codigoDesconhecido.js';
import { useAuth } from '../auth.jsx';
import { fmtDataHora } from '../util.js';
import { EscolherCliente, salvarRecente, ruaTexto } from '../components/EscolherCliente.jsx';
import { identificarLocal } from '../offline.js';

export default function Entrada() {
  const dialog = useDialog();
  const { pode } = useAuth();
  const [clientes, setClientes] = useState([]);
  const [cliente, setCliente] = useState(null);
  const [res, setRes] = useState(null);
  const [qtd, setQtd] = useState(1);
  const [recentes, setRecentes] = useState([]);
  const [verTodas, setVerTodas] = useState(false);
  const [ultimaEntrada, setUltimaEntrada] = useState(null); // para o botão "Desfazer"
  const [desfazendo, setDesfazendo] = useState(false);
  const [confirmarCada, setConfirmarCada] = useState(() => { try { return localStorage.getItem('vjoy_confirmar_leitura2') === '1'; } catch { return false; } });

  const carregarClientes = useCallback(() => get('/clientes').then((l) => setClientes(l.filter((c) => c.status === 'ATIVO'))).catch(() => {}), []);
  const carregarRecentes = useCallback(() => get('/entrada/recentes').then(setRecentes).catch(() => {}), []);
  useEffect(() => { carregarClientes(); carregarRecentes(); }, [carregarClientes, carregarRecentes]);

  const mostrar = (nivel, titulo, linhas = [], sub) => {
    feedback(nivel);
    setRes({ nivel, titulo, linhas, chave: Date.now() });
    return { nivel, titulo, sub: sub ?? (typeof linhas[0] === 'string' ? linhas[0] : linhas[0]?.texto) };
  };

  const escolherCliente = (c) => {
    setCliente(c); setRes(null);
    if (c.id) salvarRecente(c.id);
    feedback('SUCESSO');
  };

  const registrar = async (cli, codigo, extra = {}) => {
    try {
      const r = await post('/entrada', { ...(cli.id ? { cliente_id: cli.id } : { cliente_nome: cli.nome }), produto: codigo, quantidade: qtd, ...extra });
      setQtd(1);
      carregarRecentes();
      setUltimaEntrada({ movId: r.movimentacao_id, codigo: r.produto.codigo, quantidade: r.quantidade, cliente: r.cliente.nome });
      if (!cli.id) { // cliente novo: passa a existir
        const novo = { ...r.cliente, status: 'ATIVO' };
        setCliente(novo); salvarRecente(novo.id); carregarClientes();
      }
      const linhas = [
        { texto: r.produto.codigo, destaque: true },
        r.produto.descricao,
        `${r.quantidade > 1 ? r.quantidade + ' unidades · ' : ''}Cliente: ${r.cliente.nome}`,
        r.cliente.rua ? `📍 Coloque na RUA ${r.cliente.rua}` : null,
        r.pedido ? `Pedido ${r.pedido.numero}: ${r.pedido.recebido}/${r.pedido.pedida} recebidos` : 'Sem pedido em aberto para este produto',
      ];
      return mostrar(r.nivel, r.nivel === 'SUCESSO' ? 'NO ESTOQUE' : 'REGISTRADO COM ALERTA', r.nivel === 'ALERTA' ? [r.mensagem, ...linhas] : linhas, `${r.produto.codigo} · ${r.produto.descricao}`);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.codigo === 'CONFIRMAR') return tratarConfirmacao(cli, codigo, e, extra);
      if (e.status === 403 && extra.autorizacao) return mostrar('ERRO', 'AUTORIZAÇÃO RECUSADA', [e.message]);
      if (e.codigo === 'CODIGO_INEXISTENTE') {
        feedback('ERRO');
        if (await tratarCodigoDesconhecido({ dialog, pode, codigo, permitirNovo: true })) return registrar(cli, codigo, extra);
        return mostrar('ERRO', 'CÓDIGO NÃO CADASTRADO', [`Código lido: ${codigo.toUpperCase()}`, pode('cadastros') ? 'Nenhum produto vinculado. Bipe de novo para vincular.' : dicaSemPermissao(codigo.toUpperCase())], `Lido: ${codigo.toUpperCase()}`);
      }
      return mostrar('ERRO', 'ERRO NA ENTRADA', [e.message]);
    }
  };

  // leitura → tela de confirmação (código + descrição grandes) → registra
  const lerProduto = async (codigo, aviso) => {
    if (!confirmarCada) return registrar(cliente, codigo);
    let info;
    // catálogo guardado no aparelho: a tela de confirmação abre na hora, sem esperar o servidor
    const local = identificarLocal(codigo);
    if (local) info = { produto: local, lido: codigo.toUpperCase() };
    else try { info = await get('/produtos/identificar/' + encodeURIComponent(codigo)); }
    catch (e) {
      if (e.codigo === 'CODIGO_INEXISTENTE') {
        feedback('ERRO');
        if (await tratarCodigoDesconhecido({ dialog, pode, codigo, permitirNovo: true })) return lerProduto(codigo);
        return mostrar('ERRO', 'CÓDIGO FORA DA BASE', [`Código lido: ${codigo.toUpperCase()}`, pode('cadastros') || pode('entrada') ? 'Nada foi registrado.' : dicaSemPermissao(codigo.toUpperCase())], `Lido: ${codigo.toUpperCase()}`);
      }
      return mostrar('ERRO', 'ERRO NA LEITURA', [e.message]);
    }
    feedback('SUCESSO');
    const r = await dialog({ tipo: 'leitura', aviso, codigo: info.produto.codigo, lido: info.lido, descricao: info.produto.descricao, linhas: [`Cliente: ${cliente.nome}`], confirmar: 'CONFIRMAR ENTRADA' });
    if (r?.trocar) return lerProduto(r.trocar, `↺ Leitura anterior (${r.descartado}) descartada — confira esta.`);
    if (!r) return mostrar('ALERTA', 'LEITURA DESCARTADA', ['Nada foi registrado. Bipe o produto de novo.']);
    return registrar(cliente, info.produto.codigo, { quantidade: r.quantidade });
  };

  // desfaz uma entrada bipada por engano (as peças saem do estoque; fica registrado no histórico)
  const desfazer = async (ent, perguntar) => {
    if (!ent || desfazendo) return;
    if (perguntar && !(await dialog({ titulo: 'Desfazer esta entrada?', tom: 'alerta', mensagem: `${ent.codigo} ×${ent.quantidade} sai do estoque${ent.cliente ? ' de ' + ent.cliente : ''}. Use quando a peça foi bipada por engano.`, confirmar: '↩ Desfazer entrada' }))) return;
    setDesfazendo(true);
    try {
      const r = await post(`/entrada/${ent.movId}/desfazer`);
      if (ultimaEntrada?.movId === ent.movId) setUltimaEntrada(null);
      carregarRecentes();
      mostrar('ALERTA', '↩ ENTRADA DESFEITA', [{ texto: r.produto?.codigo || ent.codigo, destaque: true }, `${r.quantidade} peça(s) tirada(s) do estoque. Pode bipar o produto certo.`]);
    } catch (e) {
      mostrar('ERRO', 'NÃO FOI POSSÍVEL DESFAZER', [e.message]);
    } finally { setDesfazendo(false); }
  };

  const tratarConfirmacao = async (cli, codigo, e, extra) => {
    feedback('ALERTA');
    const d = e.dados || {};
    const sugeridos = d.clientesSugeridos || [];
    const trocas = sugeridos.map((s) => ({ valor: 'trocar:' + s.cliente_id, texto: `Trocar para ${s.nome}${s.rua ? ' (' + s.rua + ')' : ''}`, classe: 'btn-primario' }));
    const titulos = { EXCEDENTE: 'Quantidade acima do pedido', CLIENTE_DIVERGENTE: 'Cliente diferente do pedido' };
    const escolha = await dialog({
      titulo: '⚠️ ATENÇÃO — ' + (titulos[d.tipo] || 'Confirme'),
      mensagem: <><p>{e.message}</p>{d.tipo === 'CLIENTE_DIVERGENTE' && <p><b>Deseja continuar com {cli.nome}?</b> Exige autorização.</p>}</>,
      confirmar: d.tipo === 'CLIENTE_DIVERGENTE' ? `Continuar com ${cli.nome}` : 'Registrar mesmo assim',
      extras: trocas,
    });
    if (!escolha) return mostrar('ALERTA', 'ENTRADA NÃO REGISTRADA', ['Operação cancelada pelo operador.']);
    if (typeof escolha === 'string' && escolha.startsWith('trocar:')) {
      const novo = clientes.find((c) => c.id === +escolha.slice(7)) || { id: +escolha.slice(7), nome: sugeridos.find((s) => s.cliente_id === +escolha.slice(7))?.nome };
      setCliente(novo); salvarRecente(novo.id);
      return registrar(novo, codigo);
    }
    let autorizacao;
    if (d.precisaAutorizacao) {
      autorizacao = await dialog({ tipo: 'autorizacao', mensagem: `Registrar ${codigo} no cliente ${cli.nome} apesar da divergência.` });
      if (!autorizacao) return mostrar('ALERTA', 'ENTRADA NÃO REGISTRADA', ['Autorização cancelada.']);
    }
    return registrar(cli, codigo, { ...extra, confirmar: d.tipo, autorizacao });
  };

  const salvarConfirmar = (e) => { setConfirmarCada(e.target.checked); try { localStorage.setItem('vjoy_confirmar_leitura2', e.target.checked ? '1' : '0'); } catch {} };
  return (
    <div className="pagina pagina-op op-entrada">
      <Cabecalho icone="📥" titulo="Entrada" descricao="Registre os produtos que chegaram no estoque do cliente." />
      <Ajuda id="entrada" passos={[
        'Toque no cliente dono da mercadoria (ou procure pelo nome).',
        'Bipe cada produto que chegou. Se forem várias peças iguais, ajuste a “Quantidade por leitura” antes de bipar.',
        'Pronto: o produto entra no estoque do cliente. Se o cliente tiver rua, a tela mostra onde guardar (rua é opcional).',
        'Bipou errado? Toque em “Desfazer esta entrada”, logo abaixo do resultado.',
      ]}>Aviso amarelo = algo diferente do pedido (quantidade a mais ou outro cliente). A tela pergunta antes de registrar.</Ajuda>

      <ol className="op-trilha op-trilha-larga" aria-label="Passos">
        <li className={cliente ? 'feito' : 'ativo'}><span>{cliente ? '✓' : '1'}</span>Cliente</li>
        <li className={cliente ? 'ativo' : ''}><span>2</span>Bipar</li>
        <li className={res?.nivel === 'SUCESSO' ? 'feito' : ''}><span>3</span>No estoque</li>
      </ol>

      {!cliente ? (
        <EscolherCliente clientes={clientes} onEscolher={escolherCliente} titulo="De qual cliente é a mercadoria?" dica="Toque no cliente. Se ele não aparecer, procure pelo nome." />
      ) : (
        <>
          <div className="cliente-card op-cliente-entrada">
            <div className="op-ce-texto">
              <div className="muted pequeno">Entrando no estoque de</div>
              <div className="cliente-nome">{cliente.nome}</div>
              <div className="muted pequeno">{cliente.novo ? 'Cliente novo — cadastrado na primeira entrada' : 'Código ' + cliente.codigo}{!cliente.rua && ' · ' + ruaTexto(cliente)}</div>
            </div>
            {cliente.rua && <div className="rua-grande"><small>GUARDAR NA RUA</small>{cliente.rua}</div>}
            <button className="btn btn-leve btn-p op-ce-trocar" onClick={() => { setCliente(null); setRes(null); }}>Trocar cliente</button>
          </div>
          <Scanner titulo="BIPAR PRODUTO" placeholder="Código de barras do produto…" onLeitura={lerProduto} />
          <Resultado r={res} />
          {ultimaEntrada && (
            <button type="button" className="btn btn-leve btn-bloco op-desfazer" onClick={() => desfazer(ultimaEntrada)} disabled={desfazendo}>
              ↩ Desfazer esta entrada <span className="op-desfazer-info">{ultimaEntrada.codigo} ×{ultimaEntrada.quantidade}</span>
            </button>
          )}
          <div className="op-opcoes">
            {!confirmarCada && <div className="qtd-linha">
              <span>Quantidade por leitura{qtd > 1 && <span className="chip amarelo op-qtd-aviso">{qtd} peças por bipe</span>}</span>
              <div className="stepper">
                <button className="btn btn-leve" onClick={() => setQtd((q) => Math.max(1, q - 1))} aria-label="Menos">−</button>
                <b>{qtd}</b>
                <button className="btn btn-leve" onClick={() => setQtd((q) => Math.min(500, q + 1))} aria-label="Mais">+</button>
              </div>
            </div>}
            <label className="check-linha">
              <input type="checkbox" checked={confirmarCada} onChange={salvarConfirmar} />
              Mostrar tela de confirmação a cada leitura
            </label>
          </div>
        </>
      )}

      {!cliente && <Resultado r={res} />}

      <Cartao className="op-recentes" titulo="🕘 Minhas últimas entradas" descricao="O que você registrou por último. Amarelo = sobra (chegou mais do que o pedido).">
        {recentes.length === 0 ? (
          <Vazio icone="📥" titulo="Nenhuma entrada registrada ainda">{cliente ? 'Bipe o primeiro produto no campo acima.' : 'Escolha o cliente acima e bipe os produtos que chegaram.'}</Vazio>
        ) : (
          <div className="op-lista-entradas">
            {(verTodas ? recentes : recentes.slice(0, 5)).map((r) => (
              <div key={r.id + r.codigo} className={'op-ent' + (r.excedente ? ' alerta' : '') + (r.desfeita ? ' desfeita' : '')}>
                <div className="op-ent-qtd"><b>{r.qtd}</b><small>un.</small></div>
                <div className="op-ent-texto">
                  <div><b>{r.codigo}</b> {r.desfeita && <span className="badge badge-cinza">desfeita</span>}{r.carregamento_id && <span className="badge badge-azul">automática no caminhão</span>} {r.excedente && !r.desfeita && <span className="badge badge-amarelo">sobra</span>}</div>
                  <div className="pequeno op-ent-desc">{r.descricao}</div>
                  <div className="muted pequeno">{r.cliente}{r.rua ? <> · 📍 <b>{r.rua}</b></> : ''} · {r.pedido ? 'Pedido ' + r.pedido : 'sem pedido'}</div>
                </div>
                <div className="op-ent-hora muted pequeno">{fmtDataHora(r.criado_em)}
                  {!r.desfeita && !r.carregamento_id && Date.now() - new Date(r.criado_em).getTime() < 2 * 3600e3 && (
                    <button type="button" className="btn btn-leve btn-p op-ent-desfazer" onClick={() => desfazer({ movId: r.id, codigo: r.codigo, quantidade: r.qtd, cliente: r.cliente }, true)}>↩ Desfazer</button>
                  )}
                </div>
              </div>
            ))}
            {recentes.length > 5 && <button type="button" className="btn btn-leve btn-bloco" onClick={() => setVerTodas((v) => !v)}>{verTodas ? 'Mostrar menos' : `Mostrar todas (${recentes.length})`}</button>}
          </div>
        )}
      </Cartao>
    </div>
  );
}
