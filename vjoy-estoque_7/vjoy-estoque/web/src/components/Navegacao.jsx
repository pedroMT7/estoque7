// Navegação dentro do app (Minha viagem; pedido de 23/11/2026): mapa seguindo o caminhão, próxima manobra com voz em português,
// km e tempo até o cliente, recálculo quando sai da rota e a chegada em cada cliente com o botão Entreguei.
// O caminho vem do servidor (POST /rotas/:id/navegacao, serviços grátis OSRM ou OpenRouteService); a conta de onde o caminhão
// está e o que falar é feita no celular (navegacao.js), então continua funcionando sem internet com o caminho já baixado.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { post, semConexao } from '../api.js';
import { fmtDuracao, fmtHora, guardar, lembrar } from '../rotas-util.js';
import {
  anguloDaSeta, distancia, falaAgora, fmtDistancia, foraDaRota, localizar, minuscula, oQueFalar, preparar, rumo, situacao, textoDaManobra, zoomPara,
} from '../navegacao.js';

export const VOZ_LIGADA = 'vjoy_nav_voz';
const RECALCULO_MIN_MS = 15000; // no máximo um recálculo automático a cada 15 s
const ICONE_EU = L.divIcon({
  className: 'nv-eu-caixa', iconSize: [40, 40], iconAnchor: [20, 20],
  html: '<span class="nv-eu"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3 L34 36 L20 28 L6 36 Z"/></svg></span>',
});

/** Fala em português com a voz do próprio celular (grátis; funciona sem internet quando a voz está instalada) */
export function falar(texto) {
  try {
    const s = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!s || typeof window.SpeechSynthesisUtterance === 'undefined') return;
    const u = new window.SpeechSynthesisUtterance(texto);
    u.lang = 'pt-BR';
    const vozes = s.getVoices?.() || [];
    const voz = vozes.find((v) => /^pt[-_]BR/i.test(v.lang)) || vozes.find((v) => /^pt/i.test(v.lang));
    if (voz) u.voice = voz;
    s.cancel?.();
    s.speak(u);
  } catch { /* aparelho sem voz */ }
}
export const vozLigada = () => lembrar(VOZ_LIGADA, true) !== false;

function Seta({ passo }) {
  if (!passo) return <span className="nv-seta-ic" aria-hidden="true">↑</span>;
  if (passo.tipo === 'chegada') return <span className="nv-seta-ic" aria-hidden="true">🏁</span>;
  if (passo.tipo === 'rotatoria') return <span className="nv-seta-ic nv-rot" aria-hidden="true">↻{passo.saida ? <small>{passo.saida}</small> : null}</span>;
  return (
    <svg className="nv-seta" viewBox="0 0 48 48" aria-hidden="true" style={{ transform: `rotate(${anguloDaSeta(passo)}deg)` }}>
      <path d="M24 3 L40 21 H30 V45 H18 V21 H8 Z" fill="currentColor" />
    </svg>
  );
}

