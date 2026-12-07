// Melhor ordem das entregas (problema do caixeiro-viajante) a partir da matriz de tempo entre os lugares.
// Posição 0 da matriz = saída (fábrica); 1..n = clientes. "voltar" = o caminhão volta para a fábrica no fim.
// Até 11 clientes: resposta exata (programação dinâmica de Held-Karp, menos de 1 s). Acima: vizinho mais perto + melhoria 2-opt.
const SEM_CAMINHO = 1e9; // par sem rota no mapa: custo enorme, vai para o fim da fila

const custo = (m, i, j) => {
  const v = m[i]?.[j];
  return Number.isFinite(v) ? v : SEM_CAMINHO;
};

/** Custo total da sequência de clientes [a, b, c…] saindo da fábrica (e voltando, se voltar) */
export function custoDaOrdem(m, ordem, voltar) {
  let t = 0, antes = 0;
  for (const k of ordem) { t += custo(m, antes, k); antes = k; }
  if (voltar && ordem.length) t += custo(m, antes, 0);
  return t;
}

function heldKarp(m, n, voltar) {
  const total = 1 << n;
  const dp = new Float64Array(total * n).fill(Infinity);
  const pai = new Int8Array(total * n).fill(-1);
  for (let j = 0; j < n; j++) dp[(1 << j) * n + j] = custo(m, 0, j + 1);
  for (let mask = 1; mask < total; mask++) {
    for (let j = 0; j < n; j++) {
      if (!(mask & (1 << j))) continue;
      const atual = dp[mask * n + j];
      if (atual === Infinity) continue;
      for (let k = 0; k < n; k++) {
        if (mask & (1 << k)) continue;
        const prox = mask | (1 << k);
        const v = atual + custo(m, j + 1, k + 1);
        if (v < dp[prox * n + k]) { dp[prox * n + k] = v; pai[prox * n + k] = j; }
      }
    }
  }
  const cheio = total - 1;
  let melhor = Infinity, fim = 0;
  for (let j = 0; j < n; j++) {
    const v = dp[cheio * n + j] + (voltar ? custo(m, j + 1, 0) : 0);
    if (v < melhor) { melhor = v; fim = j; }
  }
  const ordem = [];
  let mask = cheio, j = fim;
  while (j >= 0) { ordem.push(j + 1); const p = pai[mask * n + j]; mask &= ~(1 << j); j = p; }
  return ordem.reverse();
}

function vizinhoMaisPerto(m, n) {
  const falta = new Set(Array.from({ length: n }, (_, i) => i + 1));
  const ordem = [];
  let atual = 0;
  while (falta.size) {
    let melhor = null, menor = Infinity;
    for (const k of falta) { const v = custo(m, atual, k); if (v < menor) { menor = v; melhor = k; } }
    ordem.push(melhor); falta.delete(melhor); atual = melhor;
  }
  return ordem;
}

function doisOpt(m, ordem, voltar) {
  let melhor = ordem.slice(), menor = custoDaOrdem(m, melhor, voltar), melhorou = true, voltas = 0;
  while (melhorou && voltas++ < 200) {
    melhorou = false;
    for (let i = 0; i < melhor.length - 1; i++) {
      for (let k = i + 1; k < melhor.length; k++) {
        const nova = melhor.slice(0, i).concat(melhor.slice(i, k + 1).reverse(), melhor.slice(k + 1));
        const v = custoDaOrdem(m, nova, voltar);
        if (v < menor - 1e-9) { melhor = nova; menor = v; melhorou = true; }
      }
    }
  }
  return melhor;
}

/** Ordem dos clientes (índices 1..n da matriz) com o menor tempo total */
export function melhorOrdem(m, voltar = true) {
  const n = m.length - 1;
  if (n <= 0) return [];
  if (n === 1) return [1];
  if (n <= 11) return heldKarp(m, n, voltar);
  return doisOpt(m, vizinhoMaisPerto(m, n), voltar);
}
