// Colar a posição de um caminhão (link do Google Maps, inclusive o link de rotas que sai do localizador do Google, coordenada
// ou mensagem de rastreador). Usado no Rastreamento e na aba Localizar tags.
import { useState } from 'react';
import { post } from '../api.js';
import { Campo, Modal, useToast } from './ui.jsx';
import { LOCALIZADOR_GOOGLE } from '../rotas-util.js';

export default function ColarPosicao({ v, onFechar }) {
  const toast = useToast();
  const [texto, setTexto] = useState('');
  const [gravando, setGravando] = useState(false);
  const enviar = async () => {
    setGravando(true);
    try { await post('/rastreamento/colar', { veiculo_id: v.id, texto }); toast(`Posição de ${v.placa} atualizada`); onFechar(true); }
    catch (e) { toast(e.message, 'ERRO'); setGravando(false); }
  };
  return (
    <Modal titulo={`Colar posição de ${v.placa}`} onFechar={() => onFechar(false)}
      rodape={<><button className="btn btn-leve" onClick={() => onFechar(false)}>Cancelar</button><button className="btn btn-primario" disabled={!texto.trim() || gravando} onClick={enviar}>{gravando ? 'Gravando…' : 'Usar esta localização'}</button></>}>
      <div className="form">
        <p className="pequeno">No <b>localizador do Google</b>, abra a tag do caminhão e toque em <b>Rotas</b> (ou Como chegar): o Google Maps abre com o caminho até ela. No menu <b>⋮</b>, toque em <b>Compartilhar rotas</b> e copie o link. Cole aqui — o sistema usa o ponto de chegada, que é onde a tag está.</p>
        <p className="pequeno muted">Vale também o link de um lugar no Google Maps, a coordenada (ex.: -26.93, -48.95) ou a mensagem de um rastreador com latitude e longitude.</p>
        <a className="btn btn-leve" href={v.link_rastreador || LOCALIZADOR_GOOGLE} target="_blank" rel="noopener noreferrer">{v.link_rastreador ? 'Abrir o localizador deste caminhão ↗' : 'Abrir o localizador do Google ↗'}</a>
        <Campo rotulo="Link do Google Maps ou coordenada"><textarea rows={3} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="https://maps.app.goo.gl/… ou -26.93, -48.95" autoFocus /></Campo>
      </div>
    </Modal>
  );
}
