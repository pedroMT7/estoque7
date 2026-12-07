import { useState } from 'react';
import { get, post } from '../api.js';
import { Link } from 'react-router-dom';
import { Carregando, ErroBox, useCarregar, useToast, Cabecalho, Ajuda, Campo, Cartao, Vazio, Kpi } from '../components/ui.jsx';

export default function Ruas() {
  const toast = useToast();
  const { dados, carregando, erro, recarregar } = useCarregar(() => get('/localizacoes'), []);
  const [codigo, setCodigo] = useState(''), [descricao, setDescricao] = useState('');
  const [lote, setLote] = useState({ de: 1, ate: 10, prefixo: 'R-' });
  const criar = async (cod, desc) => post('/localizacoes', { codigo: cod, descricao: desc });
  const salvar = async (e) => { e.preventDefault(); try { await criar(codigo, descricao); setCodigo(''); setDescricao(''); recarregar(true); toast('Rua criada'); } catch (e) { toast(e.message, 'ERRO'); } };
  const criarLote = async () => {
    let n = 0;
    for (let i = +lote.de; i <= +lote.ate; i++) { try { await criar(lote.prefixo + String(i).padStart(2, '0')); n++; } catch {} }
    toast(`${n} rua(s) criadas`); recarregar(true);
  };
  const lista = dados || [];
  const totClientes = lista.reduce((a, r) => a + (+r.clientes || 0), 0);
  const totUn = lista.reduce((a, r) => a + (+r.unidades || 0), 0);
  const vazias = lista.filter((r) => !+r.clientes).length;
  const nome = (i) => lote.prefixo + String(i).padStart(2, '0');
  return (
    <div className="pagina">
      <Cabecalho icone="🛣️" titulo="Ruas"
        descricao="As ruas são os corredores do depósito. Cada cliente fica numa rua, e é lá que os produtos dele são guardados."
        acoes={<><Link className="btn btn-leve" to="/clientes">🏷️ Ligar clientes às ruas</Link><Link className="btn btn-leve" to="/etiquetas">🖨️ Etiquetas</Link></>} />
      <Ajuda id="ruas" passos={[
        'Crie as ruas do depósito: uma de cada vez ou várias de uma vez (ex.: R-01 a R-10).',
        'Na tela Clientes, escolha a rua de cada cliente.',
        'Imprima a etiqueta de cada rua (tela Etiquetas) e cole no corredor.',
      ]}>As ruas não podem ser apagadas por aqui. Se o código já existir, a rua não é criada de novo.</Ajuda>
      {dados && (
        <div className="kpis2">
          <Kpi icone="🛣️" rotulo="Ruas cadastradas" valor={lista.length} tom="azul" />
          <Kpi icone="🏷️" rotulo="Clientes nas ruas" valor={totClientes} dica={!lista.length ? 'nenhuma rua ainda' : vazias ? `${vazias} rua(s) sem cliente` : 'todas as ruas têm cliente'} tom="roxo" />
          <Kpi icone="📦" rotulo="Peças guardadas" valor={totUn.toLocaleString('pt-BR')} dica="somando todas as ruas" tom="verde" />
        </div>
      )}
      <div className="grade-2">
        <Cartao titulo="➕ Nova rua" descricao="Cadastre uma rua por vez.">
          <form className="form" onSubmit={salvar}>
            <Campo rotulo="Código da rua" dica="é o que vai na etiqueta, ex.: R-05"><input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="R-05" /></Campo>
            <Campo rotulo="Descrição" dica="opcional — ex.: corredor do fundo, lado esquerdo"><input value={descricao} onChange={(e) => setDescricao(e.target.value)} /></Campo>
            <button className="btn btn-primario" disabled={!codigo}>Criar rua</button>
          </form>
        </Cartao>
        <Cartao titulo="➕➕ Criar várias de uma vez" descricao="Gera uma sequência numerada. Ruas que já existem são puladas.">
          <div className="form">
            <div className="cad-lote">
              <Campo rotulo="Começo"><input value={lote.prefixo} onChange={(e) => setLote({ ...lote, prefixo: e.target.value })} /></Campo>
              <Campo rotulo="Do número"><input type="number" inputMode="numeric" value={lote.de} onChange={(e) => setLote({ ...lote, de: e.target.value })} /></Campo>
              <Campo rotulo="Até o número"><input type="number" inputMode="numeric" value={lote.ate} onChange={(e) => setLote({ ...lote, ate: e.target.value })} /></Campo>
            </div>
            <p className="muted pequeno">Vai criar: <b>{nome(lote.de)}</b>, … até <b>{nome(lote.ate)}</b></p>
            <button type="button" className="btn btn-leve" onClick={criarLote}>Criar {lote.prefixo}{String(lote.de).padStart(2, '0')} a {lote.prefixo}{String(lote.ate).padStart(2, '0')}</button>
          </div>
        </Cartao>
      </div>
      <ErroBox erro={erro} />
      <Cartao titulo="Ruas do depósito" descricao="Quantos clientes e quantas peças estão em cada rua agora." semPadding>
        {carregando && !dados ? <Carregando /> : !lista.length ? (
          <Vazio icone="🛣️" titulo="Nenhuma rua cadastrada">Crie a primeira rua no quadro “Nova rua” acima, ou várias de uma vez.</Vazio>
        ) : (
          <div className="tabela-rolagem cad-dentro"><table className="tabela"><thead><tr><th>Rua</th><th>Descrição</th><th className="num">Clientes</th><th className="num">Peças guardadas</th></tr></thead>
            <tbody>{lista.map((r) => <tr key={r.id}><td><span className="chip azul">📍 {r.codigo}</span></td><td>{r.descricao || <span className="muted">—</span>}</td><td className="num">{+r.clientes ? r.clientes : <span className="muted">nenhum</span>}</td><td className="num">{r.unidades}</td></tr>)}</tbody></table></div>
        )}
      </Cartao>
    </div>
  );
}
