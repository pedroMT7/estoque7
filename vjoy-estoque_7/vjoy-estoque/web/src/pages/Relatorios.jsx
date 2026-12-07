import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, qs } from '../api.js';
import { Cabecalho, Campo, Cartao, Carregando, ErroBox, Vazio, useCarregar } from '../components/ui.jsx';
import { baixarCSV, fmtDataHora, fmtDia, MOV } from '../util.js';

const lk = (to, t) => <Link to={to}>{t}</Link>;
const TIPOS = {
  balanco: { t: 'Entrou × Saiu × Sobrou', desc: 'Principal indicador: por produto, o que entrou, saiu e ficou.', cols: [['codigo', 'Produto', (r) => lk(`/rastreio?produto=${r.codigo}`, <b>{r.codigo}</b>)], ['descricao', 'Descrição'], ['entrou', 'Entrou', null, 1], ['saiu', 'Saiu', null, 1], ['ajustes', 'Ajustes', null, 1], ['saldo', 'Ficou', null, 1], ['entrada_excedente', 'Entrou a mais', null, 1]] },
  estoque: { t: 'Estoque atual', desc: 'Por rua, cliente e produto.', cols: [['rua', 'Rua'], ['cliente', 'Cliente'], ['codigo', 'Código'], ['descricao', 'Produto'], ['item', 'Pedido/item'], ['qtd', 'Peças', null, 1]] },
  entradas: { t: 'Entradas', desc: 'Filtre por período, cliente, produto e usuário.', mov: true },
  saidas: { t: 'Saídas', desc: 'Expedições por período, cliente, produto e pedido.', mov: true },
  sobras: { t: 'Sobras', desc: 'Saldo que ficou após o atendimento dos pedidos.', cols: [['cliente', 'Cliente'], ['rua', 'Rua'], ['item', 'Pedido/item'], ['codigo', 'Produto'], ['entrou', 'Entrada', null, 1], ['saiu', 'Saída', null, 1], ['saldo', 'Saldo', null, 1]] },
  excedente: { t: 'Produção excedente', desc: 'Necessidade do pedido × quantidade recebida.', cols: [['pedido', 'Pedido'], ['item', 'Item'], ['cliente', 'Cliente'], ['codigo', 'Produto'], ['emissao', 'Emissão', (r) => fmtDia(r.emissao)], ['necessidade', 'Peças pedidas', null, 1], ['recebido', 'Entrou', null, 1], ['saiu', 'Saiu', null, 1], ['excedente', 'A mais', (r) => <b className="txt-alerta">+{r.excedente}</b>, 1]] },
  divergencias: { t: 'Divergências', desc: 'Leituras com erro/alerta e ajustes manuais.', cols: [['criado_em', 'Data/hora', (r) => fmtDataHora(r.criado_em)], ['operacao', 'Operação'], ['resultado', 'Tipo', (r) => <span className={r.nivel === 'ERRO' ? 'txt-erro' : 'txt-alerta'}>{r.resultado}</span>], ['mensagem', 'Detalhe'], ['codigo_lido', 'Código lido'], ['cliente', 'Cliente'], ['pedido', 'Pedido'], ['usuario', 'Usuário'], ['autorizado_por', 'Autorizado por']] },
  movimentacoes: { t: 'Movimentações', desc: 'Histórico completo do razão de estoque.', mov: true },
};
const COLS_MOV = [['criado_em', 'Data/hora', (r) => fmtDataHora(r.criado_em)], ['tipo', 'Tipo', (r) => MOV[r.tipo]], ['codigo', 'Produto'], ['cliente', 'Cliente'], ['rua', 'Rua'], ['pedido', 'Pedido'], ['item', 'Item'], ['status', 'Situação'], ['delta', 'Peças', (r) => (r.delta > 0 ? '+' : '') + r.delta, 1], ['usuario', 'Usuário'], ['autorizado_por', 'Autorizado por'], ['observacao', 'Observação']];

// textos de apresentação de cada relatório: o que tem e para que serve
const INFO = {
  balanco: ['⚖️', 'Entrou × saiu × ficou', 'Por produto: quantas peças entraram, quantas saíram, ajustes e quanto ficou no depósito.', 'Ver rapidamente se o estoque fecha e onde entrou peça a mais.'],
  estoque: ['📦', 'Estoque atual', 'Todas as peças guardadas agora, por rua, cliente, produto e pedido.', 'Fazer inventário ou mandar a posição do estoque para o cliente.'],
  entradas: ['📥', 'Entradas', 'Cada peça registrada no estoque: quando, de qual cliente, por quem.', 'Conferir o que chegou da fábrica num período.'],
  saidas: ['🚚', 'Saídas', 'Cada peça que saiu da empresa, com pedido, cliente e data.', 'Conferir entregas e apoiar o faturamento.'],
  sobras: ['⚠️', 'Sobras', 'Peças no depósito que nenhum pedido precisa mais.', 'Decidir o que reaproveitar em outro pedido ou devolver.'],
  excedente: ['🏭', 'Produção a mais', 'Itens de pedido em que entrou mais peça do que o pedido pedia.', 'Avisar a fábrica sobre produção acima do pedido.'],
  divergencias: ['❌', 'Problemas na bipagem', 'Leituras com erro ou aviso e ajustes feitos à mão, com quem autorizou.', 'Achar falhas de operação e treinar a equipe.'],
  movimentacoes: ['🧭', 'Todas as movimentações', 'Histórico completo: cada entrada, separação, conferência, saída e ajuste.', 'Auditoria: descobrir exatamente o que aconteceu com uma peça.'],
};
const FILTRO_VAZIO = { de: '', ate: '', cliente_id: '', produto: '', usuario_id: '', pedido: '' };

