// Lê os dados gravados dentro da foto do drone (EXIF e bloco drone-dji do XMP).
// Tudo acontece neste computador: a foto não é enviada a lugar nenhum.
// Espelha o leitor do programa (contagem/fotos.py).

const TAMANHO = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const CAB_EXIF = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];            // "Exif\0\0"
const CAB_XMP = 'http://ns.adobe.com/xap/1.0/\u0000';

function texto(bytes, ini, fim) {
  let s = '';
  for (let i = ini; i < fim && bytes[i] !== 0; i++) s += String.fromCharCode(bytes[i]);
  return s.trim();
}

// Uma tabela de etiquetas do TIFF/EXIF: devolve { etiqueta: valor }
function lerTabela(dv, base, desloc, le) {
  const t = {};
  const fim = dv.byteLength;
  if (base + desloc + 2 > fim) return t;
  const n = dv.getUint16(base + desloc, le);
  for (let i = 0; i < n; i++) {
    const p = base + desloc + 2 + 12 * i;
    if (p + 12 > fim) break;
    const etiqueta = dv.getUint16(p, le), tipo = dv.getUint16(p + 2, le), quant = dv.getUint32(p + 4, le);
    const tam = (TAMANHO[tipo] || 0) * quant;
    if (!tam) continue;
    const pv = tam <= 4 ? p + 8 : base + dv.getUint32(p + 8, le);
    if (pv + tam > fim || pv < 0) continue;
    let v;
    if (tipo === 2) {
      v = texto(new Uint8Array(dv.buffer, dv.byteOffset + pv, quant), 0, quant);
    } else if (tipo === 5 || tipo === 10) {
      v = [];
      for (let k = 0; k < quant; k++) {
        const a = tipo === 5 ? dv.getUint32(pv + 8 * k, le) : dv.getInt32(pv + 8 * k, le);
        const b = tipo === 5 ? dv.getUint32(pv + 8 * k + 4, le) : dv.getInt32(pv + 8 * k + 4, le);
        v.push(b ? a / b : null);
      }
      if (quant === 1) v = v[0];
    } else if (tipo === 3 || tipo === 4 || tipo === 8 || tipo === 9 || tipo === 1 || tipo === 6) {
      v = [];
      for (let k = 0; k < Math.min(quant, 16); k++) {
        v.push(tipo === 3 ? dv.getUint16(pv + 2 * k, le) : tipo === 8 ? dv.getInt16(pv + 2 * k, le)
          : tipo === 4 ? dv.getUint32(pv + 4 * k, le) : tipo === 9 ? dv.getInt32(pv + 4 * k, le)
          : tipo === 1 ? dv.getUint8(pv + k) : dv.getInt8(pv + k));
      }
      if (quant === 1) v = v[0];
    } else continue;
    t[etiqueta] = v;
  }
  return t;
}

function graus(v, ref) {
  if (!Array.isArray(v) || v.length < 3 || v.some(x => x === null)) return null;
  const g = v[0] + v[1] / 60 + v[2] / 3600;
  return /^[SW]/i.test(String(ref || '')) ? -g : g;
}

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };

// Percorre os blocos do JPEG. Devolve o que achou e se chegou até a imagem.
function percorrer(bytes) {
  const r = { exif: null, xmp: '', largura: 0, altura: 0, completo: false };
  if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
  let p = 2;
  while (p + 4 <= bytes.length) {
    if (bytes[p] !== 0xFF) break;
    const m = bytes[p + 1];
    if (m === 0xFF) { p++; continue; }
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { p += 2; continue; }
    const tam = (bytes[p + 2] << 8) | bytes[p + 3];
    const ini = p + 4, fim = p + 2 + tam;
    if (m === 0xE1 && fim <= bytes.length) {
      if (CAB_EXIF.every((b, i) => bytes[ini + i] === b)) {
        r.exif = new DataView(bytes.buffer, bytes.byteOffset + ini + 6, tam - 8);
      } else {
        let cab = '';
        for (let i = 0; i < CAB_XMP.length; i++) cab += String.fromCharCode(bytes[ini + i]);
        if (cab === CAB_XMP) r.xmp = new TextDecoder('utf-8').decode(bytes.subarray(ini + CAB_XMP.length, fim));
      }
    }
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC && p + 9 <= bytes.length) {
      r.altura = (bytes[p + 5] << 8) | bytes[p + 6];
      r.largura = (bytes[p + 7] << 8) | bytes[p + 8];
    }
    if (m === 0xDA) { r.completo = true; break; }
    p = fim;
  }
  return r;
}

