// Rotas de entrega "igual ao Rotas Brasil" (pedido de 16/11/2026): monta a rota pelo carregamento do dia ou avulsa, escolhe a
// melhor ordem das entregas e mostra mapa, km, tempo, horário em cada cliente, pedágios (valor por eixo × eixos) e diesel.
// Só serviços grátis: o valor de cada praça de pedágio é informado uma vez e fica guardado.
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { get, post, put, qs } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Ajuda, Cabecalho, Campo, Cartao, Carregando, ErroBox, Kpi, Modal, Vazio, useCarregar, useDialog, useToast } from '../components/ui.jsx';
import Mapa from '../components/Mapa.jsx';
import { fmtDia, hojeISO } from '../util.js';
import { enderecoDoCliente, fmtDiaHora, fmtDuracao, fmtHora, fmtKm, fmtReais, fmtTelefone, guardar, lembrar, linkWhatsApp, nomeCurto, num, paraCampoDataHora, saidaPadrao, temLugar, textoDaRota, LOCALIZADOR_GOOGLE } from '../rotas-util.js';
import '../estilo-rotas.css';

const centavos = (v) => Math.round(v * 100) / 100;
const pareceLink = (t) => /https?:\/\/|goo\.gl|\d\s*°\s*\d|(-?\d{1,2}[.,]\d{3,})\s*[,;\s]\s*(-?\d{1,3}[.,]\d{3,})/i.test(t);
const noGoogleMaps = (lat, lon) => `https://www.google.com/maps?q=${lat},${lon}`;
const virgula = (v) => (v == null || v === '' ? '' : String(v).replace('.', ','));
const centavosCampo = (v) => (v == null || v === '' ? '' : Number(v).toFixed(2).replace('.', ',')); // 7.4 → "7,40"
const nCarregamento = (id) => 'Nº ' + String(id).padStart(5, '0');

const ABAS = [
  { k: 'montar', t: '🗺️ Montar rota' },
  { k: 'salvas', t: '📁 Rotas salvas' },
  { k: 'enderecos', t: '📍 Endereço dos clientes' },
  { k: 'caminhoes', t: '🚛 Caminhões' },
  { k: 'pedagios', t: '💰 Pedágios' },
  { k: 'config', t: '⚙️ Configurar', perm: 'cadastros' },
];

export default function Rotas() {
  const { pode } = useAuth();
  const abas = ABAS.filter((a) => !a.perm || pode(a.perm));
  const [aba, setAba] = useState(() => { const a = lembrar('vjoy_rotas_aba', 'montar'); return abas.some((x) => x.k === a) ? a : 'montar'; });
  const [abrir, setAbrir] = useState(null);
  const [versao, setVersao] = useState(0); // endereço ou caminhão mudou: a montagem recarrega as listas
  const cfg = useCarregar(() => get('/rotas/config'), []);
  const veic = useCarregar(() => get('/veiculos'), [versao]);
  const irPara = (k) => { setAba(k); guardar('vjoy_rotas_aba', k); };
  const mudou = () => setVersao((v) => v + 1);
  return (
    <div className="pagina rt-pagina">
      <Cabecalho icone="🗺️" titulo="Rotas de entrega"
        descricao="Monte a rota do caminhão: o sistema escolhe a melhor ordem das entregas e mostra o mapa, os km, o tempo, o horário em cada cliente, os pedágios e o diesel." />
      <div className="abas nao-imprimir" role="tablist" aria-label="Partes da tela de rotas">
        {abas.map((a) => <button key={a.k} role="tab" aria-selected={aba === a.k} className={aba === a.k ? 'ativa' : ''} onClick={() => irPara(a.k)}>{a.t}</button>)}
      </div>
      <ErroBox erro={cfg.erro} />
      <div hidden={aba !== 'montar'}>
        <MontarRota cfg={cfg.dados} veiculos={veic.dados || []} abrir={abrir} versao={versao} irPara={irPara} pode={pode} aoMudarEndereco={mudou} />
      </div>
      {aba === 'salvas' && <RotasSalvas aoAbrir={(r) => { setAbrir({ ...r, quando: Date.now() }); irPara('montar'); }} />}
      {aba === 'enderecos' && <EnderecosClientes aoMudar={mudou} />}
      {aba === 'caminhoes' && <Caminhoes podeEditar={pode('cadastros')} aoMudar={mudou} />}
      {aba === 'pedagios' && <Pedagios />}
      {aba === 'config' && (cfg.dados ? <Configurar cfg={cfg.dados} aoSalvar={() => cfg.recarregar(true)} /> : <Carregando />)}
    </div>
  );
}

