// Mapa grátis (Leaflet + mapa do OpenStreetMap). Só é baixado nas telas de rota, rastreamento e Minha viagem.
// marcadores: [{ id, lat, lon, tipo ('num'|'origem'|'pedagio'|'caminhao'|'alfinete'|'ponto'|'entregue'), rotulo, cor, titulo, aoClicar, aoArrastar(lat, lon) }]
// linhas: [{ pontos: [[lat, lon]…], cor, peso, tracejada }]
// enquadrar: qualquer valor; quando muda, o zoom se ajusta para mostrar tudo (ou só os pontos de `focar`). aoClicar(lat, lon): toque no mapa.
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const BRASIL = [-14.2, -51.9];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const valido = (m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lon);

export default function Mapa({ marcadores = [], linhas = [], aoClicar, enquadrar, focar, centro, zoom = 13, zoomUmPonto = 13, altura = 420, className = '', rotulo = 'Mapa' }) {
  const caixa = useRef(null), mapa = useRef(null), camada = useRef(null);
  const aoClicarRef = useRef(aoClicar); aoClicarRef.current = aoClicar;
  const focarRef = useRef(focar); focarRef.current = focar; // pontos para o zoom (ex.: só o caminhão escolhido); sem isso, tudo
  const marcRef = useRef(marcadores); marcRef.current = marcadores;
  const [semImagem, setSemImagem] = useState(false);

  useEffect(() => {
    const m = L.map(caixa.current, { zoomControl: true, attributionControl: true, tap: true });
    m.attributionControl.setPrefix(false);
    let erros = 0;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).on('tileerror', () => { if (++erros === 4) setSemImagem(true); }).on('tileload', () => { erros = 0; setSemImagem(false); }).addTo(m);
    m.setView(centro && valido({ lat: centro[0], lon: centro[1] }) ? centro : BRASIL, centro ? zoom : 4);
    camada.current = L.layerGroup().addTo(m);
    m.on('click', (e) => aoClicarRef.current?.(e.latlng.lat, e.latlng.lng));
    mapa.current = m;
    // o mapa nasce dentro de abas e janelas que mudam de tamanho: recalcula quando a caixa muda
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => m.invalidateSize()) : null;
    ro?.observe(caixa.current);
    return () => { ro?.disconnect(); m.remove(); mapa.current = null; camada.current = null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // redesenha só quando o conteúdo muda (não a cada renderização da tela)
  const chave = JSON.stringify([
    marcadores.filter(valido).map((k) => [k.id, k.lat, k.lon, k.tipo, k.rotulo, k.cor, k.titulo, !!k.aoArrastar, !!k.aoClicar]),
    linhas.map((l) => [l.pontos?.length, l.pontos?.[0], l.pontos?.[l.pontos.length - 1], l.cor, l.peso, l.tracejada]),
  ]);
  useEffect(() => {
    const g = camada.current;
    if (!g) return;
    g.clearLayers();
    for (const l of linhas) {
      if (!(l.pontos?.length > 1)) continue;
      if (l.contorno !== false) L.polyline(l.pontos, { color: '#ffffff', weight: (l.peso || 5) + 4, opacity: 0.7, interactive: false }).addTo(g);
      L.polyline(l.pontos, { color: l.cor || '#1565a8', weight: l.peso || 5, opacity: 0.9, dashArray: l.tracejada ? '8 9' : null, interactive: false }).addTo(g);
    }
    marcadores.forEach((k, i) => {
      if (!valido(k)) return;
      const tipo = k.tipo || 'num';
      const html = `<span class="mapa-pino mapa-${tipo}"${k.cor ? ` style="--cor:${esc(k.cor)}"` : ''}>${esc(k.rotulo ?? '')}</span>`;
      const mk = L.marker([k.lat, k.lon], {
        icon: L.divIcon({ className: 'mapa-pino-caixa', html, iconSize: [0, 0], iconAnchor: [0, 0] }),
        draggable: !!k.aoArrastar, keyboard: !!(k.aoClicar || k.aoArrastar), title: k.titulo || '', alt: k.titulo || '',
        zIndexOffset: tipo === 'caminhao' || tipo === 'alfinete' ? 1000 : tipo === 'pedagio' || tipo === 'ponto' ? -500 : 0,
      });
      if (k.titulo) mk.bindTooltip(esc(k.titulo), { direction: 'top', offset: [0, tipo === 'caminhao' || tipo === 'alfinete' ? -34 : -14] });
      mk.on('click', () => marcRef.current[i]?.aoClicar?.());
      mk.on('dragend', (e) => { const p = e.target.getLatLng(); marcRef.current[i]?.aoArrastar?.(p.lat, p.lng); });
      mk.addTo(g);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);

  // ajustar o zoom para mostrar todos os pontos e linhas
  useEffect(() => {
    const m = mapa.current;
    if (!m || enquadrar === undefined || enquadrar === null) return;
    const pts = focarRef.current?.length ? focarRef.current : [...marcRef.current.filter(valido).map((k) => [k.lat, k.lon]), ...linhas.flatMap((l) => l.pontos || [])];
    if (!pts.length) return;
    m.invalidateSize(); // a caixa pode ter acabado de aparecer (aba ou janela escondida até agora)
    // sem animação: o Leaflet ignora um novo enquadramento pedido durante a animação de zoom anterior
    if (pts.length === 1) m.setView(pts[0], Math.max(m.getZoom(), zoomUmPonto), { animate: false });
    else m.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16, animate: false });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enquadrar]);

  return (
    <div className={'mapa ' + className} style={{ height: altura }}>
      <div ref={caixa} className="mapa-area" role="region" aria-label={rotulo} />
      {semImagem && <div className="mapa-sem-imagem">Sem a imagem do mapa agora (internet?). Os pontos e o caminho continuam certos.</div>}
    </div>
  );
}
