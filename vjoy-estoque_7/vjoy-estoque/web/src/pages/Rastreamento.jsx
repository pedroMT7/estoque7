// Rastreamento da frota (pedido de 16/11/2026: "uma aba de rastreamento de motoristas, temos tags nos caminhões").
// Mostra a última posição de cada caminhão (celular do motorista, app Traccar Client, rastreador ou localização colada),
// o trajeto do dia, as entregas confirmadas e a rota planejada.
import { useEffect, useMemo, useRef, useState } from 'react';
import { get, post, qs } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useSearchParams } from 'react-router-dom';
import { Ajuda, Cabecalho, Campo, Cartao, Carregando, ErroBox, Vazio, useCarregar, useDialog, useToast } from '../components/ui.jsx';
import Mapa from '../components/Mapa.jsx';
import ColarPosicao from '../components/ColarPosicao.jsx';
import { useAtualizacao } from '../realtime.js';
import { fmtDia, hojeISO } from '../util.js';
import { FONTES, fmtDuracao, fmtHora, fmtKm, frescor, haQuanto, metros, paradasDoTrajeto, resumoDoTrajeto } from '../rotas-util.js';
import '../estilo-rotas.css';

const CORES = { agora: '#16a34a', recente: '#d97706', velha: '#64748b', sem: '#94a3b8' };
/** "parado há 25 min" / "em movimento" (calculado no servidor pelas últimas posições) */
function situacaoTexto(x, agora) {
  if (x.situacao === 'parado' && x.parado_desde) return `■ parado há ${fmtDuracao(Math.max(60, (agora - new Date(x.parado_desde).getTime()) / 1000))}`;
  if (x.situacao === 'andando') return '▶ em movimento';
  return null;
}