export default function Relatorios() {
  const [sp, setSp] = useSearchParams();
  const tipo = sp.get('tipo') || 'balanco';
  const [f, setF] = useState({ de: '', ate: '', cliente_id: '', produto: '', usuario_id: '', pedido: '' });
  const clientes = useCarregar(() => get('/clientes'), []);
  const usuarios = useCarregar(() => get('/usuarios/lista'), []);
  const { dados, carregando, erro } = useCarregar(() => get(`/relatorios/${tipo}` + qs(f)), [tipo, JSON.stringify(f)]);
  const cfg = TIPOS[tipo];
  const cols = cfg.mov ? COLS_MOV : cfg.cols;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const [lim, setLim] = useState(300);
  const baixar = () => baixarCSV(`relatorio-${tipo}.csv`, dados, cols.map(([k, t]) => [k, t, k === 'criado_em' ? (r) => fmtDataHora(r.criado_em) : undefined]));
  const filtrado = Object.values(f).some(Boolean);
  const info = INFO[tipo] || ['📑', cfg.t, cfg.desc, ''];
  const somas = cols.some((c) => c[3]) && dados?.length ? cols.filter((c) => c[3]).map(([k, t]) => `${t}: ${dados.reduce((s, r) => s + (+r[k] || 0), 0).toLocaleString('pt-BR')}`) : [];
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📑" titulo="Relatórios"
        descricao="Escolha um relatório, ajuste o período e os filtros e baixe a planilha (abre no Excel)." />

      <div className="ac-relatorios">
        {Object.keys(TIPOS).map((k) => {
          const [ic, t, contem, serve] = INFO[k] || ['📑', TIPOS[k].t, TIPOS[k].desc, ''];
          const sel = k === tipo;
          return (
            <div key={k} className={'ac-rel' + (sel ? ' sel' : '')}>
              <button type="button" className="ac-rel-corpo" onClick={() => setSp({ tipo: k })} aria-pressed={sel}>
                <span className="ac-rel-ic" aria-hidden>{ic}</span>
                <span className="ac-rel-txt">
                  <b className="ac-rel-t">{t}</b>
                  <span className="ac-rel-d">{contem}</span>
                  {serve && <span className="ac-rel-s"><b>Para quê:</b> {serve}</span>}
                </span>
              </button>
              <div className="ac-rel-acoes">
                {sel
                  ? <><span className="chip azul">aberto abaixo</span><button className="btn btn-primario btn-p" disabled={!dados?.length} onClick={baixar}>⬇ Baixar planilha</button></>
                  : <button className="btn btn-leve btn-p" onClick={() => setSp({ tipo: k })}>Abrir e baixar</button>}
              </div>
            </div>
          );
        })}
      </div>

      <Cartao titulo={<>{info[0]} {info[1]}</>} descricao={info[2]}
        acoes={<button className="btn btn-primario" disabled={!dados?.length} onClick={baixar}>⬇ Baixar planilha</button>}>
        <div className="filtros ac-filtros-dentro">
          <Campo rotulo="De (data)"><input type="date" value={f.de} onChange={set('de')} /></Campo>
          <Campo rotulo="Até (data)"><input type="date" value={f.ate} onChange={set('ate')} /></Campo>
          <Campo rotulo="Cliente"><select value={f.cliente_id} onChange={set('cliente_id')}><option value="">Todos os clientes</option>{clientes.dados?.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}</select></Campo>
          <Campo rotulo="Produto"><input placeholder="Código ou descrição" value={f.produto} onChange={set('produto')} /></Campo>
          <Campo rotulo="Nº do pedido"><input placeholder="Ex.: 12345" value={f.pedido} onChange={set('pedido')} /></Campo>
          <Campo rotulo="Quem registrou"><select value={f.usuario_id} onChange={set('usuario_id')}><option value="">Todos os usuários</option>{usuarios.dados?.map((u) => <option key={u.id} value={u.id}>{u.nome}</option>)}</select></Campo>
        </div>
        <div className="filtros-resumo">
          <span><b>{(dados?.length || 0).toLocaleString('pt-BR')}</b> linha(s)</span>
          {somas.map((x) => <span key={x} className="chip">{x}</span>)}
          {filtrado && <button className="btn btn-leve btn-p" onClick={() => setF(FILTRO_VAZIO)}>✕ Limpar filtros</button>}
        </div>
        <ErroBox erro={erro} />
        {carregando && !dados ? <Carregando /> : !dados?.length ? (
          <Vazio icone={info[0]} titulo="Nada neste relatório" acao={filtrado ? <button className="btn btn-leve" onClick={() => setF(FILTRO_VAZIO)}>Limpar filtros</button> : null}>
            {filtrado ? 'Nenhuma linha com esses filtros. Tente aumentar o período ou limpar os filtros.' : 'Ainda não há registros deste tipo.'}
          </Vazio>
        ) : (
          <>
            <div className="tabela-rolagem">
              <table className="tabela ac-tabela-rel">
                <thead><tr>{cols.map(([k, t, , n]) => <th key={k} className={n ? 'num' : ''}>{t}</th>)}</tr></thead>
                <tbody>{dados.slice(0, lim).map((r, i) => <tr key={i}>{cols.map(([k, , fn, n]) => <td key={k} className={n ? 'num' : ''}>{fn ? fn(r) : r[k] ?? '—'}</td>)}</tr>)}</tbody>
              </table>
            </div>
            {dados.length > lim && <button className="btn btn-leve btn-bloco" style={{ marginTop: 10 }} onClick={() => setLim((l) => l + 500)}>Mostrar mais ({dados.length - lim} restantes)</button>}
          </>
        )}
      </Cartao>
    </div>
  );
}