export default function Navegacao({ rota, feitas, aoEntregar, aoSair, inicial = null }) {
  const [nav, setNav] = useState(null);
  const [estado, setEstado] = useState('gps'); // gps → calculando → navegando (↔ recalculando) | erro
  const [erro, setErro] = useState(null);
  const [semRede, setSemRede] = useState(false);
  const [pos, setPos] = useState(null);
  const [local, setLocal] = useState(null);
  const [voz, setVoz] = useState(vozLigada);
  const [seguir, setSeguir] = useState(true);
  const caixa = useRef(null), mapa = useRef(null), camada = useRef(null), eu = useRef(null);
  const navRef = useRef(null), dica = useRef(null) /* metros andados na posição anterior */, ditas = useRef(new Set()), fora = useRef({ n: 0, desde: 0 });
  const ultimoCalculo = useRef(0), calculando = useRef(false), tentouInicio = useRef(false), anterior = useRef(null), velocidade = useRef(0);
  const vozRef = useRef(voz); vozRef.current = voz;
  const seguirRef = useRef(seguir); seguirRef.current = seguir;
  const feitasRef = useRef(feitas); feitasRef.current = feitas;
  const dizer = useCallback((t) => { if (vozRef.current) falar(t); }, []);

  /** Caminho da posição atual até as entregas que faltam (e a volta) */
  const calcular = useCallback(async (p, motivo) => {
    if (calculando.current || !p) return;
    calculando.current = true;
    ultimoCalculo.current = Date.now();
    setEstado(motivo === 'inicio' ? 'calculando' : 'recalculando');
    if (motivo === 'fora') dizer('Recalculando a rota.');
    try {
      const r = await post(`/rotas/${rota.id}/navegacao`, { lat: p.lat, lon: p.lon, feitas: [...feitasRef.current] });
      const n = preparar(r);
      const l = localizar(n, p, null);
      navRef.current = n;
      ditas.current = new Set();
      fora.current = { n: 0, desde: 0 };
      dica.current = l?.s ?? null;
      setNav(n); setLocal(l); setErro(null); setSemRede(false); setEstado('navegando');
    } catch (e) {
      if (semConexao(e)) setSemRede(true); else setErro(e.message);
      setEstado(navRef.current ? 'navegando' : 'erro');
    } finally { calculando.current = false; }
  }, [rota.id, dizer]);

  // GPS do celular: posição a cada segundo, com a velocidade (do GPS ou pela distância desde a posição anterior).
  // Para começar na hora: a última posição do Minha viagem (até 2 min) e a posição que o celular já tiver guardada (até 1 min).
  useEffect(() => {
    if (!navigator.geolocation) { setErro('Este celular não informa a localização para o navegador.'); setEstado('erro'); return undefined; }
    const ini = inicial && Date.now() - new Date(inicial.em).getTime() < 120000 ? inicial : null;
    if (ini) setPos((x) => x || { lat: ini.lat, lon: ini.lon, precisao: ini.precisao_m ?? null, rumo: null, vel: null, t: new Date(ini.em).getTime() });
    navigator.geolocation.getCurrentPosition((g) => setPos((x) => x || { lat: g.coords.latitude, lon: g.coords.longitude, precisao: g.coords.accuracy ?? null, rumo: null, vel: null, t: g.timestamp || Date.now() }),
      () => { /* o acompanhamento abaixo continua tentando */ }, { enableHighAccuracy: true, maximumAge: 60000, timeout: 10000 });
    const id = navigator.geolocation.watchPosition((g) => {
      const c = g.coords;
      const p = {
        lat: c.latitude, lon: c.longitude, precisao: c.accuracy ?? null, rumo: Number.isFinite(c.heading) ? c.heading : null,
        vel: Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null, t: g.timestamp || Date.now(),
      };
      const a = anterior.current;
      if (p.vel == null && a) { const dt = (p.t - a.t) / 1000; if (dt >= 0.5) p.vel = Math.min(40, distancia([a.lat, a.lon], [p.lat, p.lon]) / dt); }
      if (p.vel != null) velocidade.current = velocidade.current ? velocidade.current * 0.6 + p.vel * 0.4 : p.vel;
      anterior.current = p;
      setPos(p);
    }, (e) => {
      if (e.code === 1) { setErro('O celular não deixou o sistema usar a localização. Nas configurações do navegador, permita a localização para este site.'); setEstado((x) => (x === 'gps' ? 'erro' : x)); }
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
    return () => navigator.geolocation.clearWatch(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // cada posição: onde está na rota; fora do caminho por 3 posições seguidas (5 s ou mais) → recalcula
  useEffect(() => {
    if (!pos) return;
    const n = navRef.current;
    if (!n) { // ainda sem caminho: pede agora e, se falhar (sem internet…), tenta de novo a cada 30 s
      if (!calculando.current && (!tentouInicio.current || Date.now() - ultimoCalculo.current > 30000)) { tentouInicio.current = true; calcular(pos, 'inicio'); }
      return;
    }
    const l = localizar(n, pos, dica.current);
    if (!l) return;
    dica.current = l.s;
    setLocal(l);
    const gpsRuim = pos.precisao != null && pos.precisao > 100;
    if (!gpsRuim && foraDaRota(l, pos.precisao)) { if (!fora.current.n) fora.current.desde = Date.now(); fora.current.n += 1; }
    else fora.current = { n: 0, desde: 0 };
    if (fora.current.n >= 3 && Date.now() - fora.current.desde >= 5000 && Date.now() - ultimoCalculo.current > RECALCULO_MIN_MS) calcular(pos, 'fora');
  }, [pos, calcular]);

  const sit = useMemo(() => (nav && local ? situacao(nav, local.s, feitas, pos) : null), [nav, local, feitas, pos]);
  const chaveDestino = !sit ? null : sit.terminou ? 'fim' : `${sit.destino.tipo}:${sit.destino.ordem ?? ''}`;

  // voz: cada manobra de longe, perto e na hora; chegada no cliente (vibra uma vez)
  useEffect(() => {
    if (!sit || sit.terminou || estado !== 'navegando') return;
    if (sit.chegou) {
      if (!ditas.current.has(`vibrou:${chaveDestino}`)) { ditas.current.add(`vibrou:${chaveDestino}`); try { navigator.vibrate?.([200, 100, 200]); } catch { /* sem vibração */ } }
      if (!ditas.current.has(`chegou:${chaveDestino}`)) { ditas.current.add(`chegou:${chaveDestino}`); dizer(falaAgora({ tipo: 'chegada' }, sit.destino)); }
      return;
    }
    const f = oQueFalar({ passo: sit.prox, ate: sit.ate, destino: sit.destino, velocidade: velocidade.current, ditas: ditas.current, depois: sit.depois });
    if (!f) return;
    ditas.current.add(f.chave);
    if (sit.prox?.tipo === 'chegada' && f.chave.endsWith(':agora')) ditas.current.add(`chegou:${chaveDestino}`);
    dizer(f.texto);
  }, [sit, estado, chaveDestino, dizer]);

  // entrega confirmada: avisa o próximo destino; se confirmou antes de chegar ao lugar, calcula de novo a partir daqui
  const destinoAntes = useRef(null);
  useEffect(() => {
    if (!chaveDestino) return;
    const antes = destinoAntes.current;
    destinoAntes.current = chaveDestino;
    if (!antes || antes === chaveDestino || !antes.startsWith('parada:')) return;
    const ordemAntes = Number(antes.split(':')[1]);
    if (!feitas.has(ordemAntes)) return; // mudou por um recálculo, não por entrega
    if (sit?.terminou) { dizer('Entrega confirmada. Todas as entregas foram feitas.'); return; }
    if (sit?.destino) dizer(`Entrega confirmada. Próximo destino: ${sit.destino.nome}.`);
    const d = navRef.current?.destinos.find((x) => x.tipo === 'parada' && x.ordem === ordemAntes);
    if (d && local && local.s < d.s - 150 && pos) calcular(pos, 'entrega');
  }, [chaveDestino]); // eslint-disable-line react-hooks/exhaustive-deps

  // mapa (Leaflet + OpenStreetMap)
  useEffect(() => {
    const o = rota.resultado?.origem;
    const m = L.map(caixa.current, { zoomControl: false, attributionControl: true });
    m.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(m);
    m.setView(o ? [o.lat, o.lon] : [-14.2, -51.9], o ? 14 : 4);
    camada.current = L.layerGroup().addTo(m);
    m.on('dragstart', () => setSeguir(false));
    mapa.current = m;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => m.invalidateSize()) : null;
    ro?.observe(caixa.current);
    document.body.classList.add('nv-aberta');
    return () => { ro?.disconnect(); m.remove(); mapa.current = null; eu.current = null; document.body.classList.remove('nv-aberta'); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // caminho e destinos no mapa
  const chaveFeitas = [...feitas].sort((a, b) => a - b).join(',');
  useEffect(() => {
    const g = camada.current;
    if (!g) return;
    g.clearLayers();
    if (!(nav?.coordenadas?.length > 1)) return;
    L.polyline(nav.coordenadas, { color: '#ffffff', weight: 11, opacity: 0.85, interactive: false }).addTo(g);
    L.polyline(nav.coordenadas, { color: '#1565a8', weight: 7, opacity: 0.95, interactive: false }).addTo(g);
    for (const d of nav.destinos) {
      const feita = d.tipo === 'parada' && feitas.has(d.ordem);
      const tipo = d.tipo === 'volta' ? 'origem' : feita ? 'entregue' : 'num';
      const rotulo = d.tipo === 'volta' ? '🏭' : feita ? '✓' : String(Number(d.ordem));
      L.marker([d.lat, d.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'mapa-pino-caixa', html: `<span class="mapa-pino mapa-${tipo}">${rotulo}</span>`, iconSize: [0, 0], iconAnchor: [0, 0] }) }).addTo(g);
    }
  }, [nav, chaveFeitas]); // eslint-disable-line react-hooks/exhaustive-deps

  // o caminhão no mapa (seta no sentido da rota) e o mapa acompanhando
  useEffect(() => {
    const m = mapa.current;
    if (!m || !pos) return;
    const ll = [pos.lat, pos.lon];
    const n = navRef.current;
    let graus = pos.rumo;
    if (n && local && local.d < 30 && n.coordenadas[local.seg + 1]) graus = rumo(n.coordenadas[local.seg], n.coordenadas[local.seg + 1]);
    if (!eu.current) eu.current = L.marker(ll, { icon: ICONE_EU, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(m);
    else eu.current.setLatLng(ll);
    const el = eu.current.getElement()?.querySelector('.nv-eu');
    if (el) el.style.transform = `rotate(${Math.round(graus ?? 0)}deg)`;
    if (seguirRef.current) m.setView(ll, zoomPara(velocidade.current), { animate: true });
  }, [pos, local]);

  const centralizar = () => { setSeguir(true); if (pos && mapa.current) mapa.current.setView([pos.lat, pos.lon], zoomPara(velocidade.current), { animate: true }); };
  const alternarVoz = () => {
    const v = !voz;
    setVoz(v); guardar(VOZ_LIGADA, v);
    if (v) falar('Voz ligada.'); else { try { window.speechSynthesis?.cancel?.(); } catch { /* sem voz */ } }
  };

  const d = sit && !sit.terminou ? sit.destino : null;
  const chegou = !!sit?.chegou;
  const foraAgora = local && pos && foraDaRota(local, pos.precisao);
  const aviso = erro
    || (estado === 'gps' ? 'Procurando o sinal do GPS…'
      : estado === 'calculando' ? 'Calculando o caminho…'
        : estado === 'recalculando' ? 'Recalculando o caminho…'
          : semRede ? 'Sem internet: seguindo o caminho que já está no celular.'
            : foraAgora ? 'Fora da rota — se não voltar, o caminho é recalculado.' : null);
  const destinoErro = d || rota.resultado?.paradas?.find((p) => !feitas.has(p.ordem));
  return (
    <div className="nv-tela" role="dialog" aria-modal="true" aria-label="Navegação">
      <div className={'nv-topo' + (chegou || sit?.terminou ? ' chegou' : '')}>
        {sit?.terminou ? (
          <><span className="nv-seta-ic" aria-hidden="true">🏁</span><div className="nv-topo-txt"><div className="nv-instr">Viagem concluída</div><div className="nv-depois">Todas as entregas foram confirmadas.</div></div></>
        ) : chegou ? (
          <><span className="nv-seta-ic" aria-hidden="true">📍</span><div className="nv-topo-txt" aria-live="polite"><div className="nv-dist">Chegou</div><div className="nv-instr">{d.tipo === 'volta' ? d.nome : `${d.ordem}. ${d.nome}`}</div></div></>
        ) : sit?.prox ? (
          <><Seta passo={sit.prox} /><div className="nv-topo-txt" aria-live="polite">
            <div className="nv-dist">{fmtDistancia(sit.ate)}</div>
            <div className="nv-instr">{textoDaManobra(sit.prox, d)}</div>
            {sit.depois && <div className="nv-depois">Depois: {minuscula(textoDaManobra(sit.depois, d))}</div>}
          </div></>
        ) : (
          <div className="nv-topo-txt"><div className="nv-instr">{aviso || 'Preparando a navegação…'}</div></div>
        )}
      </div>
      {aviso && (
        <div className={'nv-aviso' + (erro ? ' erro' : '')} role="status">
          <span>{aviso}</span>
          {erro && pos && <button className="btn btn-leve btn-p" onClick={() => calcular(pos, 'manual')}>Tentar de novo</button>}
          {erro && destinoErro && <a className="btn btn-leve btn-p" href={`https://www.google.com/maps/dir/?api=1&destination=${destinoErro.lat},${destinoErro.lon}&travelmode=driving`} target="_blank" rel="noopener noreferrer">Google Maps ↗</a>}
        </div>
      )}
      <div className="nv-mapa-caixa">
        <div ref={caixa} className="nv-mapa" role="region" aria-label="Mapa da navegação" />
        {!seguir && <button className="btn btn-primario nv-centralizar" onClick={centralizar}>◎ Centralizar</button>}
      </div>
      <div className="nv-baixo">
        {d && (
          <div className="nv-destino">
            <b>{d.tipo === 'volta' ? `🏭 Volta: ${d.nome}` : `${d.ordem}. ${d.nome}`}</b>
            <span>{fmtDistancia(sit.falta)} · {fmtDuracao(sit.tempo)} · chegada às {fmtHora(new Date(Date.now() + sit.tempo * 1000).toISOString())}</span>
          </div>
        )}
        {chegou && d?.tipo === 'parada' && <button className="btn btn-sucesso btn-bloco nv-entreguei" onClick={() => aoEntregar(d.ordem)}>✓ Entreguei — {d.nome}</button>}
        {((chegou && d?.tipo === 'volta') || sit?.terminou) && <button className="btn btn-primario btn-bloco nv-entreguei" onClick={aoSair}>✓ Terminar a navegação</button>}
        <div className="nv-botoes">
          <button className="btn btn-leve" onClick={alternarVoz} aria-pressed={voz}>{voz ? '🔊 Voz' : '🔇 Sem voz'}</button>
          <button className="btn btn-leve" onClick={() => calcular(pos, 'manual')} disabled={!pos || estado === 'calculando' || estado === 'recalculando'}>↻ Recalcular</button>
          <button className="btn btn-leve" onClick={aoSair}>✕ Sair</button>
        </div>
      </div>
    </div>
  );
}