async function sha256(arquivo) {
  try {
    const d = await crypto.subtle.digest('SHA-256', await arquivo.arrayBuffer());
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch { return ''; }
}

// "2026:12:31 22:14:05" + "-03:00"  →  instante (ms). Sem fuso gravado, assume o horário de Brasília.
function instante(dataHora, fuso) {
  const m = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(dataHora || '');
  if (!m) return null;
  const f = /^([+-])(\d{2}):?(\d{2})$/.exec(fuso || '') || ['', '-', '03', '00'];
  const min = (f[1] === '-' ? -1 : 1) * (parseInt(f[2], 10) * 60 + parseInt(f[3], 10));
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - min * 60000;
}

export async function lerFoto(arquivo) {
  const f = {
    arquivo: arquivo.name, bytes: arquivo.size, sha256: '', largura: 0, altura: 0,
    fabricante: '', modelo: '', serie_aeronave: '', serie_camera: '', lente: '',
    focal_mm: null, focal_35mm: null, exposicao_s: null, abertura: null, iso: null,
    data_hora: '', fuso: '', quando: null,
    latitude: null, longitude: null, altura_rel_m: null, altitude_m: null,
    camera_inclinacao: null, camera_direcao: null, voo_direcao: null,
    dji: {}, avisos: [], tem_dados: false, jpeg: true,
  };
  let bytes = new Uint8Array(await arquivo.slice(0, 1 << 20).arrayBuffer());
  let r = percorrer(bytes);
  if (r && !r.completo && arquivo.size > bytes.length) {            // blocos grandes antes da imagem: lê mais
    bytes = new Uint8Array(await arquivo.slice(0, Math.min(arquivo.size, 24 << 20)).arrayBuffer());
    r = percorrer(bytes);
  }
  f.sha256 = await sha256(arquivo);
  if (!r) {
    f.jpeg = false;
    f.avisos.push('não é uma foto JPEG: os dados do drone não foram lidos');
    return f;
  }
  f.largura = r.largura; f.altura = r.altura;
  if (r.exif && r.exif.byteLength > 8) {
    const dv = r.exif;
    const le = dv.getUint16(0) === 0x4949;
    const base = lerTabela(dv, 0, dv.getUint32(4, le), le);
    const det = base[0x8769] ? lerTabela(dv, 0, base[0x8769], le) : {};
    const gps = base[0x8825] ? lerTabela(dv, 0, base[0x8825], le) : {};
    // foto gravada deitada com a ordem de girar (câmera em retrato): o navegador já abre girada, e a largura e a altura têm de ser as dela
    if (base[0x0112] >= 5 && base[0x0112] <= 8) [f.largura, f.altura] = [r.altura, r.largura];
    f.fabricante = String(base[0x010F] || '');
    f.modelo = String(base[0x0110] || '');
    f.serie_camera = String(det[0xA431] || '');
    f.lente = String(det[0xA434] || '');
    f.focal_mm = typeof det[0x920A] === 'number' ? det[0x920A] : null;
    f.focal_35mm = typeof det[0xA405] === 'number' ? det[0xA405] : null;
    f.exposicao_s = typeof det[0x829A] === 'number' ? det[0x829A] : null;
    f.abertura = typeof det[0x829D] === 'number' ? det[0x829D] : null;
    f.iso = typeof det[0x8827] === 'number' ? det[0x8827] : null;
    f.data_hora = String(det[0x9003] || base[0x0132] || '');
    f.fuso = String(det[0x9011] || det[0x9010] || '');
    f.latitude = graus(gps[2], gps[1]);
    f.longitude = graus(gps[4], gps[3]);
    if (typeof gps[6] === 'number') f.altitude_m = gps[5] === 1 ? -gps[6] : gps[6];
  }
  if (r.xmp) {
    for (const m of r.xmp.matchAll(/drone-dji:(\w+)\s*=\s*"([^"]*)"/g)) f.dji[m[1]] = m[2];
    for (const m of r.xmp.matchAll(/<drone-dji:(\w+)>([^<]*)<\/drone-dji:\w+>/g)) f.dji[m[1]] = m[2];
    const d = f.dji;
    f.serie_aeronave = d.DroneSerialNumber || d.SerialNumber || '';
    f.serie_camera = f.serie_camera || d.CameraSerialNumber || '';
    f.modelo = f.modelo || d.DroneModel || d.Model || '';
    f.altura_rel_m = num(d.RelativeAltitude);
    if (f.altitude_m === null) f.altitude_m = num(d.AbsoluteAltitude);
    f.camera_inclinacao = num(d.GimbalPitchDegree);
    f.camera_direcao = num(d.GimbalYawDegree);
    f.voo_direcao = num(d.FlightYawDegree);
    if (f.latitude === null) { f.latitude = num(d.GpsLatitude); f.longitude = num(d.GpsLongitude || d.GpsLongtitude); }
    // Com a câmera a prumo, a direção dela acompanha a do drone (nas fotos do Mavic 4 Pro a diferença foi de 15 graus). Alguns drones
    // gravam a da câmera virada ao contrário quando ela passa um pouco do prumo: a foto cairia de cabeça para baixo na planta, com um
    // lado da avenida no lugar do outro. Diferença perto de meia volta é isso, e é desvirada.
    if (f.camera_direcao !== null && f.voo_direcao !== null && f.camera_inclinacao !== null && f.camera_inclinacao <= -70) {
      const volta = g => ((g % 360) + 540) % 360 - 180, dif = Math.abs(volta(f.camera_direcao - f.voo_direcao));
      if (dif > 120) { f.camera_direcao = volta(f.camera_direcao + 180); f.avisos.push('a direção da câmera veio gravada ao contrário da do drone: foi desvirada. Confira a planta sobre a foto'); }
      else if (dif > 60) f.avisos.push(`a direção da câmera e a do drone diferem ${Math.round(dif)} graus: confira a planta sobre a foto`);
    }
  }
  // Fuso: quando a câmera não grava o fuso no lugar padrão, ele vem na data do bloco do fabricante (o Mavic 4 Pro do voo de teste
  // estava em +08:00, e a hora aparecia 11 horas adiantada). Se a hora do arquivo mostrar que o relógio era o de Brasília, vale Brasília.
  if (!f.fuso && r.xmp) {
    const c = /xmp:CreateDate\s*=\s*"(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})"/.exec(r.xmp);
    if (c && f.data_hora === `${c[1]}:${c[2]}:${c[3]} ${c[4]}`) {
      const zona = c[5] === 'Z' ? '+00:00' : c[5], daqui = instante(f.data_hora, '-03:00'), perto = Math.abs((arquivo.lastModified || 0) - daqui) < 5 * 60000;
      if (!perto) f.fuso = zona;
      if (!perto && instante(f.data_hora, zona) !== daqui) f.avisos.push(`relógio do drone no fuso ${zona}: a hora foi convertida para a de Brasília`);
    }
  }
  f.quando = instante(f.data_hora, f.fuso);
  // Sem fuso em lugar nenhum e com a hora no futuro: o relógio está adiantado. Se no fuso +08:00 (o do drone do voo de teste) a conta fecha, vale ele.
  const agora = Date.now() + 3 * 60000;
  if (!f.fuso && f.quando !== null && f.quando > agora) {
    const outra = instante(f.data_hora, '+08:00');
    if (outra <= agora) { f.fuso = '+08:00'; f.quando = outra; f.avisos.push('a hora gravada estava 11 horas no futuro (relógio do drone no fuso +08:00): foi convertida para a de Brasília'); }
    else f.avisos.push('a hora gravada na foto está no futuro: confira o relógio do drone');
  }
  f.tem_dados = Boolean(f.modelo || f.serie_aeronave || f.latitude !== null);
  if (!f.tem_dados) {
    f.avisos.push('sem dados da aeronave, da câmera e do GPS: o arquivo não é o original do drone');
  } else {
    if (!(f.serie_aeronave || f.serie_camera)) f.avisos.push('sem número de série');
    if (f.latitude === null) f.avisos.push('sem GPS');
    if (f.altura > f.largura && f.camera_inclinacao !== null) f.avisos.push('foto em pé: a câmera estava em retrato. Volte para a foto deitada e confira a planta sobre esta foto');
    if (!f.fuso) f.avisos.push('sem fuso horário gravado: conferir o relógio do drone');
    if (f.camera_inclinacao !== null && f.camera_inclinacao > -85) f.avisos.push(`câmera não estava apontada para baixo (${Math.round(f.camera_inclinacao)} graus)`);
    if (f.exposicao_s && f.exposicao_s > 1 / 60) f.avisos.push(`exposição lenta (1/${Math.round(1 / f.exposicao_s)} s): risco de borrão`);
  }
  return f;
}

// Distância em km entre dois pontos (para avisar foto tirada longe da avenida).
export function distanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * rad / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// O número da foto no nome do arquivo: DJI_20261226015536_0044_D.JPG é a 44; "foto 17 (1).jpg", uma cópia da 17. Data e hora no nome não são
// número de foto: 2026-12-29 20.35.10.jpg devolve null.
export function numeroDaFoto(nome) {
  let t = String(nome || '').split(/[\\/]/).pop().replace(/\.[a-z]{3,4}$/i, '').trim();
  for (let antes = ''; antes !== t;) { antes = t; t = t.replace(/\s*\(\d+\)$/, '').replace(/[\s_-]+(?:c[oó]pia|copy)(?:[\s_-]*\d+)?$/iu, '').trim(); }
  t = t.replace(/(?:20\d{12}|20\d{6}[\s_T-]?\d{6})(?:\d{3})?(?!\d)/g, ' ').replace(/(?<!\d)(?:20\d\d[-_.]\d\d[-_.]\d\d|\d\d[-_.]\d\d[-_.]20\d\d)(?!\d)/g, ' ').replace(/(?<!\d)\d{1,2}[.:h-]\d\d[.:m-]\d\d(?!\d)/gi, ' ').replace(/(?<!\d)20\d\d(?:0\d|1[0-2])(?:[0-2]\d|3[01])(?!\d)/g, ' ');
  const m = t.replace(/(?:[\s_-]+[a-z]+)+\s*$/i, '').match(/(\d+)\s*$/);
  return m && m[1].length <= 6 ? Number(m[1]) : null;
}
const natural = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
// Ordem das fotos: pelo número (17, 18, 100); sem número no nome, vão depois, em ordem natural do nome.
export function porNumero(a, b) {
  const x = numeroDaFoto(a), y = numeroDaFoto(b);
  return (x === null) - (y === null) || (x !== null ? x - y : 0) || natural.compare(a, b);
}
