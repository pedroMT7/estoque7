import { io } from 'socket.io-client';
import { useEffect, useRef, useState } from 'react';
import { token } from './api.js';

let socket;
const ouvintes = new Set();
let desligarLocal = null;
export function conectar() {
  if (globalThis.__vjoyLocal) { // versão de teste: eventos vêm do servidor local no navegador
    desligarLocal?.();
    desligarLocal = globalThis.__vjoyLocal.aoMudar((e) => ouvintes.forEach((f) => f(e)));
    return null;
  }
  if (socket) socket.disconnect();
  socket = io({ path: '/socket.io', auth: { token: token() }, transports: ['websocket', 'polling'] });
  socket.on('mudou', (e) => ouvintes.forEach((f) => f(e)));
  socket.on('connect', () => ouvintes.forEach((f) => f({ url: '*reconectou' })));
  return socket;
}
/** Ouve TODA mudança na hora, mesmo com a tela escondida (a estação de etiquetas imprime atrás de outras janelas) */
export const aoMudarJa = (fn) => { ouvintes.add(fn); return () => ouvintes.delete(fn); };
export const desconectar = () => { desligarLocal?.(); desligarLocal = null; socket?.disconnect(); socket = null; };
export function useOnline() {
  const [on, setOn] = useState(!!globalThis.__vjoyLocal || !!socket?.connected);
  useEffect(() => {
    if (globalThis.__vjoyLocal || !socket) return;
    const a = () => setOn(true), b = () => setOn(false);
    socket.on('connect', a); socket.on('disconnect', b); setOn(socket.connected);
    return () => { socket?.off('connect', a); socket?.off('disconnect', b); };
  }, []);
  return on;
}
/**
 * Chama fn sempre que algum aparelho alterar dados. filtro: regex opcional sobre a URL.
 * Para gastar pouco tráfego (o plano grátis do servidor e do banco tem limite por mês):
 * - a primeira mudança atualiza a tela em 0,3 s; durante bipagens seguidas, no máximo 1 atualização a cada `intervalo`;
 * - tela escondida (outra aba, app minimizado, celular bloqueado) não atualiza: atualiza uma vez quando voltar a aparecer.
 * As telas de bipar já se atualizam sozinhas depois de cada leitura feita nelas.
 */
export function useAtualizacao(fn, filtro, intervalo = 10000) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => {
    let t = null, ultima = 0, pendente = false, evento = null;
    const escondida = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const rodar = () => {
      t = null;
      if (escondida()) { pendente = true; return; }
      pendente = false; ultima = Date.now(); ref.current(evento);
    };
    const h = (e) => {
      if (filtro && !filtro.test(e.url) && e.url !== '*reconectou') return;
      evento = e;
      if (escondida()) { pendente = true; return; }
      if (t) return; // já tem uma atualização marcada: esta mudança entra nela
      t = setTimeout(rodar, Math.max(300, ultima + intervalo - Date.now()));
    };
    const aoMostrar = () => { if (!escondida() && pendente && !t) t = setTimeout(rodar, 300); };
    ouvintes.add(h);
    document.addEventListener('visibilitychange', aoMostrar);
    return () => { ouvintes.delete(h); document.removeEventListener('visibilitychange', aoMostrar); clearTimeout(t); };
  }, [filtro, intervalo]);
}
