// Localizar tags (pedido de 23/11/2026: "a parte localizar a tag dos caminhões, mesmo que seja uma aba de redirecionamento").
// As tags ficam no localizador do Google (Encontre meu dispositivo / Find Hub), que não deixa outros sistemas lerem a posição.
// Esta aba leva até o localizador com um toque e traz a posição de cada caminhão para o sistema (Colar posição).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api.js';
import { Cabecalho, Cartao, Carregando, ErroBox, Vazio, useCarregar } from '../components/ui.jsx';
import ColarPosicao from '../components/ColarPosicao.jsx';
import { APP_LOCALIZADOR_ANDROID, FONTES, LOCALIZADOR_GOOGLE, haQuanto } from '../rotas-util.js';
import '../estilo-rotas.css';

const ANDROID = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');

export default function LocalizarTags() {
  const frota = useCarregar(() => get('/rastreamento/frota'), []);
  const [colar, setColar] = useState(null);
  const [agora, setAgora] = useState(Date.now());
  const lista = frota.dados || [];
  return (
    <div className="pagina lt-pagina">
      <Cabecalho icone="📌" titulo="Localizar tags"
        descricao="As tags dos caminhões ficam no localizador do Google. Abra por aqui para ver onde cada caminhão está e, se quiser, traga a posição para o mapa do sistema." />

      <Cartao className="lt-abrir">
        <a className="btn btn-primario btn-bloco lt-botao" href={LOCALIZADOR_GOOGLE} target="_blank" rel="noopener noreferrer">📍 Abrir o localizador do Google ↗</a>
        {ANDROID && <a className="btn btn-leve btn-bloco" href={APP_LOCALIZADOR_ANDROID} target="_blank" rel="noopener noreferrer">Abrir no app do celular (Encontre meu dispositivo) ↗</a>}
        <p className="pequeno muted">Abre o localizador do Google numa aba nova. Entre com a conta Google em que as tags estão cadastradas.
          O Google não deixa outros sistemas lerem a posição das tags, por isso elas não aparecem sozinhas no mapa do sistema.</p>
      </Cartao>

      <Cartao titulo="🚛 Caminhões" semPadding
        descricao="A última posição que o sistema tem de cada caminhão. Para atualizar pela tag: Abrir no localizador → copie o link da posição → Colar posição.">
        <ErroBox erro={frota.erro} />
        {frota.carregando && !frota.dados ? <Carregando /> : !lista.length ? (
          <Vazio icone="🚛" titulo="Nenhum caminhão cadastrado">Cadastre os caminhões em Rotas de entrega → Caminhões (placa, eixos, motorista).</Vazio>
        ) : (
          <ul className="lt-lista">
            {lista.map((x) => (
              <li key={x.id} className="lt-item">
                <div className="lt-item-txt">
                  <span><b>{x.placa}</b>{x.descricao && <span className="muted pequeno"> · {x.descricao}</span>}</span>
                  <span className="pequeno">{x.motorista || 'motorista não informado'}</span>
                  <span className="pequeno muted">{x.registrado_em ? `📍 ${haQuanto(x.registrado_em, agora)} · ${FONTES[x.fonte] || x.fonte}` : 'sem posição no sistema ainda'}</span>
                </div>
                <div className="lt-item-botoes">
                  <a className="btn btn-leve btn-p" href={x.link_rastreador || LOCALIZADOR_GOOGLE} target="_blank" rel="noopener noreferrer">Abrir no localizador ↗</a>
                  <button className="btn btn-primario btn-p" onClick={() => setColar(x)}>Colar posição</button>
                  {x.lat != null && <Link className="btn btn-leve btn-p" to={`/rastreamento?veiculo=${x.id}`}>Ver no mapa</Link>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Cartao>

      <Cartao titulo="📋 Como trazer a posição da tag para o sistema">
        <ol className="pequeno rt-passos">
          <li>Toque em <b>Abrir no localizador</b> e abra a tag do caminhão.</li>
          <li>Toque em <b>Rotas</b> (ou Como chegar): o Google Maps abre com o caminho até a tag. No menu <b>⋮</b>, toque em <b>Compartilhar rotas</b> e copie o link.</li>
          <li>Volte aqui, toque em <b>Colar posição</b> no caminhão e cole. O sistema usa o ponto de chegada do link, que é onde a tag está, e o caminhão aparece no Rastreamento.</li>
        </ol>
        <p className="pequeno muted">A tag só se atualiza quando um celular Android passa perto dela. Para acompanhar a viagem em tempo real, o motorista usa a tela Minha viagem (ou o app grátis Traccar Client).</p>
      </Cartao>

      {colar && <ColarPosicao v={colar} onFechar={(ok) => { setColar(null); if (ok) { frota.recarregar(true); setAgora(Date.now()); } }} />}
    </div>
  );
}