export default function Rastreamento() {
  const { pode } = useAuth();
  const toast = useToast();
  const frota = useCarregar(() => get('/rastreamento/frota'), []);
  const [agora, setAgora] = useState(Date.now());
  const [sel, setSel] = useState(null);
  const [dia, setDia] = useState(hojeISO());
  const [trajeto, setTrajeto] = useState(null);
  const [planejada, setPlanejada] = useState(null);
  const [enq, setEnq] = useState(0);
  const [colar, setColar] = useState(null);
  const [onde, setOnde] = useState(null); // nome do lugar da última posição do caminhão aberto
  const ondeRef = useRef(null);

  const carregarTrajeto = async (id, d, enquadrar) => {
    try {
      const t = await get('/rastreamento/trajeto' + qs({ veiculo_id: id, data: d }));
      setTrajeto({ id, dia: d, ...t });
      if (enquadrar) setEnq((x) => x + 1);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  // a tela atualiza sozinha a cada 20 s enquanto está aberta (as posições não avisam os outros aparelhos, para gastar menos)
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      frota.recarregar(true); setAgora(Date.now());
      if (sel && dia === hojeISO()) carregarTrajeto(sel, dia, false);
    }, 20000);
    return () => clearInterval(t);
  }, [sel, dia]); // eslint-disable-line react-hooks/exhaustive-deps
  useAtualizacao(() => { frota.recarregar(true); setAgora(Date.now()); }, /\/rastreamento\/|\/veiculos|\/rotas/);
  const primeira = !!frota.dados;
  useEffect(() => { if (primeira) setEnq((x) => x + 1); }, [primeira]);
  // aberto pela aba Localizar tags (Ver no mapa): já abre o caminhão pedido
  const [sp] = useSearchParams();
  const pedido = useRef(sp.get('veiculo'));
  useEffect(() => {
    if (!primeira || !pedido.current) return;
    const x = (frota.dados || []).find((c) => String(c.id) === pedido.current);
    pedido.current = null;
    if (x) abrirTrajeto(x);
  }, [primeira]); // eslint-disable-line react-hooks/exhaustive-deps

  const lista = frota.dados || [];
  const v = lista.find((x) => x.id === sel) || null;
  const abrirTrajeto = async (x) => {
    if (sel === x.id) { setSel(null); setTrajeto(null); setPlanejada(null); setEnq((n) => n + 1); return; }
    setSel(x.id); setPlanejada(null);
    await carregarTrajeto(x.id, dia, true);
    if (x.rota_hoje && dia === hojeISO()) { try { setPlanejada(await get(`/rotas/${x.rota_hoje}`)); setEnq((n) => n + 1); } catch { /* sem a rota planejada */ } }
  };
  const mudarDia = (d) => { setDia(d); if (sel) { setPlanejada(null); carregarTrajeto(sel, d, true); } };

  // onde o caminhão aberto está: rua e cidade da última posição (pergunta de novo só se ele andou mais de 300 m)
  useEffect(() => {
    if (!v || v.lat == null) { setOnde(null); ondeRef.current = null; return; }
    const ult = ondeRef.current;
    if (ult && ult.id === v.id && metros(ult, v) < 300) return;
    ondeRef.current = { id: v.id, lat: v.lat, lon: v.lon };
    let vivo = true;
    get('/geo/onde' + qs({ lat: v.lat, lon: v.lon })).then((r) => { if (vivo) setOnde(r?.texto || null); }).catch(() => { if (vivo) setOnde(null); });
    return () => { vivo = false; };
  }, [v?.id, v?.lat, v?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  // resumo do dia: km, tempo em movimento e paradas de 5 min ou mais (com o nome do cliente da rota, se for perto)
  const resumo = useMemo(() => {
    const p = trajeto?.pontos || [];
    const r = resumoDoTrajeto(p);
    const lugares = [
      ...(planejada?.resultado?.paradas || []).map((x) => ({ lat: x.lat, lon: x.lon, nome: `${x.ordem}. ${x.nome}` })),
      ...(planejada?.resultado?.origem ? [{ ...planejada.resultado.origem, nome: planejada.resultado.origem.nome || 'Fábrica' }] : []),
    ];
    const paradas = paradasDoTrajeto(p).map((q) => {
      const perto = lugares.map((l) => ({ l, d: metros(l, q) })).filter((x) => x.d <= 300).sort((a, b) => a.d - b.d)[0];
      return { ...q, nome: perto ? perto.l.nome : null };
    });
    return { ...r, paradas };
  }, [trajeto, planejada]);

  const marcadores = [
    ...lista.filter((x) => x.lat != null).map((x) => ({
      id: 'v' + x.id, lat: x.lat, lon: x.lon, tipo: 'caminhao', rotulo: x.placa, cor: CORES[frescor(x.registrado_em, agora)],
      titulo: `${x.placa}${x.motorista ? ' · ' + x.motorista : ''} · ${haQuanto(x.registrado_em, agora)}`, aoClicar: () => abrirTrajeto(x),
    })),
    ...(trajeto?.entregas || []).filter((e) => e.lat != null).map((e) => ({ id: 'e' + e.id, lat: e.lat, lon: e.lon, tipo: 'entregue', rotulo: e.parada ? String(e.parada) : '✓', titulo: `Entregue às ${fmtHora(e.em)}${e.cliente ? ' · ' + e.cliente : ''}` })),
    ...(planejada?.resultado?.paradas || []).filter((p) => !(trajeto?.entregas || []).some((e) => e.parada === p.ordem && e.lat != null))
      .map((p) => ({ id: 'pl' + p.ordem, lat: p.lat, lon: p.lon, tipo: 'ponto', rotulo: String(p.ordem), titulo: `${p.ordem}. ${p.nome} · previsto ${fmtHora(p.chegada)}` })),
  ];
  const linhas = [
    planejada?.resultado?.coordenadas && { pontos: planejada.resultado.coordenadas, cor: '#94a3b8', peso: 4, tracejada: true, contorno: false },
    trajeto?.pontos?.length > 1 && { pontos: trajeto.pontos.map((p) => [p.lat, p.lon]), cor: '#7c3aed', peso: 4 },
  ].filter(Boolean);

  // caminhão escolhido: o zoom mostra só ele, por onde passou e a rota planejada
  const focar = v ? [
    ...(v.lat != null ? [[v.lat, v.lon]] : []),
    ...(trajeto?.pontos || []).map((p) => [p.lat, p.lon]),
    ...(planejada?.resultado?.coordenadas || []),
  ] : null;
  const comPosicao = lista.filter((x) => x.lat != null).length;
  return (
    <div className="pagina rs-pagina">
      <Cabecalho icone="📡" titulo="Rastreamento" descricao="Onde está cada caminhão agora, por onde passou e quais entregas já foram confirmadas. Atualiza sozinho a cada 20 segundos." />
      <ErroBox erro={frota.erro} />
      <div className="rs-tela">
        <div className="rs-mapa">
          <Mapa marcadores={marcadores} linhas={linhas} enquadrar={enq} focar={focar} altura="min(68vh, 620px)" rotulo="Mapa da frota" zoomUmPonto={14} />
          <div className="rs-legenda pequeno">
            <span><i style={{ background: CORES.agora }} /> até 5 min</span><span><i style={{ background: CORES.recente }} /> até 1 hora</span><span><i style={{ background: CORES.velha }} /> mais antiga</span>
            {trajeto && <span><i className="rs-traco" /> por onde passou</span>}{planejada && <span><i className="rs-traco plan" /> rota planejada</span>}
          </div>
        </div>
        <div className="rs-lado">
          {frota.carregando && !frota.dados ? <Carregando /> : !lista.length ? (
            <Vazio icone="🚛" titulo="Nenhum caminhão cadastrado">Cadastre os caminhões em Rotas de entrega → Caminhões (placa, eixos, motorista).</Vazio>
          ) : (
            <>
              <div className="pequeno muted rs-resumo">{comPosicao} de {lista.length} caminhão(ões) com posição · atualizado {haQuanto(new Date(agora).toISOString())}</div>
              <ul className="rs-lista">
                {lista.map((x) => {
                  const f = frescor(x.registrado_em, agora);
                  return (
                    <li key={x.id} className={'rs-item' + (sel === x.id ? ' aberto' : '')}>
                      <button className="rs-item-topo" onClick={() => abrirTrajeto(x)} aria-expanded={sel === x.id}>
                        <span className="rs-bolinha" style={{ background: CORES[f] }} aria-hidden />
                        <span className="rs-item-txt">
                          <span><b>{x.placa}</b>{x.descricao && <span className="muted pequeno"> · {x.descricao}</span>}</span>
                          <span className="pequeno">{x.motorista || 'motorista não informado'}</span>
                          <span className="pequeno muted">{x.registrado_em ? `📍 ${haQuanto(x.registrado_em, agora)} · ${FONTES[x.fonte] || x.fonte}${x.velocidade_kmh != null && x.velocidade_kmh >= 1 ? ` · ${Math.round(x.velocidade_kmh)} km/h` : ''}` : 'sem posição ainda'}</span>
                          {situacaoTexto(x, agora) && <span className={'pequeno rs-situacao ' + x.situacao}>{situacaoTexto(x, agora)}</span>}
                          {(x.rota_hoje || x.entregas_hoje > 0) && <span className="pequeno">🗺️ {x.rota_hoje ? 'rota de hoje' : 'sem rota salva'} · {x.entregas_hoje} entrega(s) confirmada(s)</span>}
                        </span>
                      </button>
                      <div className="rs-item-botoes">
                        <button className="btn btn-leve btn-p" onClick={() => abrirTrajeto(x)}>{sel === x.id ? 'Fechar trajeto' : 'Trajeto do dia'}</button>
                        {x.link_rastreador && <a className="btn btn-leve btn-p" href={x.link_rastreador} target="_blank" rel="noopener noreferrer" title="Abre o localizador (ou a página do rastreador) deste caminhão">Rastreador ↗</a>}
                        <button className="btn btn-leve btn-p" onClick={() => setColar(x)} title="Colar o link do Google Maps ou a mensagem com a posição">Colar posição</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {v && trajeto && (
            <Cartao titulo={`🧭 ${v.placa}`} className="rs-trajeto">
              {onde && <p className="rs-onde">📍 Perto de: <b>{onde}</b></p>}
              <Campo rotulo="Dia"><input type="date" value={dia} max={hojeISO()} onChange={(e) => mudarDia(e.target.value)} /></Campo>
              {!trajeto.pontos.length ? <p className="pequeno muted">Nenhuma posição em {fmtDia(dia)}.</p> : (
                <div className="rs-resumo-dia">
                  <span>🕒 {fmtHora(trajeto.pontos[0].registrado_em)} a {fmtHora(trajeto.pontos[trajeto.pontos.length - 1].registrado_em)}</span>
                  <span>🛣️ cerca de {fmtKm(resumo.metros)} rodados</span>
                  <span>▶ {fmtDuracao(resumo.movimento_s)} em movimento</span>
                  <span className="muted">{trajeto.pontos.length} posição(ões)</span>
                </div>
              )}
              {resumo.paradas.length > 0 && (
                <div className="rs-paradas">
                  <b className="pequeno">Paradas de 5 min ou mais</b>
                  <ul>{resumo.paradas.map((q) => <li key={q.ini} className="pequeno"><span className="rs-paradas-hora">{fmtHora(q.ini)}–{fmtHora(q.fim)}</span> ({fmtDuracao((q.fim - q.ini) / 1000)}) · {q.nome || <span className="muted">fora dos clientes da rota</span>}</li>)}</ul>
                </div>
              )}
              {planejada && <p className="pequeno muted">Rota planejada: {planejada.titulo || `Nº ${planejada.id}`} · {planejada.resultado.paradas.length} parada(s) (linha tracejada)</p>}
              {trajeto.entregas.length > 0 && (
                <ul className="rs-entregas">
                  {trajeto.entregas.map((e) => <li key={e.id}><span className="chip verde">✓ {fmtHora(e.em)}</span> {e.cliente || `parada ${e.parada}`}{e.observacao && <span className="pequeno muted"> · {e.observacao}</span>}</li>)}
                </ul>
              )}
            </Cartao>
          )}
        </div>
      </div>
      <ComoChega pode={pode} />
      {colar && <ColarPosicao v={colar} onFechar={(ok) => { setColar(null); if (ok) { frota.recarregar(true); setAgora(Date.now()); setEnq((n) => n + 1); } }} />}
    </div>
  );
}

/** Como a posição de cada caminhão chega ao sistema (e o endereço para o app/rastreador, só para a gestão) */
function ComoChega({ pode }) {
  const toast = useToast();
  const dialog = useDialog();
  const gestao = pode('cadastros');
  const con = useCarregar(() => (gestao ? get('/rastreamento/conexao') : Promise.resolve(null)), [gestao]);
  const url = con.dados?.chave ? `${window.location.origin}/api/rastreamento/entrada/${con.dados.chave}` : '';
  const copiar = async () => {
    try { await navigator.clipboard.writeText(url); toast('Endereço copiado'); }
    catch { toast('Não deu para copiar sozinho: selecione o endereço e copie.', 'ALERTA'); }
  };
  const trocar = async () => {
    const ok = await dialog({ titulo: 'Trocar a chave?', mensagem: 'O endereço muda: todos os celulares com o app Traccar Client e os rastreadores configurados param de enviar até receberem o endereço novo.', confirmar: 'Trocar chave', cancelar: 'Voltar', tom: 'erro' });
    if (!ok) return;
    try { await post('/rastreamento/conexao/trocar'); toast('Chave trocada. Configure o endereço novo nos aparelhos.'); con.recarregar(true); } catch (e) { toast(e.message, 'ERRO'); }
  };
  return (
    <Ajuda id="rastreamento-como" titulo="Como a posição dos caminhões chega aqui" abertaPadrao>
      <div className="rs-como">
        <div>
          <h3>📱 1. Celular do motorista — tela Minha viagem</h3>
          <p className="pequeno">O motorista entra no sistema pelo celular (perfil Motorista), escolhe o caminhão e toca em <b>Iniciar viagem</b>. A posição chega a cada minuto enquanto a tela estiver aberta, e ele confirma cada entrega.</p>
        </div>
        <div>
          <h3>🛰️ 2. App grátis Traccar Client — funciona com a tela desligada</h3>
          <ol className="pequeno rt-passos">
            <li>Instale o app <b>Traccar Client</b> (Play Store ou App Store) no celular do motorista.</li>
            <li>Em <b>Identificador do dispositivo</b> (Device identifier), coloque a <b>placa</b> do caminhão, ex.: ABC1D23.</li>
            <li>Em <b>URL do servidor</b> (Server URL), cole o endereço abaixo. Frequência: 60 segundos.</li>
            <li>Ligue o serviço. Pronto: a posição chega sozinha, mesmo com o celular no bolso.</li>
          </ol>
        </div>
        <div>
          <h3>🏷️ 3. Tag no localizador do Google</h3>
          <p className="pequeno">A posição da tag fica só no app do Google, e o Google <b>não deixa outros sistemas lerem</b> — por isso ela não chega sozinha aqui.
            Cadastre no caminhão o link <b>https://www.google.com/android/find</b> (Rotas de entrega → Caminhões): <b>Rastreador ↗</b> abre o localizador e <b>Colar posição</b> põe o caminhão no mapa com o link do Google Maps.
            A tag só se atualiza quando um celular Android passa perto (na estrada pode demorar); para acompanhar a viagem, use o celular do motorista (1 ou 2).</p>
          <p className="pequeno muted">Rastreador com chip e plataforma própria: se ela puder enviar as posições para outro sistema (“webhook” ou “API de envio”), use o endereço abaixo, com a placa como identificação.</p>
        </div>
        {gestao ? (
          <div className="rs-endereco">
            <b>Endereço para o app e o rastreador</b>
            {con.carregando && !con.dados ? <Carregando /> : url && (
              <>
                <code className="rs-url">{url}</code>
                <div className="linha-botoes">
                  <button className="btn btn-primario btn-p" onClick={copiar}>Copiar endereço</button>
                  <button className="btn btn-leve btn-p" onClick={trocar}>Trocar chave</button>
                </div>
                <p className="pequeno muted">Guarde como senha: quem tem o endereço consegue mandar posições. Formatos aceitos: app Traccar Client (OsmAnd ou JSON), JSON com placa, lat, lon, data_hora e velocidade, ou texto com o link do Google Maps.</p>
              </>
            )}
          </div>
        ) : <p className="pequeno muted">A gestão vê aqui o endereço para configurar o app e o rastreador.</p>}
      </div>
    </Ajuda>
  );
}
