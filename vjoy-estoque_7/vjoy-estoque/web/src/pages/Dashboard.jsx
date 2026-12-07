import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { Cabecalho, Cartao, Carregando, ErroBox, Kpi, Vazio, useCarregar } from '../components/ui.jsx';
import { useAtualizacao } from '../realtime.js';
import { fmtDataHora, MOV } from '../util.js';

const n = (x) => Number(x || 0).toLocaleString('pt-BR');
const ICONE_MOV = { ENTRADA: '📥', SEPARACAO: '🧺', ESTORNO_SEPARACAO: '↩️', DOCA: '🚛', CONFERENCIA: '✅', EXPEDICAO: '🚚', AJUSTE: '✏️', VINCULO: '🔗', TRANSFERENCIA: '🔀' };

export default function Dashboard() {
  const { dados: d, erro, recarregar } = useCarregar(() => get('/dashboard'), []);
  const bal = useCarregar(() => get('/relatorios/balanco'), []);
  useAtualizacao(() => { recarregar(true); bal.recarregar(true); });
  if (!d) return erro ? <div className="pagina ac-pagina"><ErroBox erro={erro} /></div> : <Carregando />;
  const p = d.pedidos;
  const topSobra = (bal.dados || []).filter((b) => b.saldo > 0 || b.entrada_excedente > 0).slice(0, 10);
  const etapas = [
    ['🏭', 'Esperando a fábrica', 'nenhuma peça chegou ainda', p.aguardando],
    ['📥', 'Recebendo', 'parte das peças já chegou', p.recebendo],
    ['🟢', 'Prontos para separar', 'todas as peças no estoque', p.prontos],
    ['🧺', 'Em separação', 'tirando as peças das ruas', p.em_separacao],
    ['🚛', 'Na doca', 'na área de expedição', p.na_doca],
    ['🔍', 'Em conferência', 'sendo checados', p.em_conferencia],
    ['✅', 'Conferidos', 'prontos para sair', p.conferidos],
    ['📦', 'Saíram em parte', 'falta entregar o resto', p.parciais],
  ];
  const totalAbertos = etapas.reduce((s, e) => s + (e[3] || 0), 0);
  return (
    <div className="pagina ac-pagina">
      <Cabecalho icone="📊" titulo="Painel geral"
        descricao="Os números do estoque e dos pedidos em tempo real. Atualiza sozinho quando qualquer aparelho registra algo. Toque num número para ver os detalhes." />

      <Cartao titulo="📅 Hoje" descricao="O que entrou, o que saiu e os problemas de leitura do dia.">
        <div className="kpis2 ac-kpis-sem-margem">
          <Kpi icone="📥" rotulo="Entraram hoje" valor={n(d.entradas_hoje)} dica="peças registradas no estoque" tom="azul" para="/relatorios?tipo=entradas" />
          <Kpi icone="🚚" rotulo="Saíram hoje" valor={n(d.expedidos_hoje)} dica={`${n(d.pedidos_expedidos_hoje)} pedido(s) entregue(s)`} tom="verde" para="/relatorios?tipo=saidas" />
          <Kpi icone={d.erros_hoje ? '❌' : '🔎'} rotulo="Problemas na bipagem" valor={n(d.divergencias_hoje)}
            dica={`${n(d.erros_hoje)} erro(s) · ${n(d.alertas_hoje)} aviso(s) hoje · ${n(d.divergencias_30d)} em 30 dias`}
            tom={d.erros_hoje ? 'vermelho' : d.divergencias_hoje ? 'amarelo' : ''} para="/relatorios?tipo=divergencias" />
        </div>
      </Cartao>

      <Cartao titulo="📦 Onde estão as peças agora" descricao="Cada peça passa por estas etapas, da esquerda para a direita, até sair da empresa.">
        <div className="kpis2 ac-kpis-sem-margem">
          <Kpi icone="📍" rotulo="Guardadas nas ruas" valor={n(d.estoque_atual)} dica="no estoque, esperando pedido" tom="roxo" para="/estoque" />
          <Kpi icone="🧺" rotulo="Separadas" valor={n(d.separados)} dica="já tiradas da rua para um pedido" tom="amarelo" para="/estoque?status=SEPARADO" />
          <Kpi icone="🚛" rotulo="Na doca" valor={n(d.na_doca)} dica={`na área de expedição · ${n(p.na_doca + p.em_conferencia)} pedido(s) esperando conferência`} tom="laranja" para="/conferencia" />
          <Kpi icone="✅" rotulo="Conferidas" valor={n(d.conferidos)} dica={`checadas, prontas para sair · ${n(p.conferidos)} pedido(s)`} tom="verde" para="/conferencia" />
          <Kpi icone="⚠️" rotulo="Sobras" valor={n(d.sobras_unidades)} dica={`peças que nenhum pedido precisa · ${n(d.sobras_linhas)} produto(s)/local(is)`} tom={d.sobras_unidades ? 'vermelho' : ''} para="/sobras" />
        </div>
        <div className="ac-glossario">
          <span><b>Rua</b> = corredor do depósito onde a peça fica guardada.</span>
          <span><b>Separado</b> = tirado da rua para montar um pedido.</span>
          <span><b>Doca</b> = área de expedição, perto da saída.</span>
          <span><b>Conferido</b> = checado antes de sair.</span>
          <span><b>Sobra</b> = peça no estoque que nenhum pedido precisa.</span>
        </div>
      </Cartao>

      <Cartao titulo="📋 Pedidos em aberto, por etapa" descricao={`${n(totalAbertos)} pedido(s) importado(s) ainda não terminaram. Toque numa etapa para ver a lista.`}
        acoes={<Link to="/pedidos" className="btn btn-leve btn-p">Ver pedidos</Link>}>
        <div className="ac-etapas">
          {etapas.map(([ic, t, sub, v], k) => (
            <Link key={t} to="/pedidos" className={'ac-etapa' + (v ? ' tem' : '')}>
              <span className="ac-etapa-num">{k + 1}</span>
              <span className="ac-etapa-ic" aria-hidden>{ic}</span>
              <b className="ac-etapa-v">{n(v)}</b>
              <span className="ac-etapa-t">{t}</span>
              <span className="ac-etapa-sub">{sub}</span>
            </Link>
          ))}
        </div>
      </Cartao>

      <div className="grade-2">
        <Cartao semPadding titulo="⚖️ Entrou × saiu × ficou" descricao="Produtos que ainda têm peças no depósito. “A mais” = entrou mais do que os pedidos pediam."
          acoes={<Link to="/relatorios?tipo=balanco" className="btn btn-leve btn-p">Ver todos</Link>}>
          {topSobra.length === 0 ? <Vazio icone="⚖️" titulo="Nenhum produto com saldo">Tudo o que entrou já saiu.</Vazio> : (
            <div className="tabela-rolagem sem-borda">
              <table className="tabela">
                <thead><tr><th>Produto</th><th className="num">Entrou</th><th className="num">Saiu</th><th className="num">Ficou</th><th className="num">A mais</th></tr></thead>
                <tbody>
                  {topSobra.map((b) => <tr key={b.codigo}><td><Link to={`/rastreio?produto=${b.codigo}`}><b>{b.codigo}</b></Link><div className="muted pequeno">{b.descricao}</div></td><td className="num">{n(b.entrou)}</td><td className="num">{n(b.saiu)}</td><td className="num"><b>{n(b.saldo)}</b></td><td className="num">{b.entrada_excedente ? <span className="chip amarelo">+{n(b.entrada_excedente)}</span> : <span className="muted">0</span>}</td></tr>)}
                </tbody>
              </table>
            </div>
          )}
        </Cartao>
        <Cartao titulo="🕒 Últimas movimentações" descricao="O que foi registrado por último, por quem e quando."
          acoes={<Link to="/rastreio" className="btn btn-leve btn-p">Rastrear</Link>}>
          {!d.ultimas.length ? <Vazio icone="🕒" titulo="Nada registrado ainda">As entradas, separações e saídas aparecem aqui.</Vazio> : (
            <div className="ac-hist">
              {d.ultimas.map((m) => (
                <div key={m.id} className="ac-hist-item ac-mov">
                  <span className="ac-mov-ic" aria-hidden>{ICONE_MOV[m.tipo] || '•'}</span>
                  <div style={{ minWidth: 0 }}>
                    <div><b>{MOV[m.tipo]}</b> · <b>{n(m.qtd)}</b> peça(s) · <span className="muted">{m.produtos}</span></div>
                    <div className="muted pequeno">{m.usuario} · {fmtDataHora(m.criado_em)}{m.pedido ? ' · Pedido ' + m.pedido : ''}{m.observacao ? ' · ' + m.observacao : ''}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Cartao>
      </div>
    </div>
  );
}
