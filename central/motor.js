// Ponte entre a tela e o motor de contagem (que roda em motor-worker.js).

export class Motor {
  constructor(aoMudar) {
    this.aoMudar = aoMudar || (() => {});
    this.estado = { fase: 'desligado', texto: 'Motor desligado', modo: '', nucleos: 0, baixado: 0, total: 0, avisos: [] };
    this.espera = new Map();
    this.pronto = null;
  }

  // opcoes: { nucleos, semGpu }. Se o motor não ligar do jeito mais rápido, tenta de novo do jeito mais simples.
  ligar(opcoes) {
    if (this.pronto) return this.pronto;
    this.opcoes = opcoes || this.opcoes || {};
    this.pronto = this.tentar(this.opcoes).catch(erro => {
      if (this.opcoes.nucleos === 1 && this.opcoes.semGpu) throw erro;
      this.estado.avisos.push('Primeira tentativa falhou: ' + erro.message);
      this.operario && this.operario.terminate();
      this.opcoes = { nucleos: 1, semGpu: true };
      return this.tentar(this.opcoes);
    }).catch(erro => { this.muda({ fase: 'erro', texto: 'O motor não ligou: ' + erro.message }); throw erro; });
    return this.pronto;
  }

  tentar(opcoes) {
    return new Promise((ok, falha) => {
      this.operario = new Worker(new URL('./motor-worker.js', import.meta.url), { type: 'module' });
      this.operario.onerror = e => falha(new Error(e.message || 'erro ao carregar'));
      this.operario.onmessage = e => {
        const m = e.data;
        if (m.tipo === 'baixando') this.muda({ fase: 'baixando', baixado: m.feito, total: m.total, texto: `Baixando o motor: ${Math.round(m.feito / 1048576)} de ${Math.round(m.total / 1048576)} MB` });
        else if (m.tipo === 'preparando') this.muda({ fase: 'preparando', texto: 'Ligando o motor' });
        else if (m.tipo === 'aviso') this.estado.avisos.push(m.texto);
        else if (m.tipo === 'pronto') {
          const onde = m.modo === 'webgpu' ? 'placa de vídeo' : `processador, ${m.nucleos} ${m.nucleos === 1 ? 'núcleo' : 'núcleos'}`;
          this.muda({ fase: 'pronto', modo: m.modo, nucleos: m.nucleos, v: m.v, msLadrilho: m.msLadrilho, nucleo: m.nucleo, filtro: Boolean(m.filtro), texto: `Motor pronto (${onde})` });
          ok(this.estado);
        } else if (m.tipo === 'erro' && !m.id) falha(new Error(m.texto));
        else if (m.id && this.espera.has(m.id)) {
          const t = this.espera.get(m.id);
          if (m.tipo === 'andamento') t.andamento && t.andamento(m);
          else { this.espera.delete(m.id); m.tipo === 'contada' ? t.ok(m) : t.falha(new Error(m.tipo === 'parado' ? 'parado' : m.texto)); }
        }
      };
      this.operario.postMessage({ tipo: 'iniciar', opcoes });
    });
  }

  muda(p) { Object.assign(this.estado, p); this.aoMudar(this.estado); }

  // imagem: ImageBitmap da foto inteira. opcoes: { fator } (escala da foto). Devolve { soma, wd, hd, cel, fator, dens, pts, modo, ms }.
  async contar(id, imagem, opcoes, andamento) {
    await this.ligar();
    return new Promise((ok, falha) => {
      this.espera.set(id, { ok, falha, andamento });
      this.operario.postMessage({ tipo: 'contar', id, imagem, opcoes: opcoes || {} }, [imagem]);
    });
  }

  parar() { this.operario && this.operario.postMessage({ tipo: 'parar' }); }
}
