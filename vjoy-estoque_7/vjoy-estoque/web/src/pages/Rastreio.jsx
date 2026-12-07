import { useState, useEffect } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { get, qs } from '../api.js';
import { Ajuda, Cabecalho, Campo, Cartao, Carregando, ErroBox, Kpi, Vazio } from '../components/ui.jsx';
import Scanner from '../components/Scanner.jsx';
import { fmtDataHora, MOV } from '../util.js';

const ST = { ESTOQUE: 'na rua', SEPARADO: 'separado', DOCA: 'na doca', CONFERIDO: 'conferido', EXPEDIDO: 'saiu' };
const ICONE_MOV = { ENTRADA: '📥', SEPARACAO: '🧺', ESTORNO_SEPARACAO: '↩️', DOCA: '🚛', CONFERENCIA: '✅', EXPEDICAO: '🚚', AJUSTE: '✏️', VINCULO: '🔗', TRANSFERENCIA: '🔀' };

export default function Rastreio() {
  const [sp, setSp] = useSearchParams();
  const [dados, setDados] = useState(null), [erro, setErro] = useState(null), [carr, setCarr] = useState(false);
  const [pedido, setPedido] = useState(sp.get('pedido') || ''), [produto, setProduto] = useState(sp.get('produto') || '');
  const buscar = async (p = pedido, pr = produto) => {
    setCarr(true); setErro(null);
    try { setDados(await get('/rastreio' + qs({ pedido: p, produto: pr }))); setSp(qs({ pedido: p, produto: pr }).slice(1)); } catch (e) { setErro(e); setDados(null); } finally { setCarr(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (pedido || produto) buscar(); }, []);
  // resumo das perguntas
  const r = dados && {
    entrou: dados.filter((m) => m.tipo === 'ENTRADA').flatMap((m) => m.linhas).reduce((s, l) => s + l.delta, 0),
    saiu: dados.filter((m) => m.tipo === 'EXPEDICAO').flatMap((m) => m.linhas).filter((l) => l.status === 'EXPEDIDO').reduce((s, l) => s + l.delta, 0),
    ajustes: dados.filter((m) => m.tipo === 'AJUSTE').length,
  };
  const n = (x) => Number(x || 0).toLocaleString('pt-BR');
  const buscou = (sp.get('pedido') || sp.get('produto'));
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="🧭" titulo="Rastreabilidade"
        descricao="Histórico completo de um pedido ou produto: quem registrou, quando, em qual rua, quem separou, quem conferiu, quando saiu e se houve ajuste." />
      <Ajuda id="rastreio" passos={[
        'Digite o número do pedido ou o código do produto (ou os dois).',
        'Toque em “Rastrear”. Também dá para bipar a etiqueta no quadro “Bipar produto”.',
        'Veja o resumo e, embaixo, cada movimentação em ordem, com quem fez e quando.',
      ]} />
      <form className="filtros" onSubmit={(e) => { e.preventDefault(); buscar(); }}>
        <Campo rotulo="Nº do pedido"><input placeholder="Ex.: 12345" value={pedido} onChange={(e) => setPedido(e.target.value)} /></Campo>
        <Campo rotulo="Código do produto"><input placeholder="Ex.: BBK088PPL" value={produto} onChange={(e) => setProduto(e.target.value)} /></Campo>
        <button className="btn btn-primario">🔎 Rastrear</button>
        {(pedido || produto) && <button type="button" className="btn btn-leve" onClick={() => { setPedido(''); setProduto(''); }}>✕ Limpar</button>}
      </form>
      <details className="historico ac-bipar"><summary>📷 Bipar produto para rastrear</summary>
        <Scanner titulo="BIPAR PRODUTO" manterFoco={false} grande={false} onLeitura={async (c) => { setProduto(c); setPedido(''); await buscar('', c); return { nivel: 'SUCESSO', titulo: c }; }} />
      </details>
      <ErroBox erro={erro} />
      {carr && <Carregando />}
      {!dados && !carr && !erro && (
        <Vazio icone="🧭" titulo="Rastreie um pedido ou produto">Informe o número do pedido ou o código do produto acima e toque em “Rastrear”.</Vazio>
      )}
      {dados && (
        <>
          <div className="kpis2">
            <Kpi icone="📥" rotulo="Entrou" valor={n(r.entrou)} dica="peças registradas no estoque" tom="azul" />
            <Kpi icone="🚚" rotulo="Saiu" valor={n(r.saiu)} dica="peças entregues" tom="verde" />
            <Kpi icone="🕒" rotulo="Movimentações" valor={n(dados.length)} dica="registros no histórico" tom="roxo" />
            <Kpi icone="✏️" rotulo="Ajustes manuais" valor={n(r.ajustes)} dica="correções de quantidade" tom={r.ajustes ? 'amarelo' : ''} />
          </div>
          <Cartao titulo="🕒 Linha do tempo" descricao={`Do mais recente ao mais antigo${buscou ? ' · ' + [sp.get('pedido') && 'pedido ' + sp.get('pedido'), sp.get('produto') && 'produto ' + sp.get('produto')].filter(Boolean).join(' · ') : ''}.`}>
            {dados.length === 0 ? <Vazio icone="🔍" titulo="Nenhuma movimentação encontrada">Confira se o número do pedido ou o código está certo.</Vazio> : (
              <div className="linha-tempo">
                {dados.map((m) => (
                  <div key={m.id} className={'lt-item lt-' + m.tipo.toLowerCase()}>
                    <div className="lt-cabeca"><b>{ICONE_MOV[m.tipo] || '•'} {MOV[m.tipo]}</b><span className="muted pequeno">{fmtDataHora(m.criado_em)} · {m.usuario}{m.autorizado_por ? ` · autorizado por ${m.autorizado_por}` : ''}</span></div>
                    {m.observacao && <div className="pequeno txt-alerta">{m.observacao}</div>}
                    {m.ajuste && <div className="pequeno">Ajuste: {m.ajuste.quantidade_anterior} → {m.ajuste.quantidade_final} ({m.ajuste.ajuste > 0 ? '+' : ''}{m.ajuste.ajuste}) · Motivo: {m.ajuste.motivo}</div>}
                    <ul className="lt-linhas">
                      {m.linhas.map((l, i) => <li key={i} className={l.delta > 0 ? 'mais' : 'menos'}><b className="ac-delta">{l.delta > 0 ? '+' : ''}{l.delta}</b> <b>{l.codigo}</b> · {ST[l.status] || l.status} · {l.cliente} · {l.rua ? 'rua ' + l.rua : 'sem rua'} · {l.item ? <Link to={`/pedidos?busca=${l.pedido}`}>pedido {l.item}</Link> : 'livre'}{l.excedente ? <span className="chip amarelo">a mais</span> : ''}</li>)}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </Cartao>
        </>
      )}
    </div>
  );
}
