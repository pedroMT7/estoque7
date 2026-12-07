// Minha viagem — celular do motorista: rota do dia, navegação dentro do app (com voz; ou Google Maps / Waze), confirmar entregas
// e enviar a localização. A localização só é enviada com a viagem iniciada e esta tela aberta (um site não consegue rastrear com a
// tela desligada; para isso existe o app grátis Traccar Client). Sem internet, posições e entregas ficam guardadas e vão quando a
// conexão voltar.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, post, qs, semConexao } from '../api.js';
import { Cabecalho, Campo, Cartao, Carregando, Vazio, useCarregar, useToast } from '../components/ui.jsx';
import Mapa from '../components/Mapa.jsx';
import Navegacao, { falar, vozLigada } from '../components/Navegacao.jsx';
import { fmtDia, hojeISO } from '../util.js';
import { fmtDuracao, fmtHora, fmtKm, guardar, lembrar, metros } from '../rotas-util.js';
import '../estilo-rotas.css';

const FILA_POS = 'vjoy_fila_posicoes', FILA_ENT = 'vjoy_fila_entregas', ROTA_GUARDADA = 'vjoy_minha_rota', VEICULO = 'vjoy_meu_caminhao', LIGADA = 'vjoy_viagem_ligada';
const ENVIO_MS = 60000, ENVIO_METROS = 150, MAX_FILA = 3000;
const CHEGOU_M = 150; // perto assim da próxima entrega (com GPS bom): sugere tocar em "Entreguei"
const lerFila = (k) => { const f = lembrar(k, []); return Array.isArray(f) ? f : []; };
const avisarFilas = () => { try { window.dispatchEvent(new Event('vjoy-filas')); } catch { /* sem janela */ } };
const noGoogleMaps = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}&travelmode=driving`;
const waze = (p) => `https://waze.com/ul?ll=${p.lat},${p.lon}&navigate=yes`;

/** Envia o que está guardado no aparelho (posições e entregas). Um envio por vez; o que chegar durante um envio vai logo depois. */
let enviando = null, deNovo = false;
async function enviarUmaVez() {
  let enviadas = 0;
  let fila = lerFila(FILA_POS);
  while (fila.length) {
    const vid = fila[0].veiculo_id;
    const lote = fila.filter((p) => p.veiculo_id === vid).slice(0, 500);
    try {
      await post('/rastreamento/posicoes', { veiculo_id: vid, posicoes: lote.map(({ veiculo_id, ...p }) => p) });
    } catch (e) {
      if (semConexao(e)) return enviadas; // sem internet: tenta depois
      // caminhão apagado ou outro problema: descarta este lote para não travar a fila
    }
    fila = lerFila(FILA_POS).filter((p) => !lote.some((l) => l.em === p.em && l.veiculo_id === p.veiculo_id));
    guardar(FILA_POS, fila); avisarFilas();
    enviadas += lote.length;
  }
  for (const e of lerFila(FILA_ENT)) {
    try { await post('/rastreamento/entregas', e); } catch (err) { if (semConexao(err)) return enviadas; }
    guardar(FILA_ENT, lerFila(FILA_ENT).filter((x) => !(x.rota_id === e.rota_id && x.parada === e.parada))); avisarFilas();
  }
  return enviadas;
}
async function enviarFilas() {
  if (enviando) { deNovo = true; return enviando; }
  enviando = (async () => {
    let total = 0;
    try { do { deNovo = false; total += await enviarUmaVez(); } while (deNovo); } finally { enviando = null; }
    return total;
  })();
  return enviando;
}