// ============================================================ montar a rota
function MontarRota({ cfg, veiculos, abrir, versao, irPara, pode, aoMudarEndereco }) {
  const toast = useToast();
  const [data, setData] = useState(hojeISO());
  const cars = useCarregar(() => get('/rotas/carregamentos' + qs({ data })), [data, versao]);
  const clientes = useCarregar(() => get('/rotas/clientes'), [versao]);
  const [veiculoId, setVeiculoId] = useState('');
  const [paradas, setParadas] = useState([]);
  const [opc, setOpc] = useState(() => ({ otimizar: true, voltar: true, evitar: false, saida: saidaPadrao(hojeISO()), eixos: '', consumo: '', diesel: '' }));
  const [comp, setComp] = useState(null); // comparação com × sem pedágio: { com, sem }
  const [comparando, setComparando] = useState(false);
  const [res, setRes] = useState(null);
  const [assin, setAssin] = useState('');
  const [salva, setSalva] = useState(null);
  const [calculando, setCalculando] = useState(false);
  const [erro, setErro] = useState(null);
  const [enq, setEnq] = useState(0);
  const [busca, setBusca] = useState(''), [achados, setAchados] = useState([]), [procurando, setProcurando] = useState(false);
  const [endCliente, setEndCliente] = useState(null);
  const [salvar, setSalvar] = useState(false);
  const veiculo = veiculos.find((v) => String(v.id) === String(veiculoId)) || null;
  const assinatura = (ps = paradas, o = opc, vid = veiculoId) => JSON.stringify([ps.map((p) => [p.chave, p.lat, p.lon]), String(vid || ''), o]);
  const desatualizado = !!res && assin !== assinatura();

  // rota salva aberta pela aba "Rotas salvas"
  useEffect(() => {
    if (!abrir) return;
    const r = abrir.resultado;
    const ps = r.paradas.map((p, i) => ({ chave: p.chave || `s${i}`, tipo: p.tipo, cliente_id: p.cliente_id, nome: p.nome, endereco: p.endereco, lat: p.lat, lon: p.lon, carregamento_ids: p.carregamento_ids || [] }));
    const o = { otimizar: false, voltar: r.voltar !== false, evitar: !!r.evitar_pedagio, saida: paraCampoDataHora(new Date(r.saida)), eixos: String(r.eixos ?? ''), consumo: virgula(r.consumo_km_l), diesel: virgula(r.diesel) };
    const vid = abrir.veiculo_id ? String(abrir.veiculo_id) : '';
    setParadas(ps); setOpc(o); setVeiculoId(vid); setData(abrir.data);
    setRes(r); setAssin(assinatura(ps, o, vid)); setErro(null); setComp(null);
    setSalva({ id: abrir.id, titulo: abrir.titulo, data: abrir.data, placa: abrir.placa, entregas: abrir.entregas || [] });
    setEnq((x) => x + 1);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abrir]);
  // saída da fábrica carregada depois do mapa: mostra a região
  useEffect(() => { if (cfg?.origem && !res) setEnq((x) => x + 1); }, [cfg?.origem?.lat, cfg?.origem?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  const grupos = useMemo(() => {
    const m = new Map();
    for (const c of cars.dados || []) { const k = c.placa || ''; if (!m.has(k)) m.set(k, []); m.get(k).push(c); }
    return [...m.entries()].sort((a, b) => (a[0] === '') - (b[0] === '') || a[0].localeCompare(b[0]));
  }, [cars.dados]);

  const mudarData = (d) => { setData(d); setOpc((o) => ({ ...o, saida: saidaPadrao(d) })); };
  const usarCarregamentos = (placa, lista) => {
    const v = veiculos.find((x) => x.placa === placa);
    if (v) setVeiculoId(String(v.id));
    const porCliente = new Map();
    for (const c of lista) {
      const p = porCliente.get(c.cliente_id) || { chave: 'c' + c.cliente_id, tipo: 'cliente', cliente_id: c.cliente_id, nome: c.cliente, endereco: c.endereco, lat: c.lat, lon: c.lon, carregamento_ids: [] };
      p.carregamento_ids.push(c.id);
      porCliente.set(c.cliente_id, p);
    }
    setParadas([...porCliente.values()]); setSalva(null); setEnq((x) => x + 1);
    const falta = [...porCliente.values()].filter((p) => !temLugar(p)).length;
    toast(falta ? `${porCliente.size} cliente(s) na rota — ${falta} sem endereço no mapa` : `${porCliente.size} cliente(s) na rota`, falta ? 'ALERTA' : 'SUCESSO');
  };
  const addCliente = (id) => {
    const c = (clientes.dados || []).find((x) => x.id === Number(id));
    if (!c) return;
    if (paradas.some((p) => p.cliente_id === c.id)) { toast('Esse cliente já está na rota.', 'ALERTA'); return; }
    setParadas((ps) => [...ps, { chave: 'c' + c.id, tipo: 'cliente', cliente_id: c.id, nome: c.nome, endereco: enderecoDoCliente(c), lat: c.lat, lon: c.lon, carregamento_ids: [] }]);
    setEnq((x) => x + 1);
  };
  const addLugar = (l, nome) => {
    setParadas((ps) => [...ps, { chave: 'e' + Date.now().toString(36) + ps.length, tipo: 'endereco', cliente_id: null, nome: nome || nomeCurto(l.nome) || 'Entrega', endereco: l.nome || '', lat: l.lat, lon: l.lon, carregamento_ids: [] }]);
    setAchados([]); setBusca(''); setEnq((x) => x + 1);
  };
  const procurar = async () => {
    const t = busca.trim();
    if (!t) return;
    setProcurando(true); setAchados([]);
    try {
      if (pareceLink(t)) { const c = await post('/geo/link', { texto: t }); addLugar({ ...c, nome: `Ponto colado (${c.lat.toFixed(5)}, ${c.lon.toFixed(5)})` }, 'Local do link'); return; }
      const r = await get('/geo/endereco' + qs({ texto: t }));
      if (!r.lugares.length) toast('Não achei esse endereço. Coloque a cidade junto, ou cole o link do Google Maps do lugar.', 'ALERTA');
      setAchados(r.lugares);
    } catch (e) { toast(e.message, 'ERRO'); } finally { setProcurando(false); }
  };
  const mover = (i, d) => setParadas((ps) => { const n = ps.slice(); [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const tirar = (i) => setParadas((ps) => ps.filter((_, k) => k !== i));
  const renomear = (i, nome) => setParadas((ps) => ps.map((p, k) => (k === i ? { ...p, nome } : p)));
  const abrirEndereco = (p) => {
    const c = (clientes.dados || []).find((x) => x.id === p.cliente_id);
    if (c) setEndCliente(c); else toast('Cliente não encontrado na lista. Abra a aba "Endereço dos clientes".', 'ALERTA');
  };
  const enderecoSalvo = (c) => {
    setEndCliente(null);
    if (!c) return;
    setParadas((ps) => ps.map((p) => (p.cliente_id === c.id ? { ...p, lat: c.lat, lon: c.lon, endereco: enderecoDoCliente(c) } : p)));
    aoMudarEndereco();
    if (temLugar(c)) setEnq((x) => x + 1);
  };

  const semLugar = paradas.filter((p) => !temLugar(p)).length;
  const podeCalcular = !!cfg?.origem && paradas.length > 0 && !semLugar && !calculando;
  const corpo = (extra = {}) => {
    const saida = opc.saida ? new Date(opc.saida) : new Date();
    return {
      paradas: paradas.map(({ chave, tipo, cliente_id, nome, endereco, lat, lon, carregamento_ids }) => ({ chave, tipo, cliente_id, nome, endereco, lat, lon, carregamento_ids })),
      veiculo_id: veiculoId || null, otimizar: opc.otimizar, voltar: opc.voltar, evitar_pedagio: opc.evitar, saida: Number.isNaN(saida.getTime()) ? undefined : saida.toISOString(),
      eixos: num(opc.eixos), consumo_km_l: num(opc.consumo), diesel: num(opc.diesel), ...extra,
    };
  };
  const calcular = async () => {
    setCalculando(true); setErro(null);
    try {
      const r = await post('/rotas/calcular', corpo());
      // a lista passa a seguir a ordem calculada
      const ps = r.paradas.map((rp) => paradas.find((p) => p.chave === rp.chave)).filter(Boolean);
      const novas = ps.length === paradas.length ? ps : paradas;
      setParadas(novas); setRes(r); setAssin(assinatura(novas)); setSalva(null); setComp(null); setEnq((x) => x + 1);
    } catch (e) { setErro(e); } finally { setCalculando(false); }
  };
  // a mesma rota (mesma ordem) com e sem pedágio, lado a lado, como no Rotas Brasil
  const comparar = async () => {
    setComparando(true);
    try {
      const outra = await post('/rotas/calcular', corpo({ otimizar: false, evitar_pedagio: !res.evitar_pedagio }));
      setComp(res.evitar_pedagio ? { com: outra, sem: res } : { com: res, sem: outra });
    } catch (e) { toast(e.message, 'ERRO'); } finally { setComparando(false); }
  };
  const usarComparada = (qual) => {
    const r = comp[qual], o = { ...opc, evitar: qual === 'sem' };
    setRes(r); setOpc(o); setAssin(assinatura(paradas, o)); setSalva(null); setEnq((x) => x + 1);
  };
  const atualizarPedagio = (cabines, mud) => setRes((r) => {
    const pedagios = r.pedagios.map((p) => (p.cabines.some((c) => cabines.includes(c)) ? { ...p, ...mud } : p))
      .map((p) => ({ ...p, valor: p.valor_eixo != null && !p.ignorar ? centavos(p.valor_eixo * r.eixos) : null }));
    const pedagio_total = centavos(pedagios.reduce((s, p) => s + (p.valor || 0), 0));
    return { ...r, pedagios, pedagio_total, pedagio_sem_valor: pedagios.filter((p) => p.valor_eixo == null && !p.ignorar).length, custo_total: centavos(pedagio_total + (r.combustivel?.valor || 0)) };
  });

  const entregue = (ordem) => salva?.entregas?.find((e) => e.parada === ordem);
  const origem = res?.origem || cfg?.origem || null;
  const marcadores = [
    origem && { id: 'origem', lat: origem.lat, lon: origem.lon, tipo: 'origem', rotulo: '🏭', titulo: `Saída: ${origem.nome || 'Fábrica'}` },
    ...(res && !desatualizado
      ? res.paradas.map((p) => ({ id: 'p' + p.ordem, lat: p.lat, lon: p.lon, tipo: entregue(p.ordem) ? 'entregue' : 'num', rotulo: String(p.ordem), titulo: `${p.ordem}. ${p.nome} · chega ${fmtHora(p.chegada)}` }))
      : paradas.filter(temLugar).map((p) => ({ id: p.chave, lat: p.lat, lon: p.lon, tipo: 'ponto', rotulo: String(paradas.indexOf(p) + 1), titulo: p.nome }))),
    ...(res && !desatualizado ? res.pedagios.map((p, i) => ({ id: 'ped' + i, lat: p.lat, lon: p.lon, tipo: 'pedagio', rotulo: '$', titulo: `${p.nome} · ${p.ignorar ? 'não cobra' : p.valor != null ? fmtReais(p.valor) : 'sem valor'}` })) : []),
  ].filter(Boolean);
  const linhas = res ? [{ pontos: res.coordenadas, cor: desatualizado ? '#94a3b8' : '#1565a8', tracejada: desatualizado }] : [];

  return (
    <div className="rt-montar">
      <div className="rt-esquerda nao-imprimir">
        {!cfg?.origem && cfg && (
          <div className="rt-aviso alerta">
            <b>Falta marcar a saída dos caminhões (a fábrica).</b>
            {pode('cadastros') ? <> É uma vez só. <button className="btn btn-primario btn-p" onClick={() => irPara('config')}>Configurar agora</button></> : <> Peça para a gestão configurar em Rotas → Configurar.</>}
          </div>
        )}
        <Cartao titulo="🚛 Caminhão e dia">
          <div className="rt-2">
            <Campo rotulo="Dia das entregas"><input type="date" value={data} onChange={(e) => mudarData(e.target.value)} /></Campo>
            <Campo rotulo="Caminhão">
              <select value={veiculoId} onChange={(e) => setVeiculoId(e.target.value)} aria-label="Caminhão">
                <option value="">— escolha —</option>
                {veiculos.map((v) => <option key={v.id} value={v.id}>{v.placa}{v.descricao ? ' · ' + v.descricao : ''}</option>)}
              </select>
            </Campo>
          </div>
          {!veiculos.length && (
            <p className="pequeno muted">Nenhum caminhão cadastrado ainda. {pode('cadastros') ? <button className="btn-link" onClick={() => irPara('caminhoes')}>Cadastrar caminhão</button> : 'Peça para a gestão cadastrar (eixos e consumo entram no pedágio e no diesel).'}</p>
          )}
          <div className="rt-cars">
            <div className="rt-cars-t">Carregamentos de {fmtDia(data)} e do dia anterior</div>
            {cars.carregando && !cars.dados ? <Carregando /> : !grupos.length ? (
              <p className="pequeno muted">Nenhum carregamento neste dia nem no anterior. Monte a rota adicionando clientes ou endereços (rota avulsa).</p>
            ) : grupos.map(([placa, lista]) => {
              const cad = veiculos.find((v) => v.placa === placa);
              const porCliente = [...new Map(lista.map((c) => [c.cliente_id, c])).values()];
              const semEnd = porCliente.filter((c) => !c.no_mapa).length;
              const pecas = lista.reduce((t, c) => t + (c.pecas || 0), 0);
              return (
                <div key={placa || 'sem'} className="rt-car-grupo">
                  <div className="rt-car-cabeca">
                    <b>{placa ? `🚛 ${placa}` : 'Sem placa'}</b>
                    <span className="pequeno muted">{lista.length} carregamento(s) · {pecas} peça(s){placa && !cad ? ' · caminhão não cadastrado' : cad?.motorista ? ` · ${cad.motorista}` : ''}</span>
                    {semEnd > 0 && <span className="chip amarelo">{semEnd} sem endereço</span>}
                    <button className="btn btn-leve btn-p" onClick={() => usarCarregamentos(placa, lista)}>Usar na rota</button>
                  </div>
                  <div className="rt-car-clientes pequeno">
                    {porCliente.map((c) => <span key={c.cliente_id} className={c.no_mapa ? '' : 'sem'} title={c.no_mapa ? c.endereco : 'sem endereço no mapa'}>{c.cliente}{c.dia_anterior ? ' (de ontem)' : ''}{c.no_mapa ? '' : ' ⚠️'}</span>)}
                  </div>
                </div>
              );
            })}
          </div>
        </Cartao>

        <Cartao titulo={`📍 Paradas (${paradas.length})`} acoes={paradas.length > 0 && <button className="btn btn-leve btn-p" onClick={() => { setParadas([]); setSalva(null); }}>Limpar</button>}>
          {!paradas.length ? <Vazio>Use um carregamento do dia (acima) ou adicione clientes e endereços (abaixo).</Vazio> : (
            <ol className="rt-paradas">
              {paradas.map((p, i) => (
                <li key={p.chave} className={temLugar(p) ? '' : 'sem-lugar'}>
                  <span className="rt-num" aria-hidden>{i + 1}</span>
                  <div className="rt-parada-txt">
                    {p.tipo === 'endereco' ? <input className="rt-nome-avulso" aria-label={`Nome da parada ${i + 1}`} value={p.nome} onChange={(e) => renomear(i, e.target.value)} /> : <b>{p.nome}</b>}
                    {p.endereco && <span className="pequeno muted">{p.endereco}</span>}
                    {!temLugar(p) && (
                      <span className="rt-falta">⚠️ Falta o lugar no mapa <button className="btn btn-leve btn-p" onClick={() => abrirEndereco(p)}>Cadastrar endereço</button></span>
                    )}
                    {p.carregamento_ids?.length > 0 && <span className="pequeno muted">🚛 {p.carregamento_ids.map(nCarregamento).join(', ')}</span>}
                  </div>
                  <div className="rt-parada-botoes">
                    <button className="btn btn-leve btn-p" aria-label={`Subir ${p.nome}`} disabled={i === 0} onClick={() => mover(i, -1)}>↑</button>
                    <button className="btn btn-leve btn-p" aria-label={`Descer ${p.nome}`} disabled={i === paradas.length - 1} onClick={() => mover(i, 1)}>↓</button>
                    <button className="btn btn-leve btn-p" aria-label={`Tirar ${p.nome} da rota`} onClick={() => tirar(i)}>✕</button>
                  </div>
                </li>
              ))}
            </ol>
          )}
          <div className="rt-add">
            <Campo rotulo="Adicionar cliente">
              <select value="" onChange={(e) => addCliente(e.target.value)} aria-label="Adicionar cliente">
                <option value="">Escolha um cliente…</option>
                {(clientes.dados || []).map((c) => <option key={c.id} value={c.id}>{c.nome}{c.lat == null ? ' (sem endereço no mapa)' : ''}</option>)}
              </select>
            </Campo>
            <Campo rotulo="Adicionar endereço avulso" dica="rua, número e cidade — ou cole o link do Google Maps do lugar">
              <div className="rt-linha">
                <input value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && procurar()} placeholder="Ex.: Rua XV de Novembro, 500, Blumenau SC" aria-label="Endereço avulso" />
                <button className="btn btn-leve" onClick={procurar} disabled={!busca.trim() || procurando}>{procurando ? 'Procurando…' : 'Procurar'}</button>
              </div>
            </Campo>
            {achados.length > 0 && (
              <ul className="rt-achados" aria-label="Lugares encontrados">
                {achados.map((l, i) => <li key={i}><button className="btn btn-leve btn-bloco" onClick={() => addLugar(l)}>📍 {l.nome}</button></li>)}
              </ul>
            )}
          </div>
        </Cartao>

        <Cartao titulo="⚙️ Opções">
          <div className="rt-opcoes">
            <label className="check-linha"><input type="checkbox" checked={opc.otimizar} onChange={(e) => setOpc({ ...opc, otimizar: e.target.checked })} /> O sistema escolhe a melhor ordem das entregas</label>
            <label className="check-linha"><input type="checkbox" checked={opc.voltar} onChange={(e) => setOpc({ ...opc, voltar: e.target.checked })} /> Voltar para a fábrica no fim</label>
            <label className="check-linha"><input type="checkbox" checked={opc.evitar} onChange={(e) => setOpc({ ...opc, evitar: e.target.checked })} /> Evitar pedágios (desvia quando der)</label>
            <Campo rotulo="Saída da fábrica"><input type="datetime-local" value={opc.saida} onChange={(e) => setOpc({ ...opc, saida: e.target.value })} /></Campo>
            <div className="rt-3">
              <Campo rotulo="Eixos" dica={veiculo ? `do cadastro: ${veiculo.eixos}` : 'sem caminhão: 2'}><input inputMode="numeric" value={opc.eixos} placeholder={String(veiculo?.eixos ?? 2)} onChange={(e) => setOpc({ ...opc, eixos: e.target.value })} /></Campo>
              <Campo rotulo="Consumo (km/l)" dica={veiculo?.consumo_km_l ? 'do cadastro' : 'ex.: 3,5'}><input inputMode="decimal" value={opc.consumo} placeholder={virgula(veiculo?.consumo_km_l) || '—'} onChange={(e) => setOpc({ ...opc, consumo: e.target.value })} /></Campo>
              <Campo rotulo="Diesel (R$/l)" dica={cfg?.diesel ? 'da configuração' : 'ex.: 6,29'}><input inputMode="decimal" value={opc.diesel} placeholder={virgula(cfg?.diesel) || '—'} onChange={(e) => setOpc({ ...opc, diesel: e.target.value })} /></Campo>
            </div>
          </div>
          <button className="btn btn-primario btn-bloco rt-calcular" onClick={calcular} disabled={!podeCalcular}>
            {calculando ? 'Calculando a rota…' : '🧭 Calcular rota'}
          </button>
          {semLugar > 0 && <p className="pequeno txt-alerta">{semLugar} parada(s) sem lugar no mapa: cadastre o endereço para calcular.</p>}
        </Cartao>
      </div>

      <div className="rt-direita">
        <div className="rt-mapa-caixa">
          <Mapa marcadores={marcadores} linhas={linhas} enquadrar={enq} altura="min(62vh, 560px)" rotulo="Mapa da rota"
            centro={cfg?.origem ? [cfg.origem.lat, cfg.origem.lon] : undefined} zoom={11} zoomUmPonto={11} />
        </div>
        <ErroBox erro={erro} />
        {!res && !erro && (
          <div className="rt-dica nao-imprimir">
            <b>Como montar:</b> escolha o dia e use o carregamento do caminhão (ou adicione clientes e endereços), confira as opções e toque em <b>Calcular rota</b>.
            O sistema escolhe a melhor ordem das entregas e mostra km, tempo, horário em cada cliente, pedágios e diesel.
          </div>
        )}
        {res && (
          <ResultadoRota res={res} salva={salva} desatualizado={desatualizado} entregue={entregue} pode={pode} irPara={irPara}
            atualizarPedagio={atualizarPedagio} aoSalvar={() => setSalvar(true)} veiculo={veiculo} data={data}
            comp={desatualizado ? null : comp} comparando={comparando} comparar={comparar} usarComparada={usarComparada} />
        )}
      </div>

      {endCliente && <EnderecoModal cliente={endCliente} onFechar={enderecoSalvo} />}
      {salvar && res && (
        <SalvarRotaModal res={res} data={data} veiculoId={veiculoId} veiculos={veiculos}
          onFechar={(r) => { setSalvar(false); if (r) setSalva({ id: r.id, titulo: r.titulo, data: r.data, placa: r.placa, entregas: r.entregas || [] }); }} />
      )}
    </div>
  );
}

function ResultadoRota({ res, salva, desatualizado, entregue, pode, irPara, atualizarPedagio, aoSalvar, veiculo, data, comp, comparando, comparar, usarComparada }) {
  const toast = useToast();
  const feitas = salva?.entregas?.length || 0;
  const litros = res.combustivel?.litros;
  const placa = veiculo?.placa || res.veiculo?.placa || salva?.placa || null;
  const motorista = veiculo?.motorista || res.veiculo?.motorista || null;
  const telefone = veiculo?.telefone || res.veiculo?.telefone || null;
  const titulo = salva?.titulo || `Rota de ${fmtDia(salva?.data || data)}`;
  const texto = textoDaRota(res, { titulo, placa, linkApp: `${window.location.origin}/motorista` });
  const copiar = async () => {
    try { await navigator.clipboard.writeText(texto); toast('Texto da rota copiado: cole no WhatsApp ou na mensagem do motorista'); }
    catch { toast('Não deu para copiar sozinho. Use o botão do WhatsApp.', 'ALERTA'); }
  };
  const medidas = res.restricoes ? [['height', 'altura', 'm'], ['width', 'largura', 'm'], ['length', 'comprimento', 'm'], ['weight', 'peso', 't'], ['axleload', 'por eixo', 't']]
    .filter(([k]) => res.restricoes[k] != null).map(([k, t, u]) => `${t} ${virgula(res.restricoes[k])} ${u}`).join(' · ') : '';
  return (
    <div className="rt-resultado">
      {salva && (
        <div className="rt-aviso info">
          <b>📁 Rota salva {salva.titulo ? `“${salva.titulo}”` : `Nº ${salva.id}`}</b> · {fmtDia(salva.data)}{salva.placa ? ` · 🚛 ${salva.placa}` : ''} · {feitas} de {res.paradas.length} entrega(s) confirmada(s)
        </div>
      )}
      {desatualizado && <div className="rt-aviso alerta nao-imprimir"><b>Você mudou a rota depois do cálculo.</b> Toque em “Calcular rota” de novo para atualizar.</div>}
      {res.perfil === 'carro' && (
        <div className="rt-aviso nao-imprimir">
          🚗 Caminho e tempo calculados para <b>carro</b> (serviço grátis sem chave): o caminhão costuma levar mais tempo{res.restricoes ? ', e as medidas do caminhão não entram no cálculo' : ''}.
          {pode('cadastros') ? <> Para calcular como caminhão, cadastre a chave grátis do OpenRouteService em <button className="btn-link" onClick={() => irPara('config')}>Configurar</button>.</> : ' A gestão pode ativar o cálculo de caminhão em Rotas → Configurar.'}
        </div>
      )}
      {res.aviso_rota && <div className="rt-aviso alerta">⚠️ {res.aviso_rota}</div>}
      {res.aviso_pedagio && <div className="rt-aviso alerta">⚠️ {res.aviso_pedagio}</div>}
      {(res.desvio_pedagio || (res.restricoes_usadas && medidas)) && (
        <div className="rt-selos">
          {res.desvio_pedagio && <span className="chip verde">Desviando dos pedágios</span>}
          {res.restricoes_usadas && medidas && <span className="chip azul" title="A rota de caminhão evita ruas, pontes e viadutos onde ele não passa">Caminhão: {medidas}</span>}
        </div>
      )}
      <div className="kpis2 rt-kpis">
        <Kpi icone="🛣️" rotulo="Distância" valor={fmtKm(res.distancia_m)} dica={res.voltar ? 'com a volta para a fábrica' : 'até a última entrega'} tom="azul" />
        <Kpi icone="⏱️" rotulo="Dirigindo" valor={fmtDuracao(res.duracao_s)} dica={res.perfil === 'caminhao' ? 'tempo de caminhão' : 'tempo de carro'} />
        <Kpi icone="🕒" rotulo="Tempo total" valor={fmtDuracao(res.duracao_total_s)} dica={`com ${res.descarga_min} min por entrega · ${res.voltar ? 'volta' : 'termina'} às ${fmtHora(res.termino)}`} tom="roxo" />
        <Kpi icone="💰" rotulo="Pedágio" valor={fmtReais(res.pedagio_total)} dica={res.pedagio_sem_valor ? `${res.pedagio_sem_valor} praça(s) sem valor` : res.pedagios.length ? `${res.pedagios.length} praça(s) · ${res.eixos} eixos` : 'nenhuma praça no caminho'} tom="amarelo" />
        <Kpi icone="⛽" rotulo="Diesel" valor={res.combustivel?.valor != null ? fmtReais(res.combustivel.valor) : litros != null ? `${virgula(litros)} L` : '—'}
          dica={litros != null ? `${virgula(litros)} L a ${virgula(res.consumo_km_l)} km/l${res.diesel ? ` · R$ ${virgula(res.diesel)}/l` : ' · informe o preço'}` : 'informe o consumo do caminhão'} tom="laranja" />
        <Kpi icone="🧾" rotulo="Custo da viagem" valor={fmtReais(res.custo_total)} dica="pedágio + diesel" tom="verde" />
      </div>

      {!desatualizado && (
        <div className="rt-acoes nao-imprimir">
          <button className="btn btn-primario" onClick={aoSalvar}>💾 Salvar rota</button>
          <a className="btn btn-leve" href={linkWhatsApp(texto, telefone)} target="_blank" rel="noopener noreferrer"
            title={telefone ? `Abre o WhatsApp com a rota para ${motorista || 'o motorista'} (${fmtTelefone(telefone)})` : 'Abre o WhatsApp com a rota pronta; escolha o contato do motorista'}>
            📲 WhatsApp{motorista && telefone ? ` · ${motorista}` : ''}</a>
          <button className="btn btn-leve" onClick={copiar}>📋 Copiar texto</button>
          <button className="btn btn-leve" onClick={() => window.print()}>🖨️ Imprimir roteiro</button>
          {res.links.google.map((l, i) => <a key={i} className="btn btn-leve" href={l} target="_blank" rel="noopener noreferrer">🧭 Google Maps{res.links.google.length > 1 ? ` (parte ${i + 1})` : ''}</a>)}
        </div>
      )}
      {!desatualizado && (comp ? <Comparacao comp={comp} res={res} usar={usarComparada} /> : (res.pedagios.length > 0 || res.evitar_pedagio) && (
        <div className="rt-comparar nao-imprimir">
          <span>{res.evitar_pedagio ? 'Quer ver quanto custa a mesma rota pelos pedágios?' : 'Quer ver se compensa desviar dos pedágios?'}</span>
          <button className="btn btn-leve btn-p" onClick={comparar} disabled={comparando}>{comparando ? 'Calculando…' : '⚖️ Comparar com e sem pedágio'}</button>
        </div>
      ))}

      <Cartao titulo="🧭 Roteiro" semPadding>
        <div className="tabela-rolagem sem-borda">
          <table className="tabela rt-roteiro">
            <thead><tr><th>#</th><th>Parada</th><th>Chega</th><th>Sai</th><th className="num">Trecho</th></tr></thead>
            <tbody>
              <tr className="rt-linha-fabrica"><td>🏭</td><td><b>Saída · {res.origem.nome}</b>{res.origem.endereco && <div className="pequeno muted">{res.origem.endereco}</div>}</td><td></td><td><b>{fmtHora(res.saida)}</b></td><td></td></tr>
              {res.paradas.map((p) => {
                const e = entregue(p.ordem);
                return (
                  <tr key={p.ordem} className={e ? 'rt-feita' : ''}>
                    <td><span className="rt-num">{p.ordem}</span></td>
                    <td><b>{p.nome}</b>{p.endereco && <div className="pequeno muted">{p.endereco}</div>}{e && <div className="chip verde">✓ entregue às {fmtHora(e.em)}</div>}</td>
                    <td><b>{fmtHora(p.chegada)}</b></td>
                    <td>{fmtHora(p.saida)}</td>
                    <td className="num">{fmtKm(p.trecho.distancia_m)}<div className="pequeno muted">{fmtDuracao(p.trecho.duracao_s)}</div></td>
                  </tr>
                );
              })}
              {res.volta && <tr className="rt-linha-fabrica"><td>🏭</td><td><b>Volta para a fábrica</b></td><td><b>{fmtHora(res.volta.chegada)}</b></td><td></td><td className="num">{fmtKm(res.volta.trecho.distancia_m)}<div className="pequeno muted">{fmtDuracao(res.volta.trecho.duracao_s)}</div></td></tr>}
            </tbody>
          </table>
        </div>
      </Cartao>

      <Cartao titulo={`💰 Pedágios no caminho (${res.pedagios.length})`} semPadding
        descricao={res.pedagios.length ? `Caminhão de ${res.eixos} eixos paga o valor por eixo (tarifa do carro) × ${res.eixos}. O valor que você informar fica guardado para as próximas rotas.` : null}>
        {!res.pedagios.length ? <div className="vazio">{res.aviso_pedagio ? 'Não deu para consultar os pedágios agora.' : res.desvio_pedagio ? 'Nenhuma praça de pedágio: a rota desvia de todas.' : 'Nenhuma praça de pedágio no caminho.'}</div> : (
          <div className="tabela-rolagem sem-borda">
            <table className="tabela rt-pedagios">
              <thead><tr><th>km</th><th>Praça</th><th>Por eixo (R$)</th><th className="num">Caminhão</th><th>Cobrar?</th></tr></thead>
              <tbody>{res.pedagios.map((p, i) => <LinhaPedagio key={p.cabines.join('-') + '@' + i} p={p} aoMudar={atualizarPedagio} />)}</tbody>
            </table>
          </div>
        )}
      </Cartao>
      <p className="pequeno muted rt-fonte">Mapa e praças de pedágio: © OpenStreetMap · rota: {res.fonte === 'ORS' ? 'OpenRouteService (caminhão)' : 'OSRM (carro)'}. Confira restrições de caminhão (altura, peso, horário) nas cidades.</p>
      <FolhaDeRota res={res} titulo={titulo} placa={placa} motorista={motorista} salva={salva} entregue={entregue} />
    </div>
  );
}

/** Com pedágio × sem pedágio, a mesma ordem de entregas: km, tempo, pedágio, diesel e custo, e qual usar */
function Comparacao({ comp, res, usar }) {
  const { com, sem } = comp;
  const atual = res === sem ? 'sem' : 'com';
  const dif = (a, b) => b - a;
  const dKm = dif(com.distancia_m, sem.distancia_m), dMin = Math.round(dif(com.duracao_total_s, sem.duracao_total_s) / 60), dCusto = dif(com.custo_total, sem.custo_total);
  const igual = !sem.desvio_pedagio || Math.abs(dKm) < 50;
  const linhas = [
    ['Distância', fmtKm(com.distancia_m), fmtKm(sem.distancia_m)],
    ['Tempo total', fmtDuracao(com.duracao_total_s), fmtDuracao(sem.duracao_total_s)],
    ['Pedágio', fmtReais(com.pedagio_total), fmtReais(sem.pedagio_total)],
    ['Diesel', fmtReais(com.combustivel?.valor), fmtReais(sem.combustivel?.valor)],
    ['Custo da viagem', fmtReais(com.custo_total), fmtReais(sem.custo_total)],
  ];
  const coluna = (qual, rotulo) => (
    <th className={'rt-comp-col' + (atual === qual ? ' usando' : '')}>
      <span>{rotulo}</span>
      {atual === qual ? <span className="chip azul">no mapa</span> : <button className="btn btn-leve btn-p" onClick={() => usar(qual)}>Usar esta</button>}
    </th>
  );
  return (
    <Cartao titulo="⚖️ Com pedágio × sem pedágio" className="rt-comparacao nao-imprimir" semPadding
      descricao="A mesma ordem de entregas pelos dois caminhos. Escolha a que vai usar: o mapa, o roteiro e o envio ao motorista seguem a escolhida.">
      {igual ? (
        <div className="rt-aviso rt-pad">{sem.desvio_pedagio ? 'Os dois caminhos são praticamente iguais.' : 'O serviço de mapas não conseguiu desviar dos pedágios nesta rota agora.'}</div>
      ) : (
        <>
          <div className="tabela-rolagem sem-borda">
            <table className="tabela rt-comp">
              <thead><tr><th></th>{coluna('com', 'Com pedágio')}{coluna('sem', 'Sem pedágio')}</tr></thead>
              <tbody>{linhas.map(([t, a, b]) => <tr key={t}><td>{t}</td><td className="num">{a}</td><td className="num">{b}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="rt-comp-resumo">
            Sem pedágio: <b>{dKm >= 0 ? '+' : '−'}{fmtKm(Math.abs(dKm))}</b> e <b>{dMin >= 0 ? '+' : '−'}{fmtDuracao(Math.abs(dMin) * 60)}</b>
            {Math.abs(dCusto) >= 0.01 && <>, {dCusto < 0 ? <>economia de <b className="txt-ok">{fmtReais(-dCusto)}</b></> : <>custa <b className="txt-alerta">{fmtReais(dCusto)}</b> a mais</>}</>}.
            {sem.pedagios.length > 0 && ` Não dá para fugir de todas as praças: ${sem.pedagios.length} continua(m) no caminho.`}
          </p>
        </>
      )}
    </Cartao>
  );
}

/** Folha para imprimir e entregar ao motorista (só aparece na impressão) */
function FolhaDeRota({ res, titulo, placa, motorista, salva, entregue }) {
  useEffect(() => {
    document.body.classList.add('com-folha-rota');
    return () => document.body.classList.remove('com-folha-rota');
  }, []);
  return createPortal(
    <div className="rt-folha" aria-hidden="true">
      <header>
        <h1>Roteiro de entrega</h1>
        <div className="rt-folha-titulo">{titulo}</div>
        <div>{placa ? `Caminhão ${placa}` : 'Caminhão: ____________'}{motorista ? ` · Motorista: ${motorista}` : ' · Motorista: ____________________'}</div>
        <div>Saída: {res.origem.nome}{res.origem.endereco ? ` (${res.origem.endereco})` : ''} — {fmtDiaHora(res.saida)}{res.volta ? ` · volta prevista às ${fmtHora(res.volta.chegada)}` : ''}</div>
        <div className="rt-folha-resumo">{fmtKm(res.distancia_m)} · {fmtDuracao(res.duracao_total_s)} no total · pedágio {fmtReais(res.pedagio_total)} · diesel {fmtReais(res.combustivel?.valor)} · custo {fmtReais(res.custo_total)}{res.desvio_pedagio ? ' · rota sem pedágio' : ''}</div>
      </header>
      <table>
        <thead><tr><th>#</th><th>Cliente e endereço</th><th>Chega</th><th>Trecho</th><th>Recebido por (nome e assinatura)</th></tr></thead>
        <tbody>
          {res.paradas.map((p) => (
            <tr key={p.ordem}>
              <td className="rt-folha-num">{p.ordem}</td>
              <td><b>{p.nome}</b>{p.endereco && <div>{p.endereco}</div>}{entregue(p.ordem) && <div>✓ entregue às {fmtHora(entregue(p.ordem).em)}</div>}</td>
              <td>{fmtHora(p.chegada)}</td>
              <td>{fmtKm(p.trecho.distancia_m)}</td>
              <td className="rt-folha-assinatura"></td>
            </tr>
          ))}
        </tbody>
      </table>
      {res.pedagios.length > 0 && (
        <div className="rt-folha-bloco"><b>Pedágios ({res.eixos} eixos):</b> {res.pedagios.map((p) => `km ${String(p.km).replace('.', ',')} ${p.nome}${p.valor != null ? ` ${fmtReais(p.valor)}` : p.ignorar ? ' (não cobra)' : ' (sem valor)'}`).join(' · ')}</div>
      )}
      <div className="rt-folha-bloco"><b>Observações:</b><div className="rt-folha-linhas" /></div>
      <footer>Rota no Google Maps: {res.links.google[0]}{res.links.google.length > 1 ? ` (+${res.links.google.length - 1} parte)` : ''}<br />
        {salva ? `Rota salva Nº ${salva.id} · ` : ''}Impresso em {new Date().toLocaleString('pt-BR')} · VJOY Estoque</footer>
    </div>,
    document.body,
  );
}

function LinhaPedagio({ p, aoMudar }) {
  const toast = useToast();
  const [valor, setValor] = useState(centavosCampo(p.valor_eixo));
  const [gravando, setGravando] = useState(false);
  useEffect(() => { setValor(centavosCampo(p.valor_eixo)); }, [p.valor_eixo]);
  const gravar = async (mud) => {
    const valor_eixo = 'valor_eixo' in mud ? mud.valor_eixo : p.valor_eixo;
    const ignorar = 'ignorar' in mud ? mud.ignorar : p.ignorar;
    setGravando(true);
    try {
      await put('/pedagios', { cabines: p.cabines, nome: p.nome, valor_eixo, ignorar, lat: p.lat, lon: p.lon });
      aoMudar(p.cabines, { valor_eixo, ignorar });
      toast(ignorar ? `${p.nome}: não cobra` : valor_eixo != null ? `${p.nome}: ${fmtReais(valor_eixo)} por eixo (guardado)` : `${p.nome}: valor apagado`);
    } catch (e) { toast(e.message, 'ERRO'); } finally { setGravando(false); }
  };
  const aoSair = () => {
    const v = num(valor);
    if (valor.trim() && v == null) { toast('Valor inválido. Use só números, ex.: 7,40', 'ERRO'); return; }
    if (v !== p.valor_eixo) gravar({ valor_eixo: v });
  };
  return (
    <tr className={p.valor_eixo == null && !p.ignorar ? 'linha-alerta' : ''}>
      <td>{String(p.km).replace('.', ',')}</td>
      <td><b>{p.nome}</b><div className="pequeno"><a href={noGoogleMaps(p.lat, p.lon)} target="_blank" rel="noopener noreferrer">ver no mapa</a>
        {p.nome && p.nome !== 'Praça de pedágio' && <> · <a href={`https://www.google.com/search?q=${encodeURIComponent('tarifa pedágio ' + p.nome)}`} target="_blank" rel="noopener noreferrer">ver tarifa</a></>}</div></td>
      <td><input className="rt-valor" inputMode="decimal" value={valor} disabled={gravando || p.ignorar} placeholder="informe" aria-label={`Valor por eixo em ${p.nome}`}
        onChange={(e) => setValor(e.target.value)} onBlur={aoSair} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></td>
      <td className="num">{p.ignorar ? <span className="muted">não cobra</span> : p.valor != null ? <b>{fmtReais(p.valor)}</b> : <span className="txt-alerta">sem valor</span>}</td>
      <td><label className="rt-check"><input type="checkbox" checked={!p.ignorar} disabled={gravando} onChange={(e) => gravar({ ignorar: !e.target.checked })} /> cobra</label></td>
    </tr>
  );
}

function SalvarRotaModal({ res, data, veiculoId, veiculos, onFechar }) {
  const toast = useToast();
  const v0 = veiculos.find((v) => String(v.id) === String(veiculoId));
  const [f, setF] = useState({ titulo: `${v0 ? v0.placa + ' · ' : ''}${fmtDia(data)} · ${res.paradas.length} entrega(s)`, data, veiculo_id: veiculoId ? String(veiculoId) : '' });
  const [gravando, setGravando] = useState(false);
  const salvar = async () => {
    setGravando(true);
    try {
      const r = await post('/rotas', { titulo: f.titulo, data: f.data, veiculo_id: f.veiculo_id || null, resultado: res });
      toast(f.veiculo_id ? 'Rota salva. O motorista vê na tela Minha viagem.' : 'Rota salva.');
      onFechar(r);
    } catch (e) { toast(e.message, 'ERRO'); setGravando(false); }
  };
  return (
    <Modal titulo="Salvar rota" onFechar={() => onFechar(null)}
      rodape={<><button className="btn btn-leve" onClick={() => onFechar(null)}>Cancelar</button><button className="btn btn-primario" disabled={gravando || !f.data} onClick={salvar}>{gravando ? 'Salvando…' : 'Salvar'}</button></>}>
      <div className="form">
        <Campo rotulo="Nome da rota"><input value={f.titulo} onChange={(e) => setF({ ...f, titulo: e.target.value })} autoFocus /></Campo>
        <Campo rotulo="Dia da viagem"><input type="date" value={f.data} onChange={(e) => setF({ ...f, data: e.target.value })} /></Campo>
        <Campo rotulo="Caminhão" dica="o motorista deste caminhão abre a rota no celular, na tela Minha viagem">
          <select value={f.veiculo_id} onChange={(e) => setF({ ...f, veiculo_id: e.target.value })}>
            <option value="">— sem caminhão —</option>
            {veiculos.map((v) => <option key={v.id} value={v.id}>{v.placa}{v.motorista ? ' · ' + v.motorista : ''}</option>)}
          </select>
        </Campo>
        {!f.veiculo_id && <p className="pequeno txt-alerta">Sem caminhão, a rota fica guardada mas não aparece para o motorista.</p>}
      </div>
    </Modal>
  );
}

// ============================================================ rotas salvas
function RotasSalvas({ aoAbrir }) {
  const toast = useToast();
  const dialog = useDialog();
  const [data, setData] = useState(hojeISO());
  const lista = useCarregar(() => get('/rotas' + qs({ data })), [data]);
  const abrir = async (id) => { try { aoAbrir(await get(`/rotas/${id}`)); } catch (e) { toast(e.message, 'ERRO'); } };
  const excluir = async (r) => {
    const ok = await dialog({ titulo: 'Excluir rota?', mensagem: `Excluir a rota “${r.titulo || 'Nº ' + r.id}”? As entregas já confirmadas continuam no histórico do caminhão.`, confirmar: 'Excluir', cancelar: 'Voltar', tom: 'erro' });
    if (!ok) return;
    try { await post(`/rotas/${r.id}/excluir`); toast('Rota excluída'); lista.recarregar(true); } catch (e) { toast(e.message, 'ERRO'); }
  };
  return (
    <Cartao titulo="📁 Rotas salvas" descricao="Rotas guardadas para cada caminhão. O motorista abre a rota do dia na tela Minha viagem e confirma cada entrega."
      acoes={<label className="rt-filtro-dia">Dia <input type="date" value={data} onChange={(e) => setData(e.target.value)} /> {data && <button className="btn btn-leve btn-p" onClick={() => setData('')}>Todos os dias</button>}</label>}
      semPadding>
      <ErroBox erro={lista.erro} />
      {lista.carregando && !lista.dados ? <Carregando /> : !lista.dados?.length ? (
        <Vazio icone="📁" titulo={data ? `Nenhuma rota salva para ${fmtDia(data)}` : 'Nenhuma rota salva'}>Calcule uma rota em “Montar rota” e toque em “Salvar rota”.</Vazio>
      ) : (
        <div className="tabela-rolagem sem-borda">
          <table className="tabela">
            <thead><tr><th>Dia</th><th>Caminhão</th><th>Rota</th><th className="num">Entregas</th><th className="num">Km</th><th className="num">Tempo</th><th className="num">Custo</th><th></th></tr></thead>
            <tbody>
              {lista.dados.map((r) => (
                <tr key={r.id}>
                  <td>{fmtDia(r.data)}</td>
                  <td>{r.placa ? <b>{r.placa}</b> : <span className="muted">—</span>}</td>
                  <td>{r.titulo || `Rota Nº ${r.id}`}<div className="pequeno muted">por {r.usuario || '—'}</div></td>
                  <td className="num"><span className={'chip ' + (r.entregues >= r.paradas ? 'verde' : r.entregues ? 'azul' : '')}>{r.entregues}/{r.paradas}</span></td>
                  <td className="num">{fmtKm(r.distancia_m)}</td>
                  <td className="num">{fmtDuracao(r.duracao_total_s)}</td>
                  <td className="num">{fmtReais(r.custo_total)}</td>
                  <td className="rt-acoes-linha"><button className="btn btn-leve btn-p" onClick={() => abrir(r.id)}>Abrir</button><button className="btn btn-leve btn-p" onClick={() => excluir(r)} aria-label={`Excluir rota ${r.id}`}>Excluir</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Cartao>
  );
}

// ============================================================ endereço dos clientes
function EnderecosClientes({ aoMudar }) {
  const lista = useCarregar(() => get('/rotas/clientes'), []);
  const [busca, setBusca] = useState(''), [so, setSo] = useState('');
  const [edit, setEdit] = useState(null);
  const todos = lista.dados || [];
  const semLugar = todos.filter((c) => c.lat == null).length;
  const filtrados = todos.filter((c) => (!busca || (c.nome + ' ' + (c.codigo || '') + ' ' + (c.cidade || '')).toUpperCase().includes(busca.toUpperCase())) && (so !== 'sem' || c.lat == null));
  return (
    <>
      <Ajuda id="rotas-enderecos" passos={[
        'Abra o cliente, digite o CEP e toque em “Buscar CEP”: rua, bairro e cidade vêm sozinhos. Complete o número.',
        'Toque em “Achar no mapa”. Confira o alfinete: se não estiver na porta do cliente, arraste até o lugar certo (ou toque no mapa).',
        'Outra forma: no Google Maps do celular, abra o lugar do cliente, toque em “Compartilhar” e cole o link aqui.',
      ]}>É feito uma vez por cliente. Depois disso, ele entra nas rotas sozinho quando aparece num carregamento.</Ajuda>
      <div className="filtros">
        <Campo rotulo="Buscar cliente"><input className="busca" placeholder="Nome, código ou cidade" value={busca} onChange={(e) => setBusca(e.target.value)} /></Campo>
        <Campo rotulo="Mostrar"><select value={so} onChange={(e) => setSo(e.target.value)}><option value="">Todos os clientes</option><option value="sem">Só os sem lugar no mapa ({semLugar})</option></select></Campo>
      </div>
      <ErroBox erro={lista.erro} />
      <Cartao semPadding>
        {lista.carregando && !lista.dados ? <Carregando /> : !filtrados.length ? <Vazio icone="📍" titulo="Nenhum cliente encontrado" /> : (
          <div className="tabela-rolagem sem-borda">
            <table className="tabela">
              <thead><tr><th>Cliente</th><th>Endereço</th><th>No mapa</th><th></th></tr></thead>
              <tbody>
                {filtrados.map((c) => (
                  <tr key={c.id} className={c.lat == null ? 'linha-alerta' : ''}>
                    <td><b>{c.nome}</b><div className="pequeno muted">{c.codigo}</div></td>
                    <td>{enderecoDoCliente(c) || <span className="muted">—</span>}{c.cep && <div className="pequeno muted">CEP {c.cep.replace(/^(\d{5})(\d{3})$/, '$1-$2')}</div>}</td>
                    <td>{c.lat != null ? <a className="chip verde" href={noGoogleMaps(c.lat, c.lon)} target="_blank" rel="noopener noreferrer">📍 no mapa</a> : <span className="chip amarelo">falta</span>}</td>
                    <td><button className="btn btn-leve btn-p" onClick={() => setEdit(c)}>{c.lat == null ? 'Cadastrar' : 'Editar'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Cartao>
      {edit && <EnderecoModal cliente={edit} onFechar={(c) => { setEdit(null); if (c) { lista.recarregar(true); aoMudar(); } }} />}
    </>
  );
}

/** Mapa com alfinete para marcar um lugar: toque no mapa, arraste o alfinete ou cole o link do Google Maps */
function EscolherLugar({ lugar, aoMudar, foco = 0, altura = 300 }) {
  const toast = useToast();
  const [link, setLink] = useState('');
  const [focoLocal, setFocoLocal] = useState(0);
  const colar = async () => {
    try { const c = await post('/geo/link', { texto: link }); aoMudar({ lat: c.lat, lon: c.lon }); setLink(''); setFocoLocal((x) => x + 1); toast('Lugar do link marcado no mapa'); }
    catch (e) { toast(e.message, 'ERRO'); }
  };
  const marc = lugar ? [{ id: 'alfinete', lat: lugar.lat, lon: lugar.lon, tipo: 'alfinete', rotulo: '📍', titulo: 'Arraste para ajustar', aoArrastar: (lat, lon) => aoMudar({ lat, lon }) }] : [];
  return (
    <div className="rt-escolher">
      <Mapa marcadores={marc} aoClicar={(lat, lon) => aoMudar({ lat, lon })} enquadrar={`${foco}-${focoLocal}`} altura={altura} zoomUmPonto={17}
        centro={lugar ? [lugar.lat, lugar.lon] : undefined} zoom={17} rotulo="Mapa para marcar o lugar" />
      <p className="pequeno muted">{lugar ? `Marcado: ${lugar.lat.toFixed(5)}, ${lugar.lon.toFixed(5)} — arraste o alfinete ou toque no mapa para ajustar.` : 'Toque no mapa no lugar certo, ou cole o link do Google Maps abaixo.'}</p>
      <div className="rt-linha">
        <input value={link} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && link.trim() && colar()} placeholder="Cole o link do Google Maps do lugar" aria-label="Link do Google Maps" />
        <button className="btn btn-leve" disabled={!link.trim()} onClick={colar}>Usar link</button>
      </div>
    </div>
  );
}

function EnderecoModal({ cliente, onFechar }) {
  const toast = useToast();
  const [f, setF] = useState({ cep: cliente.cep || '', logradouro: cliente.logradouro || '', numero: cliente.numero || '', bairro: cliente.bairro || '', cidade: cliente.cidade || '', uf: cliente.uf || '' });
  const [lugar, setLugar] = useState(temLugar(cliente) ? { lat: cliente.lat, lon: cliente.lon } : null);
  const [aviso, setAviso] = useState(null), [opcoes, setOpcoes] = useState([]), [foco, setFoco] = useState(0), [ocupado, setOcupado] = useState('');
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const buscarCep = async () => {
    setOcupado('cep');
    try {
      const c = await get('/geo/cep/' + f.cep.replace(/\D/g, ''));
      setF((x) => ({ ...x, cep: c.cep, logradouro: c.logradouro || x.logradouro, bairro: c.bairro || x.bairro, cidade: c.cidade || x.cidade, uf: c.uf || x.uf }));
      toast('Endereço do CEP preenchido. Complete o número.');
    } catch (e) { toast(e.message, 'ERRO'); } finally { setOcupado(''); }
  };
  const acharNoMapa = async () => {
    setOcupado('mapa'); setAviso(null); setOpcoes([]);
    try {
      const r = await get('/geo/endereco' + qs({ logradouro: f.logradouro, numero: f.numero, bairro: f.bairro, cidade: f.cidade, uf: f.uf }));
      if (!r.lugares.length) { setAviso({ tom: 'alerta', t: 'Não achei esse endereço no mapa. Confira a cidade, toque no mapa no lugar certo ou cole o link do Google Maps.' }); return; }
      setLugar({ lat: r.lugares[0].lat, lon: r.lugares[0].lon }); setFoco((x) => x + 1);
      if (r.lugares.length > 1 && !r.aproximado) setOpcoes(r.lugares);
      setAviso(r.aproximado
        ? { tom: 'alerta', t: 'Achei só a cidade, não a rua. Arraste o alfinete até a porta do cliente (ou cole o link do Google Maps).' }
        : { tom: 'info', t: 'Confira se o alfinete está na porta do cliente. Se não estiver, arraste até o lugar certo.' });
    } catch (e) { toast(e.message, 'ERRO'); } finally { setOcupado(''); }
  };
  const salvar = async () => {
    setOcupado('salvar');
    try { const r = await put(`/rotas/clientes/${cliente.id}`, { ...f, lat: lugar?.lat ?? null, lon: lugar?.lon ?? null }); toast('Endereço salvo'); onFechar(r); }
    catch (e) { toast(e.message, 'ERRO'); setOcupado(''); }
  };
  return (
    <Modal titulo={`Endereço de ${cliente.nome}`} largo onFechar={() => onFechar(null)}
      rodape={<><button className="btn btn-leve" onClick={() => onFechar(null)}>Cancelar</button><button className="btn btn-primario" disabled={!!ocupado} onClick={salvar}>{ocupado === 'salvar' ? 'Salvando…' : 'Salvar endereço'}</button></>}>
      <div className="rt-endereco">
        <div className="form">
          <div className="rt-linha rt-linha-fim">
            <Campo rotulo="CEP"><input inputMode="numeric" value={f.cep} onChange={set('cep')} onKeyDown={(e) => e.key === 'Enter' && buscarCep()} placeholder="00000-000" /></Campo>
            <button className="btn btn-leve" disabled={f.cep.replace(/\D/g, '').length !== 8 || !!ocupado} onClick={buscarCep}>{ocupado === 'cep' ? 'Buscando…' : 'Buscar CEP'}</button>
          </div>
          <div className="rt-rua">
            <Campo rotulo="Rua"><input value={f.logradouro} onChange={set('logradouro')} /></Campo>
            <Campo rotulo="Número"><input value={f.numero} onChange={set('numero')} /></Campo>
          </div>
          <Campo rotulo="Bairro"><input value={f.bairro} onChange={set('bairro')} /></Campo>
          <div className="rt-rua">
            <Campo rotulo="Cidade"><input value={f.cidade} onChange={set('cidade')} /></Campo>
            <Campo rotulo="UF"><input value={f.uf} maxLength={2} onChange={set('uf')} /></Campo>
          </div>
          <button className="btn btn-primario" disabled={!f.cidade.trim() || !!ocupado} onClick={acharNoMapa}>{ocupado === 'mapa' ? 'Procurando no mapa…' : '📍 Achar no mapa'}</button>
          {aviso && <div className={'rt-aviso ' + aviso.tom}>{aviso.t}</div>}
          {opcoes.length > 0 && (
            <div className="rt-opcoes-lugar"><span className="pequeno muted">Outros lugares com esse endereço:</span>
              {opcoes.map((l, i) => <button key={i} className="btn btn-leve btn-p" onClick={() => { setLugar({ lat: l.lat, lon: l.lon }); setFoco((x) => x + 1); }}>{nomeCurto(l.nome)}</button>)}
            </div>
          )}
        </div>
        <EscolherLugar lugar={lugar} aoMudar={setLugar} foco={foco} altura={320} />
      </div>
    </Modal>
  );
}

// ============================================================ caminhões
function Caminhoes({ podeEditar, aoMudar }) {
  const lista = useCarregar(() => get('/veiculos?todos=1'), []);
  const [edit, setEdit] = useState(null);
  return (
    <Cartao titulo="🚛 Caminhões" semPadding descricao="Eixos entram no valor do pedágio, o consumo no diesel. O link do rastreador (ex.: o do localizador do Google, onde ficam as tags) abre com um toque no Rastreamento."
      acoes={podeEditar && <button className="btn btn-primario btn-p" onClick={() => setEdit({})}>+ Novo caminhão</button>}>
      <ErroBox erro={lista.erro} />
      {!podeEditar && <p className="pequeno muted rt-pad">Só a gestão cadastra e altera caminhões.</p>}
      {lista.carregando && !lista.dados ? <Carregando /> : !lista.dados?.length ? (
        <Vazio icone="🚛" titulo="Nenhum caminhão cadastrado" acao={podeEditar && <button className="btn btn-primario" onClick={() => setEdit({})}>Cadastrar o primeiro</button>}>Cadastre a placa, os eixos e o consumo de cada caminhão.</Vazio>
      ) : (
        <div className="tabela-rolagem sem-borda">
          <table className="tabela">
            <thead><tr><th>Placa</th><th>Caminhão</th><th className="num">Eixos</th><th className="num">Consumo</th><th>Motorista</th><th>Medidas</th><th>Rastreador</th><th>Situação</th>{podeEditar && <th></th>}</tr></thead>
            <tbody>
              {lista.dados.map((v) => (
                <tr key={v.id}>
                  <td><b>{v.placa}</b></td>
                  <td>{v.descricao || <span className="muted">—</span>}</td>
                  <td className="num">{v.eixos}</td>
                  <td className="num">{v.consumo_km_l ? `${virgula(v.consumo_km_l)} km/l` : <span className="muted">—</span>}</td>
                  <td>{v.motorista || <span className="muted">—</span>}{v.telefone && <div className="pequeno muted">📱 {fmtTelefone(v.telefone)}</div>}</td>
                  <td className="pequeno">{[v.altura_m && `${virgula(v.altura_m)} m alt.`, v.peso_t && `${virgula(v.peso_t)} t`].filter(Boolean).join(' · ') || <span className="muted">—</span>}</td>
                  <td>{v.link_rastreador ? <a href={v.link_rastreador} target="_blank" rel="noopener noreferrer">abrir</a> : <span className="muted">—</span>}</td>
                  <td>{v.ativo ? <span className="chip verde">Ativo</span> : <span className="chip">Inativo</span>}</td>
                  {podeEditar && <td><button className="btn btn-leve btn-p" onClick={() => setEdit(v)}>Editar</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <VeiculoModal v={edit} onFechar={(ok) => { setEdit(null); if (ok) { lista.recarregar(true); aoMudar(); } }} />}
    </Cartao>
  );
}

function VeiculoModal({ v, onFechar }) {
  const toast = useToast();
  const novo = !v.id;
  const [f, setF] = useState({
    placa: v.placa || '', descricao: v.descricao || '', eixos: String(v.eixos || 2), consumo_km_l: virgula(v.consumo_km_l), motorista: v.motorista || '',
    telefone: v.telefone ? fmtTelefone(v.telefone) : '', link_rastreador: v.link_rastreador || '', ativo: v.ativo !== false,
    altura_m: virgula(v.altura_m), largura_m: virgula(v.largura_m), comprimento_m: virgula(v.comprimento_m), peso_t: virgula(v.peso_t), peso_eixo_t: virgula(v.peso_eixo_t),
  });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const salvar = async () => {
    try {
      if (novo) await post('/veiculos', f); else await put(`/veiculos/${v.id}`, f);
      toast('Caminhão salvo'); onFechar(true);
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  return (
    <Modal titulo={novo ? 'Novo caminhão' : `Caminhão ${v.placa}`} onFechar={() => onFechar(false)}
      rodape={<><button className="btn btn-leve" onClick={() => onFechar(false)}>Cancelar</button><button className="btn btn-primario" disabled={!f.placa.trim()} onClick={salvar}>Salvar</button></>}>
      <div className="form">
        <Campo rotulo="Placa" dica="com ou sem traço; é a identificação do caminhão no app de rastreamento"><input value={f.placa} onChange={set('placa')} placeholder="ABC1D23" autoFocus={novo} /></Campo>
        <Campo rotulo="Descrição"><input value={f.descricao} onChange={set('descricao')} placeholder="ex.: Truck baú, 3/4" /></Campo>
        <div className="rt-2">
          <Campo rotulo="Eixos" dica="conte os eixos do caminhão (e da carreta, se tiver)">
            <select value={f.eixos} onChange={set('eixos')}>{[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n} eixos</option>)}</select>
          </Campo>
          <Campo rotulo="Consumo médio (km por litro)" dica="carregado; ex.: 3,5"><input inputMode="decimal" value={f.consumo_km_l} onChange={set('consumo_km_l')} /></Campo>
        </div>
        <div className="rt-2">
          <Campo rotulo="Motorista"><input value={f.motorista} onChange={set('motorista')} /></Campo>
          <Campo rotulo="Celular do motorista" dica="para mandar a rota pelo WhatsApp"><input value={f.telefone} onChange={set('telefone')} placeholder="(47) 99999-1234" inputMode="tel" autoComplete="off" /></Campo>
        </div>
        <fieldset className="rt-medidas">
          <legend>Medidas e peso do caminhão (opcional)</legend>
          <p className="pequeno muted">Com a chave grátis do OpenRouteService, a rota desvia de viadutos baixos, pontes e ruas onde o caminhão não passa.</p>
          <div className="rt-3">
            <Campo rotulo="Altura (m)"><input inputMode="decimal" value={f.altura_m} onChange={set('altura_m')} placeholder="ex.: 4,2" /></Campo>
            <Campo rotulo="Largura (m)"><input inputMode="decimal" value={f.largura_m} onChange={set('largura_m')} placeholder="ex.: 2,6" /></Campo>
            <Campo rotulo="Comprimento (m)"><input inputMode="decimal" value={f.comprimento_m} onChange={set('comprimento_m')} placeholder="ex.: 12" /></Campo>
          </div>
          <div className="rt-2">
            <Campo rotulo="Peso total carregado (t)"><input inputMode="decimal" value={f.peso_t} onChange={set('peso_t')} placeholder="ex.: 16" /></Campo>
            <Campo rotulo="Maior peso por eixo (t)"><input inputMode="decimal" value={f.peso_eixo_t} onChange={set('peso_eixo_t')} placeholder="ex.: 6" /></Campo>
          </div>
        </fieldset>
        <Campo rotulo="Link do rastreador (opcional)" dica="abre com um toque no Rastreamento (Rastreador ↗)">
          <input value={f.link_rastreador} onChange={set('link_rastreador')} placeholder={LOCALIZADOR_GOOGLE} inputMode="url" />
        </Campo>
        {!f.link_rastreador.trim() && (
          <button type="button" className="btn btn-leve btn-p rt-usar-google" onClick={() => setF((x) => ({ ...x, link_rastreador: LOCALIZADOR_GOOGLE }))}>
            Usar o localizador do Google (tags)
          </button>
        )}
        <label className="check-linha"><input type="checkbox" checked={f.ativo} onChange={set('ativo')} /> Caminhão em uso</label>
      </div>
    </Modal>
  );
}

// ============================================================ pedágios
const perto = (a, b) => { const kx = 111320 * Math.cos((a.lat * Math.PI) / 180); return Math.hypot((a.lon - b.lon) * kx, (a.lat - b.lat) * 110540); };
function agruparPracas(cabines) {
  const grupos = [];
  for (const c of cabines) {
    const g = grupos.find((x) => perto(x, c) < 1000);
    if (g) { g.cabines.push(c.osm_id); g.nome = g.nome || c.nome; if (g.valor_eixo == null && c.valor_eixo != null) g.valor_eixo = c.valor_eixo; g.ignorar = g.ignorar || c.ignorar; }
    else grupos.push({ ...c, cabines: [c.osm_id] });
  }
  return grupos;
}
function Pedagios() {
  const lista = useCarregar(() => get('/pedagios'), []);
  const grupos = useMemo(() => agruparPracas(lista.dados || []), [lista.dados]);
  const falta = grupos.filter((g) => g.valor_eixo == null && !g.ignorar).length;
  return (
    <Cartao titulo="💰 Praças de pedágio" semPadding
      descricao="As praças aparecem aqui quando passam numa rota calculada (o mapa do OpenStreetMap diz onde ficam, mas não o preço). Informe o valor por eixo — é a tarifa do carro; caminhão paga esse valor × número de eixos.">
      <ErroBox erro={lista.erro} />
      {falta > 0 && <div className="rt-aviso alerta rt-pad">{falta} praça(s) sem valor. Veja a tarifa de carro no site da concessionária (ou toque em “ver tarifa”) e informe aqui.</div>}
      {lista.carregando && !lista.dados ? <Carregando /> : !grupos.length ? (
        <Vazio icone="💰" titulo="Nenhuma praça ainda">Calcule uma rota que passe por pedágio: as praças do caminho aparecem aqui.</Vazio>
      ) : (
        <div className="tabela-rolagem sem-borda">
          <table className="tabela rt-pedagios">
            <thead><tr><th>Praça</th><th>Por eixo (R$)</th><th>Cobrar?</th><th>Atualizado</th></tr></thead>
            <tbody>{grupos.map((g) => <LinhaPraca key={g.cabines.join('-')} g={g} aoSalvar={() => lista.recarregar(true)} />)}</tbody>
          </table>
        </div>
      )}
    </Cartao>
  );
}
function LinhaPraca({ g, aoSalvar }) {
  const toast = useToast();
  const [valor, setValor] = useState(centavosCampo(g.valor_eixo));
  const [nome, setNome] = useState(g.nome || '');
  const gravar = async (mud = {}) => {
    const v = num(valor);
    if (valor.trim() && v == null) { toast('Valor inválido. Use só números, ex.: 7,40', 'ERRO'); return; }
    try {
      await put('/pedagios', { cabines: g.cabines, nome: nome.trim() || null, valor_eixo: v, ignorar: 'ignorar' in mud ? mud.ignorar : g.ignorar, lat: g.lat, lon: g.lon });
      toast('Praça atualizada'); aoSalvar();
    } catch (e) { toast(e.message, 'ERRO'); }
  };
  const mudou = num(valor) !== g.valor_eixo || (nome.trim() || null) !== (g.nome || null);
  return (
    <tr className={g.valor_eixo == null && !g.ignorar ? 'linha-alerta' : ''}>
      <td><input className="rt-nome-praca" value={nome} placeholder="Praça de pedágio" aria-label="Nome da praça" onChange={(e) => setNome(e.target.value)} />
        <div className="pequeno"><a href={noGoogleMaps(g.lat, g.lon)} target="_blank" rel="noopener noreferrer">ver no mapa</a>
          {nome && <> · <a href={`https://www.google.com/search?q=${encodeURIComponent('tarifa pedágio ' + nome)}`} target="_blank" rel="noopener noreferrer">ver tarifa</a></>}</div></td>
      <td><div className="rt-linha"><input className="rt-valor" inputMode="decimal" value={valor} placeholder="informe" aria-label={`Valor por eixo em ${nome || 'praça'}`} onChange={(e) => setValor(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && mudou && gravar()} />
        <button className="btn btn-leve btn-p" disabled={!mudou} onClick={() => gravar()}>Salvar</button></div></td>
      <td><label className="rt-check"><input type="checkbox" checked={!g.ignorar} onChange={(e) => gravar({ ignorar: !e.target.checked })} /> cobra</label></td>
      <td className="pequeno muted">{g.atualizado_em ? new Date(g.atualizado_em).toLocaleDateString('pt-BR') : '—'}</td>
    </tr>
  );
}

// ============================================================ configurar
function Configurar({ cfg, aoSalvar }) {
  const toast = useToast();
  const [origem, setOrigem] = useState(cfg.origem ? { lat: cfg.origem.lat, lon: cfg.origem.lon } : null);
  const [nome, setNome] = useState(cfg.origem?.nome || 'Fábrica');
  const [endereco, setEndereco] = useState(cfg.origem?.endereco || '');
  const [busca, setBusca] = useState(''), [achados, setAchados] = useState([]), [foco, setFoco] = useState(0), [procurando, setProcurando] = useState(false);
  const [diesel, setDiesel] = useState(virgula(cfg.diesel));
  const [descarga, setDescarga] = useState(String(cfg.descarga_min ?? 30));
  const [chave, setChave] = useState('');
  const gravar = async (corpo, msg) => {
    try { await put('/rotas/config', corpo); toast(msg); aoSalvar(); return true; } catch (e) { toast(e.message, 'ERRO'); return false; }
  };
  const procurar = async () => {
    setProcurando(true); setAchados([]);
    try {
      if (pareceLink(busca)) { const c = await post('/geo/link', { texto: busca }); setOrigem({ lat: c.lat, lon: c.lon }); setFoco((x) => x + 1); return; }
      const r = await get('/geo/endereco' + qs({ texto: busca }));
      if (!r.lugares.length) toast('Não achei esse endereço. Coloque a cidade junto, ou toque no mapa.', 'ALERTA');
      else if (r.lugares.length === 1) { setOrigem({ lat: r.lugares[0].lat, lon: r.lugares[0].lon }); setEndereco(nomeCurto(r.lugares[0].nome)); setFoco((x) => x + 1); }
      else setAchados(r.lugares);
    } catch (e) { toast(e.message, 'ERRO'); } finally { setProcurando(false); }
  };
  return (
    <div className="grade-2">
      <Cartao titulo="🏭 Saída dos caminhões" descricao="De onde os caminhões saem (e para onde voltam). Todas as rotas começam aqui.">
        <div className="form">
          <Campo rotulo="Nome"><input value={nome} onChange={(e) => setNome(e.target.value)} /></Campo>
          <Campo rotulo="Procurar endereço" dica="rua, número e cidade — ou cole o link do Google Maps">
            <div className="rt-linha">
              <input value={busca} onChange={(e) => setBusca(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && busca.trim() && procurar()} placeholder="Ex.: Rua da Fábrica, 100, Gaspar SC" />
              <button className="btn btn-leve" disabled={!busca.trim() || procurando} onClick={procurar}>{procurando ? 'Procurando…' : 'Procurar'}</button>
            </div>
          </Campo>
          {achados.length > 0 && <ul className="rt-achados">{achados.map((l, i) => <li key={i}><button className="btn btn-leve btn-bloco" onClick={() => { setOrigem({ lat: l.lat, lon: l.lon }); setEndereco(nomeCurto(l.nome)); setAchados([]); setFoco((x) => x + 1); }}>📍 {l.nome}</button></li>)}</ul>}
          <EscolherLugar lugar={origem} aoMudar={setOrigem} foco={foco} altura={300} />
          <Campo rotulo="Endereço (para o roteiro impresso)"><input value={endereco} onChange={(e) => setEndereco(e.target.value)} /></Campo>
          <button className="btn btn-primario" disabled={!origem} onClick={() => gravar({ origem: { nome, endereco, lat: origem.lat, lon: origem.lon } }, 'Saída dos caminhões salva')}>Salvar saída</button>
        </div>
      </Cartao>
      <div>
        <Cartao titulo="⛽ Diesel e descarga">
          <div className="form">
            <Campo rotulo="Preço do diesel (R$ por litro)" dica="usado no custo da viagem; dá para trocar na hora de calcular"><input inputMode="decimal" value={diesel} onChange={(e) => setDiesel(e.target.value)} placeholder="ex.: 6,29" /></Campo>
            <Campo rotulo="Tempo de descarga em cada cliente (minutos)" dica="entra no horário de chegada dos clientes seguintes"><input inputMode="numeric" value={descarga} onChange={(e) => setDescarga(e.target.value)} /></Campo>
            <button className="btn btn-primario" onClick={() => gravar({ diesel: diesel.trim() ? diesel : null, descarga_min: descarga.trim() ? descarga : null }, 'Diesel e descarga salvos')}>Salvar</button>
          </div>
        </Cartao>
        <Cartao titulo="🚚 Rota de caminhão (grátis)" descricao="Sem chave, o caminho e o tempo são calculados como carro. Com a chave grátis do OpenRouteService, o cálculo é de caminhão.">
          {cfg.tem_chave_ors
            ? <div className="rt-aviso ok">✓ Chave cadastrada (termina em <b>{cfg.chave_ors_final}</b>). As rotas são calculadas como caminhão.</div>
            : <div className="rt-aviso">Sem chave: rotas calculadas como carro.</div>}
          <ol className="rt-passos">
            <li>Abra <a href="https://openrouteservice.org/dev/#/signup" target="_blank" rel="noopener noreferrer">openrouteservice.org</a> e crie uma conta grátis (nome e e-mail).</li>
            <li>No painel (Dashboard), copie a chave “Basic Key” — o plano grátis permite 2.000 rotas por dia.</li>
            <li>Cole aqui e salve.</li>
          </ol>
          <div className="form">
            <Campo rotulo="Chave do OpenRouteService"><input value={chave} onChange={(e) => setChave(e.target.value)} placeholder={cfg.tem_chave_ors ? 'cole uma chave nova para trocar' : 'cole a chave aqui'} autoComplete="off" spellCheck={false} /></Campo>
            <div className="linha-botoes">
              <button className="btn btn-primario" disabled={!chave.trim()} onClick={async () => { if (await gravar({ ors_chave: chave.trim() }, 'Chave salva: rotas de caminhão ligadas')) setChave(''); }}>Salvar chave</button>
              {cfg.tem_chave_ors && <button className="btn btn-leve" onClick={() => gravar({ ors_chave: '' }, 'Chave apagada: rotas como carro')}>Apagar chave</button>}
            </div>
          </div>
        </Cartao>
      </div>
    </div>
  );
}
