import { Link } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { MENU } from '../menu.js';
import { get } from '../api.js';
import { useCarregar, Kpi, Cartao, Progresso, Vazio } from '../components/ui.jsx';
import { useAtualizacao } from '../realtime.js';

const hojeLocal = () => new Date().toLocaleDateString('sv-SE');
const ehHoje = (d) => d && new Date(d).toLocaleDateString('sv-SE') === hojeLocal();
const saudacao = () => { const h = new Date().getHours(); return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; };
const n = (x) => (x == null ? '…' : Number(x).toLocaleString('pt-BR'));

export default function Inicio() {
  const { usuario, pode } = useAuth();
  const dash = useCarregar(() => get('/dashboard').catch(() => null), []);
  const cars = useCarregar(() => (pode('saida') ? get('/carregamentos?hoje=1').catch(() => []) : Promise.resolve([])), []);
  const mens = useCarregar(() => get('/pedidos-mensais').catch(() => null), []);
  useAtualizacao(() => { dash.recarregar(true); cars.recarregar(true); mens.recarregar(true); });

  const d = dash.dados;
  const lista = cars.dados || [];
  const abertos = lista.filter((c) => c.status === 'ABERTO');
  const finalizadosHoje = lista.filter((c) => c.status === 'FINALIZADO' && ehHoje(c.finalizado_em));
  const pecasHoje = finalizadosHoje.reduce((s, c) => s + (c.pecas || 0), 0);
  const mensais = mens.dados?.pedidos || [];

  const diaADia = MENU.filter((m) => m.grupo === 'Dia a dia' && pode(m.perm));
  const chip = {
    '/entrada': d ? `${n(d.entradas_hoje)} peça(s) hoje` : null,
    '/carregamento': cars.dados ? (abertos.length ? `${abertos.length} caminhão(ões) em andamento` : 'Nenhum em andamento') : null,
    '/saida': d ? `${n(d.estoque_atual)} un. em estoque` : null,
  };
  const etapas = MENU.filter((m) => m.grupo === 'Fluxo por etapas' && pode(m.perm));
  const outros = MENU.filter((m) => ['Acompanhar', 'Entregas', 'Gestão', 'Cadastros'].includes(m.grupo) && (!m.perm || pode(m.perm)));
  const dataHoje = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="pagina">
      <div className="saudacao">
        <h1>{saudacao()}, {usuario.nome.split(' ')[0]}</h1>
        <p>{dataHoje.charAt(0).toUpperCase() + dataHoje.slice(1)} · O que você quer fazer agora?</p>
      </div>

      {abertos.length > 0 && (
        <Link to={abertos.length === 1 ? '/carregamento/' + abertos[0].id : '/carregamento'} className="aviso-continuar">
          <span className="aviso-continuar-ic" aria-hidden>🚛</span>
          <span className="aviso-continuar-txt">
            <b>{abertos.length === 1 ? 'Tem um caminhão sendo carregado' : `Tem ${abertos.length} caminhões sendo carregados`}</b>
            <span>{abertos[0].cliente} · {Number(abertos[0].pecas).toLocaleString('pt-BR')} peça(s) até agora{abertos.length > 1 ? ' · e mais ' + (abertos.length - 1) : ''}</span>
          </span>
          <span className="btn btn-primario">{abertos.length === 1 ? 'Continuar ›' : 'Ver caminhões ›'}</span>
        </Link>
      )}

      <div className="acoes-grade">
        {diaADia.map((m) => (
          <Link key={m.to} to={m.to} className={'acao-card' + (m.to === '/carregamento' ? ' destaque' : '')}>
            <span className="acao-ic" aria-hidden>{m.ic}</span>
            <span>
              <span className="acao-t">{m.t}</span>
              <span className="acao-desc" style={{ display: 'block' }}>{m.d}</span>
              {chip[m.to] && <span className="acao-chip">{chip[m.to]}</span>}
            </span>
            <span className="acao-seta" aria-hidden>›</span>
          </Link>
        ))}
      </div>

      <div className="kpis2">
        <Kpi icone="📥" rotulo="Entradas hoje" valor={d ? n(d.entradas_hoje) : null} dica="peças registradas no estoque" tom="azul" para={pode('consulta') ? '/estoque' : undefined} />
        {pode('saida') && <Kpi icone="🚛" rotulo="Carregado hoje" valor={cars.dados ? n(pecasHoje) : null} dica={`${finalizadosHoje.length} caminhão(ões) finalizado(s)`} tom="verde" para="/carregamento" />}
        <Kpi icone="📦" rotulo="Em estoque agora" valor={d ? n(d.estoque_atual) : null} dica="peças guardadas, de todos os clientes" tom="roxo" para={pode('consulta') ? '/estoque' : undefined} />
        {d && d.sobras_unidades > 0 && pode('gestao') && <Kpi icone="⚠️" rotulo="Sobras" valor={n(d.sobras_unidades)} dica="peças que nenhum pedido precisa" tom="amarelo" para="/sobras" />}
      </div>

      <div className="grade-2">
        {pode('saida') && (
          <Cartao titulo="🚛 Caminhões em andamento" descricao="Carregamentos começados e ainda não finalizados. Toque para continuar bipando."
            acoes={<Link to="/carregamento" className="btn btn-leve btn-p">Ver todos</Link>}>
            {!cars.dados ? <div className="muted">Carregando…</div> : abertos.length ? (
              <div className="andamento">
                {abertos.slice(0, 5).map((c) => (
                  <Link key={c.id} to={'/carregamento/' + c.id} className="andamento-item">
                    <span className="chip azul">Nº {String(c.id).padStart(5, '0')}</span>
                    <span style={{ minWidth: 0 }}><b>{c.cliente}</b><div className="muted pequeno">{c.placa ? '🚛 ' + c.placa + ' · ' : ''}por {c.usuario}</div></span>
                    <span className="andamento-num">{n(c.pecas)} <span className="muted pequeno">peças ›</span></span>
                  </Link>
                ))}
              </div>
            ) : (
              <Vazio icone="🚛" titulo="Nenhum caminhão sendo carregado" acao={<Link to="/carregamento" className="btn btn-primario">Começar um carregamento</Link>}>
                Para carregar, escolha o cliente e bipe as peças que sobem no caminhão.
              </Vazio>
            )}
          </Cartao>
        )}

        <Cartao titulo="🗓️ Pedidos do mês" descricao="Quanto cada cliente pediu para o mês e quanto já foi carregado."
          acoes={<Link to="/pedidos-mensais" className="btn btn-leve btn-p">Ver todos</Link>}>
          {!mens.dados ? <div className="muted">Carregando…</div> : mensais.length ? (
            <div className="andamento">
              {[...mensais].sort((a, b) => b.total_falta - a.total_falta).slice(0, 5).map((p) => {
                const pct = p.total_pedido ? Math.round((p.total_carregado / p.total_pedido) * 100) : 0;
                return (
                  <Link key={p.id} to={`/pedidos-mensais/${p.cliente_id}?mes=${p.mes}`} className="andamento-item" style={{ gridTemplateColumns: '1fr auto' }}>
                    <span style={{ minWidth: 0 }}>
                      <b>{p.cliente}</b>
                      <Progresso feito={p.total_carregado} total={p.total_pedido} />
                      <span className="muted pequeno">{n(p.total_carregado)} de {n(p.total_pedido)} carregadas · faltam {n(p.total_falta)}</span>
                    </span>
                    <span className={'chip ' + (pct >= 100 ? 'verde' : pct >= 50 ? 'azul' : 'amarelo')}>{pct}%</span>
                  </Link>
                );
              })}
            </div>
          ) : (
            <Vazio icone="🗓️" titulo="Nenhum pedido mensal neste mês" acao={pode('gestao') ? <Link to="/pedidos-mensais" className="btn btn-leve">Cadastrar pedido do mês</Link> : null}>
              Suba a lista do mês de cada cliente (código e quantidade) para acompanhar o que falta entregar.
            </Vazio>
          )}
        </Cartao>
      </div>

      {etapas.length > 0 && (
        <Cartao titulo="Fluxo por etapas" descricao="Para pedidos que passam por separação e conferência antes de sair.">
          <div className="atalhos">
            {etapas.map((m) => <Atalho key={m.to} m={m} extra={m.to === '/separacao' && d ? `${d.pedidos.prontos} pedido(s) pronto(s)` : m.to === '/conferencia' && d ? `${d.pedidos.na_doca + d.pedidos.em_conferencia} na doca` : null} />)}
          </div>
        </Cartao>
      )}

      <Cartao titulo="Outras telas">
        <div className="atalhos">{outros.map((m) => <Atalho key={m.to} m={m} />)}</div>
      </Cartao>
    </div>
  );
}

function Atalho({ m, extra }) {
  return (
    <Link to={m.to} className="atalho">
      <span className="atalho-ic" aria-hidden>{m.ic}</span>
      <span className="atalho-txt"><span className="atalho-t">{m.t}</span><span className="atalho-d">{m.d}</span>{extra ? <span className="chip azul" style={{ marginTop: 4, justifySelf: 'start' }}>{extra}</span> : null}</span>
    </Link>
  );
}