export default function Motorista() {
  const toast = useToast();
  const veiculos = useCarregar(() => get('/veiculos'), []);
  const [veiculoId, setVeiculoId] = useState(() => lembrar(VEICULO, ''));
  const [rota, setRota] = useState(null);
  const [carregandoRota, setCarregandoRota] = useState(false);
  const [semRede, setSemRede] = useState(false);
  const [entregas, setEntregas] = useState([]);
  const [enq, setEnq] = useState(0);
  const viagem = useViagem(veiculoId);
  const [, setMudouFila] = useState(0); // a fila guardada no celular mudou: redesenha os avisos
  useEffect(() => { const h = () => setMudouFila((n) => n + 1); window.addEventListener('vjoy-filas', h); return () => window.removeEventListener('vjoy-filas', h); }, []);
  const veiculo = (veiculos.dados || []).find((v) => String(v.id) === String(veiculoId)) || null;

  const carregarRota = useCallback(async (silencioso) => {
    if (!veiculoId) { setRota(null); return; }
    if (!silencioso) setCarregandoRota(true);
    try {
      const r = (await get('/rotas/hoje' + qs({ veiculo_id: veiculoId, data: hojeISO() }))).rota;
      setRota(r); setSemRede(false);
      setEntregas((r?.entregas || []).map((e) => ({ parada: e.parada, em: e.em })));
      guardar(ROTA_GUARDADA, r ? { veiculo_id: String(veiculoId), dia: hojeISO(), rota: r } : undefined);
      if (!silencioso) setEnq((x) => x + 1);
    } catch (e) {
      // sem internet: usa a rota guardada no aparelho (se for de hoje e deste caminhão)
      const g = lembrar(ROTA_GUARDADA, null);
      if (semConexao(e) && g && g.veiculo_id === String(veiculoId) && g.dia === hojeISO()) { setRota(g.rota); setSemRede(true); setEntregas((g.rota.entregas || []).map((x) => ({ parada: x.parada, em: x.em }))); setEnq((x) => x + 1); }
      else if (!silencioso) toast(e.message, 'ERRO');
    } finally { setCarregandoRota(false); }
  }, [veiculoId, toast]);
  useEffect(() => { carregarRota(false); }, [carregarRota]);
  // a rota pode ser salva ou trocada pelo escritório durante o dia
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') carregarRota(true); }, 120000);
    return () => clearInterval(t);
  }, [carregarRota]);

  const [navegando, setNavegando] = useState(false);
  const escolher = (id) => { setVeiculoId(id); guardar(VEICULO, id); setNavegando(false); if (viagem.ligada) viagem.desligar(); };
  const pendentes = lerFila(FILA_ENT).filter((e) => rota && e.rota_id === rota.id);
  const feita = (ordem) => entregas.find((e) => e.parada === ordem) || pendentes.find((e) => e.parada === ordem);
  const chaveFeitas = [...entregas.map((e) => e.parada), ...pendentes.map((e) => e.parada)].sort((a, b) => a - b).join(',');
  const feitas = useMemo(() => new Set(chaveFeitas ? chaveFeitas.split(',').map(Number) : []), [chaveFeitas]);
  // navegação dentro do app: liga a viagem (a posição vai para o escritório) e a voz (no toque, como o iPhone exige)
  const navegar = () => {
    if (!viagem.ligada) viagem.ligar();
    if (vozLigada()) falar('Navegação iniciada.');
    setNavegando(true);
  };
  const entregar = async (p) => {
    if (feita(p.ordem)) return;
    const pos = viagem.ultima;
    const item = { rota_id: rota.id, parada: p.ordem, em: new Date().toISOString(), ...(pos && Date.now() - new Date(pos.em).getTime() < 5 * 60000 ? { lat: pos.lat, lon: pos.lon } : {}) };
    setEntregas((xs) => [...xs, { parada: p.ordem, em: item.em }]);
    try {
      await post('/rastreamento/entregas', item);
      toast(`Entrega ${p.ordem} confirmada: ${p.nome}`);
    } catch (e) {
      if (semConexao(e)) {
        guardar(FILA_ENT, [...lerFila(FILA_ENT), item]); avisarFilas();
        toast('Sem internet: a entrega ficou guardada e vai sozinha quando a conexão voltar.', 'ALERTA');
      } else { setEntregas((xs) => xs.filter((x) => x.parada !== p.ordem)); toast(e.message, 'ERRO'); }
    }
  };

  const res = rota?.resultado;
  const proxima = res?.paradas.find((p) => !feita(p.ordem));
  const nFeitas = res ? res.paradas.filter((p) => feita(p.ordem)).length : 0;
  // distância até a próxima entrega (em linha reta, pela última posição do GPS) e aviso de chegada
  const gpsBom = viagem.ultima && (viagem.ultima.precisao_m == null || viagem.ultima.precisao_m <= 100) && Date.now() - new Date(viagem.ultima.em).getTime() < 3 * 60000;
  const ateProxima = proxima && gpsBom ? metros(viagem.ultima, proxima) : null;
  const chegou = ateProxima != null && ateProxima <= CHEGOU_M;
  const avisouChegada = useRef(null);
  useEffect(() => {
    if (!chegou || avisouChegada.current === `${rota?.id}:${proxima?.ordem}`) return;
    avisouChegada.current = `${rota?.id}:${proxima?.ordem}`;
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* sem vibração */ }
  }, [chegou, rota?.id, proxima?.ordem]);
  const marcadores = [
    res?.origem && { id: 'origem', lat: res.origem.lat, lon: res.origem.lon, tipo: 'origem', rotulo: '🏭', titulo: res.origem.nome },
    ...(res?.paradas || []).map((p) => ({ id: 'p' + p.ordem, lat: p.lat, lon: p.lon, tipo: feita(p.ordem) ? 'entregue' : 'num', rotulo: String(p.ordem), titulo: `${p.ordem}. ${p.nome}` })),
    viagem.ultima && { id: 'eu', lat: viagem.ultima.lat, lon: viagem.ultima.lon, tipo: 'caminhao', rotulo: 'Você', cor: '#16a34a', titulo: `Você · ${fmtHora(viagem.ultima.em)}` },
  ].filter(Boolean);

  return (
    <div className="pagina mt-pagina">
      <Cabecalho icone="📍" titulo="Minha viagem" descricao="A rota do dia, o caminho até cada cliente e a confirmação das entregas." />

      <Cartao className="mt-caminhao">
        <Campo rotulo="Caminhão">
          <select value={veiculoId} onChange={(e) => escolher(e.target.value)} aria-label="Caminhão">
            <option value="">— escolha o seu caminhão —</option>
            {(veiculos.dados || []).map((v) => <option key={v.id} value={v.id}>{v.placa}{v.descricao ? ' · ' + v.descricao : ''}{v.motorista ? ' · ' + v.motorista : ''}</option>)}
          </select>
        </Campo>
        {veiculos.dados && !veiculos.dados.length && <p className="pequeno muted">Nenhum caminhão cadastrado. Peça para o escritório cadastrar em Rotas de entrega → Caminhões.</p>}
      </Cartao>

      {veiculoId && (
        <Cartao className={'mt-viagem' + (viagem.ligada ? ' ligada' : '')}>
          {!viagem.ligada ? (
            <>
              <button className="btn btn-primario btn-bloco mt-botao" onClick={viagem.ligar}>▶ Iniciar viagem</button>
              <p className="pequeno muted">Envia a sua localização para o escritório enquanto esta tela estiver aberta. Ao terminar, toque em Encerrar.</p>
            </>
          ) : (
            <>
              <div className="mt-status"><span className="mt-pulso" aria-hidden /> <b>Viagem em andamento</b> {veiculo && <span className="muted">· {veiculo.placa}</span>}</div>
              <div className="pequeno">{viagem.ultima ? <>Localização às {fmtHora(viagem.ultima.em)}{viagem.ultima.precisao_m != null && <> · precisão {Math.round(viagem.ultima.precisao_m)} m</>}</> : 'Procurando o sinal do GPS…'}
                {viagem.enviadaEm && <> · enviada às {fmtHora(viagem.enviadaEm)}</>}</div>
              {viagem.fila > 0 && <div className="pequeno txt-alerta">{viagem.fila} posição(ões) guardada(s) no celular — vão quando a internet voltar.</div>}
              {viagem.erro && <div className="rt-aviso alerta">{viagem.erro}</div>}
              {!viagem.telaPresa && <div className="pequeno muted">Deixe esta tela aberta: se o celular apagar a tela, a localização para de ir.</div>}
              <button className="btn btn-leve btn-bloco mt-botao" onClick={viagem.desligar}>■ Encerrar viagem</button>
            </>
          )}
        </Cartao>
      )}

      {veiculoId && (carregandoRota && !rota ? <Carregando texto="Buscando a rota de hoje…" /> : !rota ? (
        <Vazio icone="🗺️" titulo="Nenhuma rota para hoje" acao={<button className="btn btn-leve" onClick={() => carregarRota(false)}>Procurar de novo</button>}>
          O escritório monta e salva a rota em Rotas de entrega. Quando salvar para este caminhão, ela aparece aqui.
        </Vazio>
      ) : (
        <>
          {semRede && <div className="rt-aviso alerta">Sem internet: mostrando a rota guardada no celular.</div>}
          <Cartao titulo={`🗺️ ${rota.titulo || 'Rota de hoje'}`} descricao={`${fmtDia(rota.data)} · saída às ${fmtHora(res.saida)} · ${fmtKm(res.distancia_m)} · ${fmtDuracao(res.duracao_total_s)} no total`}>
            <div className="mt-progresso"><b>{nFeitas} de {res.paradas.length}</b> entrega(s) feita(s){proxima ? <> · próxima: <b>{proxima.nome}</b></> : res.paradas.length ? ' · todas feitas ✓' : ''}</div>
            {(proxima || res.volta) && (
              <div className="mt-navegar">
                <button className="btn btn-primario btn-bloco mt-botao" onClick={navegar}>🧭 Navegar no app{proxima ? ` até ${proxima.nome}` : ' — volta para a fábrica'}</button>
                <p className="pequeno muted">O caminho com as curvas e a voz, sem sair do sistema. Recalcula sozinho se você sair da rota.</p>
              </div>
            )}
            <Mapa marcadores={marcadores} linhas={[{ pontos: res.coordenadas, cor: '#1565a8' }]} enquadrar={enq} altura={300} rotulo="Mapa da rota de hoje" />
            <div className="linha-botoes mt-links">
              {res.links.google.map((l, i) => <a key={i} className="btn btn-leve" href={l} target="_blank" rel="noopener noreferrer">Rota completa no Google Maps{res.links.google.length > 1 ? ` (parte ${i + 1})` : ''}</a>)}
            </div>
          </Cartao>
          <ol className="mt-paradas">
            {res.paradas.map((p) => {
              const f = feita(p.ordem);
              return (
                <li key={p.ordem} className={(f ? 'feita' : '') + (proxima?.ordem === p.ordem ? ' proxima' : '') + (proxima?.ordem === p.ordem && chegou ? ' chegou' : '')}>
                  <div className="mt-parada-cabeca">
                    <span className="rt-num">{p.ordem}</span>
                    <div className="mt-parada-txt">
                      <b>{p.nome}</b>
                      {p.endereco && <span className="pequeno muted">{p.endereco}</span>}
                      <span className="pequeno">{f ? <span className="chip verde">✓ entregue às {fmtHora(f.em)}{pendentes.some((x) => x.parada === p.ordem) ? ' (guardada no celular)' : ''}</span> : <>previsto às <b>{fmtHora(p.chegada)}</b>{proxima?.ordem === p.ordem && ateProxima != null && !chegou && <> · a cerca de <b>{fmtKm(ateProxima)}</b> em linha reta</>}</>}</span>
                    </div>
                  </div>
                  {!f && proxima?.ordem === p.ordem && chegou && (
                    <div className="mt-chegou" role="status">📍 Você chegou em <b>{p.nome}</b>. Quando terminar a descarga, toque em <b>Entreguei</b>.</div>
                  )}
                  {!f && (
                    <div className="mt-parada-botoes">
                      <a className="btn btn-leve" href={noGoogleMaps(p)} target="_blank" rel="noopener noreferrer">Google Maps ↗</a>
                      <a className="btn btn-leve" href={waze(p)} target="_blank" rel="noopener noreferrer">Waze ↗</a>
                      <button className="btn btn-sucesso" onClick={() => entregar(p)}>✓ Entreguei</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {res.volta && <p className="pequeno muted mt-volta">🏭 Volta para {res.origem.nome} — previsto às {fmtHora(res.volta.chegada)}</p>}
        </>
      ))}
      <p className="pequeno muted mt-privacidade">🔒 A localização só é enviada com a viagem iniciada. Para enviar com a tela desligada, o escritório pode configurar o app grátis Traccar Client no seu celular.</p>
      {navegando && rota && res && (
        <Navegacao rota={rota} feitas={feitas} inicial={viagem.ultima}
          aoEntregar={(ordem) => { const p = res.paradas.find((x) => x.ordem === ordem); if (p) entregar(p); }}
          aoSair={() => setNavegando(false)} />
      )}
    </div>
  );
}

/** GPS do celular durante a viagem: manda a posição a cada minuto (ou a cada 150 m), guarda sem internet e mantém a tela acesa */
function useViagem(veiculoId) {
  const [ligada, setLigada] = useState(false);
  const [ultima, setUltima] = useState(null);
  const [enviadaEm, setEnviadaEm] = useState(null);
  const [fila, setFila] = useState(() => lerFila(FILA_POS).length);
  const [erro, setErro] = useState(null);
  const [telaPresa, setTelaPresa] = useState(false);
  const relogio = useRef(null), trava = useRef(null), ultimoEnvio = useRef({ t: 0, lat: null, lon: null }), vidRef = useRef(veiculoId);
  vidRef.current = veiculoId;

  const enviar = useCallback(async () => {
    const n = await enviarFilas();
    const resta = lerFila(FILA_POS).length;
    setFila(resta);
    if (n && !resta) setEnviadaEm(new Date().toISOString());
  }, []);
  const prenderTela = async () => {
    try { trava.current = await navigator.wakeLock?.request('screen'); setTelaPresa(!!trava.current); trava.current?.addEventListener?.('release', () => setTelaPresa(false)); }
    catch { setTelaPresa(false); }
  };
  const aoPosicao = useCallback((pos) => {
    const c = pos.coords;
    const p = { lat: c.latitude, lon: c.longitude, precisao_m: c.accuracy ?? null, velocidade_kmh: c.speed != null && c.speed >= 0 ? c.speed * 3.6 : null, em: new Date(pos.timestamp || Date.now()).toISOString() };
    setUltima(p); setErro(null);
    if (p.precisao_m != null && p.precisao_m > 1500) return; // posição muito imprecisa (sem GPS): espera a próxima
    const u = ultimoEnvio.current;
    const andou = u.lat == null ? Infinity : metros(u, p);
    if (Date.now() - u.t < ENVIO_MS && andou < ENVIO_METROS) return;
    ultimoEnvio.current = { t: Date.now(), lat: p.lat, lon: p.lon };
    const f = [...lerFila(FILA_POS), { veiculo_id: Number(vidRef.current), ...p }].slice(-MAX_FILA);
    guardar(FILA_POS, f); setFila(f.length); avisarFilas();
    enviar();
  }, [enviar]);
  const aoErro = useCallback((e) => {
    setErro(e.code === 1 ? 'O celular não deixou o sistema usar a localização. Nas configurações do navegador, permita a localização para este site e toque em Iniciar de novo.'
      : e.code === 2 ? 'Sem sinal de GPS agora. Continua tentando…' : 'O GPS está demorando para responder. Continua tentando…');
  }, []);
  const ligar = useCallback(async () => {
    if (!navigator.geolocation) { setErro('Este celular não informa a localização para o navegador.'); return; }
    if (relogio.current != null) navigator.geolocation.clearWatch(relogio.current);
    ultimoEnvio.current = { t: 0, lat: null, lon: null };
    relogio.current = navigator.geolocation.watchPosition(aoPosicao, aoErro, { enableHighAccuracy: true, maximumAge: 15000, timeout: 60000 });
    setLigada(true); guardar(LIGADA, true);
    await prenderTela();
  }, [aoPosicao, aoErro]);
  const desligar = useCallback(() => {
    if (relogio.current != null) navigator.geolocation.clearWatch(relogio.current);
    relogio.current = null;
    try { trava.current?.release?.(); } catch { /* já solta */ }
    trava.current = null;
    setLigada(false); setTelaPresa(false); guardar(LIGADA, false);
    enviar();
  }, [enviar]);

  // reabriu o app com a viagem em andamento: continua
  useEffect(() => { if (veiculoId && lembrar(LIGADA, false) && !ligada) ligar(); }, [veiculoId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const voltou = () => { if (document.visibilityState === 'visible') { if (ligada) prenderTela(); enviar(); } };
    document.addEventListener('visibilitychange', voltou);
    window.addEventListener('online', enviar);
    const t = setInterval(enviar, 30000);
    enviar();
    return () => { document.removeEventListener('visibilitychange', voltou); window.removeEventListener('online', enviar); clearInterval(t); };
  }, [ligada, enviar]);
  // sair da tela desliga o GPS (a viagem continua marcada e volta ao abrir Minha viagem de novo)
  useEffect(() => () => {
    if (relogio.current != null) navigator.geolocation?.clearWatch(relogio.current);
    try { trava.current?.release?.(); } catch { /* já solta */ }
  }, []);

  return { ligada, ultima, enviadaEm, fila, erro, telaPresa, ligar, desligar };
}
