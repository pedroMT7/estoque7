// Desenha uma etiqueta em ZPL (o .prn do ZebraDesigner) como imagem, sem internet: Zebrash (renderizador de ZPL em WebAssembly,
// pacote zpl-renderer-js). Roda num Worker porque o WebAssembly cria variáveis globais próprias e leva alguns segundos para abrir.
import { init, zplToBase64Async } from 'zpl-renderer-js/external';
import wasmUrl from 'zpl-renderer-js/wasm?url';

let pronto = null;
self.onmessage = async (e) => {
  const { id, zpl, largura, altura, dpmm } = e.data;
  try {
    // se a abertura falhar (ex.: sem internet para baixar o .wasm), a próxima etiqueta tenta de novo
    if (!pronto) pronto = init({ wasmUrl }).catch((err) => { pronto = null; throw err; });
    await pronto;
    const png = await zplToBase64Async(zpl, largura, altura, dpmm);
    self.postMessage({ id, png });
  } catch (err) {
    self.postMessage({ id, erro: String(err?.message || err) });
  }
};
