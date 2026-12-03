import type { PersonaVerificada } from './sesion.js';

const URL_LLAVES = 'https://www.googleapis.com/oauth2/v3/certs';
const LIMITE_COMPROBANTE = 16 * 1024;
const LIMITE_JWKS = 64 * 1024;
const LIMITE_LLAVES = 32;
const PLAZO_DESCARGA = 3_000;
const PLAZO_NONCE = 3_000;
const PAUSA_CAIDA = 5_000;
const PAUSA_KID_AUSENTE = 30_000;
const LIMITE_KIDS_AUSENTES = 256;
const VENTANA_REFRESCOS = 5_000;
const REFRESCOS_POR_VENTANA = 4;
const RESPALDO = 6 * 60 * 60 * 1000;
const ALGORITMO_RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const codificador = new TextEncoder();
const decodificador = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

type ConsumirNonce = (nonce: string) => boolean | Promise<boolean>;
type Objeto = Record<string, unknown>;
type Coleccion = { llaves: Map<string, CryptoKey>; vence: number };
type Descarga = { promesa: Promise<Coleccion | undefined> };

export type MotivoGoogle =
  | 'comprobante-invalido' | 'algoritmo-invalido' | 'llave-desconocida' | 'firma-invalida'
  | 'emisor-invalido' | 'destinatario-invalido' | 'vencimiento-invalido' | 'sujeto-invalido'
  | 'nonce-invalido' | 'google-no-disponible' | 'verificacion-no-disponible';

type Rechazo = { ok: false; motivo: MotivoGoogle };
export type ResultadoGoogle = Rechazo | { ok: true; persona: PersonaVerificada & { correoVerificado: boolean } };

function rechazar(motivo: MotivoGoogle): Rechazo {
  return { ok: false, motivo };
}

function objeto(valor: unknown): valor is Objeto {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function texto(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length > 0;
}

function identificador(valor: unknown): valor is string {
  return texto(valor) && valor.length <= 256;
}

function binario(parte: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(parte) || parte.length % 4 === 1) return;
  const base64 = parte.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = atob(base64);
  if (btoa(bytes).replace(/=+$/, '') !== base64) return;
  return Uint8Array.from(bytes, (byte) => byte.charCodeAt(0));
}

function leerParte(parte: string): Objeto | undefined {
  try {
    const bytes = binario(parte);
    const valor: unknown = bytes && JSON.parse(decodificador.decode(bytes));
    if (objeto(valor)) return valor;
  } catch { /* El comprobante no contiene JSON UTF-8 válido. */ }
}

async function leerJwks(respuesta: Response): Promise<unknown> {
  if (!respuesta.body) return;
  if (!respuesta.ok || Number(respuesta.headers.get('Content-Length')) > LIMITE_JWKS) {
    void respuesta.body.cancel().catch(() => {});
    return;
  }
  const lector = respuesta.body.getReader();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let total = 0;
  let contenido = '';
  let completo = false;
  try {
    for (;;) {
      const { value, done } = await lector.read();
      if (done) {
        completo = true;
        return JSON.parse(contenido + utf8.decode());
      }
      total += value.byteLength;
      if (total > LIMITE_JWKS) return;
      contenido += utf8.decode(value, { stream: true });
    }
  } finally {
    if (!completo) void lector.cancel().catch(() => {});
    lector.releaseLock();
  }
}

function segundos(directiva: string | null) {
  if (directiva === null) return;
  const partes = /^(?:"(\d+)"|(\d+))$/.exec(directiva.trim());
  if (partes) return Math.min(Number(partes[1] ?? partes[2]), 2 ** 31);
}

function vigencia(cabeceras: Headers, recibido: number) {
  let maxAge: number | undefined;
  let noStore = false;
  let revalidar = false;
  for (const directiva of (cabeceras.get('Cache-Control') ?? '').split(',')) {
    const [nombre, ...valor] = directiva.split('=');
    switch (nombre.trim().toLowerCase()) {
      case 'max-age': maxAge = maxAge === undefined ? segundos(valor.join('=')) ?? 0 : 0; break;
      case 'no-cache': revalidar = true; break;
      case 'no-store': noStore = true; break;
    }
  }
  const edad = segundos(cabeceras.get('Age')) ?? 0;
  const maximo = noStore ? 60 : revalidar ? 0 : maxAge ?? 60;
  return { vence: recibido + (maximo - edad) * 1000 };
}

async function importar(jwk: Objeto): Promise<CryptoKey | undefined> {
  const { kty, use, alg, n, e, key_ops } = jwk;
  if (kty !== 'RSA' || (use !== undefined && use !== 'sig') || (alg !== undefined && alg !== 'RS256') ||
      (key_ops !== undefined && (!Array.isArray(key_ops) || !key_ops.includes('verify'))) ||
      typeof n !== 'string' || n.length < 342 || n.length > 683 || !binario(n) ||
      !texto(e) || e.length > 8 || !binario(e)) return;
  try {
    const llave = await crypto.subtle.importKey('jwk', { kty, n, e }, ALGORITMO_RSA, false, ['verify']);
    if ((llave.algorithm as RsaHashedKeyAlgorithm).modulusLength >= 2048) return llave;
  } catch { /* Descarta entradas que Web Crypto no puede usar. */ }
}

async function descargar(pedir: typeof fetch, ahora: () => number, signal: AbortSignal): Promise<Coleccion | undefined> {
  try {
    const respuesta = await pedir(URL_LLAVES, { signal, redirect: 'error' });
    if (signal.aborted) {
      void respuesta.body?.cancel().catch(() => {});
      return;
    }
    const cache = vigencia(respuesta.headers, ahora());
    const jwks = await leerJwks(respuesta);
    if (!objeto(jwks) || !Array.isArray(jwks.keys) || jwks.keys.length > LIMITE_LLAVES) return;
    const llaves = new Map<string, CryptoKey>();
    for (const jwk of jwks.keys) {
      if (signal.aborted) return;
      if (!objeto(jwk) || !identificador(jwk.kid)) continue;
      const llave = await importar(jwk);
      if (!llave) continue;
      if (llaves.has(jwk.kid)) return;
      llaves.set(jwk.kid, llave);
    }
    if (llaves.size) return { llaves, ...cache };
  } catch { /* Un fallo de red o una colección ilegible no reemplazan las llaves guardadas. */ }
}

async function conPlazo<T>(promesa: Promise<T>, plazo: number, abortar?: () => void): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promesa, new Promise<undefined>((resolver) => {
      timer = setTimeout(() => { resolver(undefined); abortar?.(); }, plazo);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function cacheGoogle(pedir: typeof fetch, ahora: () => number) {
  let guardada: Coleccion | undefined;
  let activa: Descarga | undefined;
  let reintentarDesde: number | undefined;
  let primeraDescarga = true;
  let ventanaHasta = -Infinity;
  let refrescosSinLlave = 0;
  const ausentes = new Map<string, number>();
  const descargasContadas = new WeakSet<Coleccion>();

  function actualizarVentana(instante: number) {
    if (instante >= ventanaHasta) {
      ventanaHasta = instante + VENTANA_REFRESCOS;
      refrescosSinLlave = 0;
    }
  }

  function registrarAusencia(kid: string, coleccion: Coleccion) {
    const instante = ahora();
    actualizarVentana(instante);
    // Una descarga compartida ocupa un solo lugar, aunque la esperen varios pedidos.
    if (!descargasContadas.has(coleccion)) {
      descargasContadas.add(coleccion);
      refrescosSinLlave++;
    }
    const hasta = instante + PAUSA_KID_AUSENTE;
    if (ausentes.size >= LIMITE_KIDS_AUSENTES) ausentes.delete(ausentes.keys().next().value!);
    ausentes.set(kid, coleccion.vence > instante ? Math.min(hasta, coleccion.vence) : hasta);
  }

  function fallar(descarga: Descarga) {
    if (activa !== descarga) return;
    activa = undefined;
    reintentarDesde = ahora() + PAUSA_CAIDA;
  }

  async function actualizar() {
    if (activa) {
      const descarga = activa;
      // En Workers, el pedido dueño de fetch puede terminar antes que sus acompañantes.
      // Cada uno conserva su propio plazo y ninguno comparte el stream de la respuesta.
      const resultado = await conPlazo(descarga.promesa, PLAZO_DESCARGA);
      if (!resultado) fallar(descarga);
      return resultado;
    }
    const control = new AbortController();
    const descarga: Descarga = {
      promesa: conPlazo(descargar(pedir, ahora, control.signal), PLAZO_DESCARGA, () => control.abort()).then((nueva) => {
        if (activa !== descarga) return; // La descarga descartada no puede pisar una posterior.
        if (!nueva) {
          fallar(descarga);
          return;
        }
        activa = undefined;
        reintentarDesde = undefined;
        guardada = nueva;
        if (primeraDescarga) {
          descargasContadas.add(nueva); // La descarga inicial no es un refresco.
          primeraDescarga = false;
        }
        return nueva;
      }),
    };
    activa = descarga;
    return descarga.promesa;
  }

  return async function buscar(kid: string): Promise<CryptoKey | Rechazo> {
    const instante = ahora();
    const conocida = guardada?.llaves.get(kid);
    if (conocida && guardada && instante < guardada.vence) return conocida;
    if (!activa && !conocida && instante < (ausentes.get(kid) ?? -Infinity)) {
      return rechazar('llave-desconocida');
    }
    if (activa || reintentarDesde === undefined || instante >= reintentarDesde) {
      actualizarVentana(instante);
      if (!activa && !conocida && refrescosSinLlave >= REFRESCOS_POR_VENTANA) {
        // Todavía no se confirmó que la llave no exista. No contar este intento como inválido.
        return rechazar('google-no-disponible');
      }
      const nueva = await actualizar();
      if (nueva) {
        const llave = nueva.llaves.get(kid);
        if (llave) {
          ausentes.delete(kid);
          return llave;
        }
        registrarAusencia(kid, nueva);
        return rechazar('llave-desconocida');
      }
    }
    // Solo una descarga fallida permite recurrir a la última colección vencida.
    if (guardada && ahora() < guardada.vence + RESPALDO) {
      const llave = guardada.llaves.get(kid);
      if (llave) return llave;
    }
    return rechazar('google-no-disponible');
  };
}

export function crearVerificadorGoogle({
  cliente, consumirNonce, fetch: pedir = (url, opciones) => globalThis.fetch(url, opciones), ahora = Date.now,
}: {
  cliente: string;
  consumirNonce: ConsumirNonce;
  fetch?: typeof fetch;
  ahora?: () => number;
}): (comprobante: string, contexto?: { consumirNonce?: ConsumirNonce }) => Promise<ResultadoGoogle> {
  function reloj() {
    const instante = ahora();
    if (!Number.isFinite(instante)) throw new TypeError('Reloj inválido');
    return instante;
  }
  const buscar = cacheGoogle(pedir, reloj);

  return async function validar(comprobante, contexto) {
    try {
      if (!texto(cliente)) return rechazar('verificacion-no-disponible');
      if (!texto(comprobante) || comprobante.length > LIMITE_COMPROBANTE) return rechazar('comprobante-invalido');
      const partes = comprobante.split('.');
      if (partes.length !== 3) return rechazar('comprobante-invalido');
      const [h, p, f] = partes;
      const cabecera = leerParte(h);
      const cuerpo = leerParte(p);
      const firma = binario(f);
      if (!cabecera || !cuerpo || !firma || !identificador(cabecera.kid) ||
          cabecera.crit !== undefined || cabecera.b64 === false) return rechazar('comprobante-invalido');
      if (cabecera.alg !== 'RS256') return rechazar('algoritmo-invalido');
      const { iss, aud, exp, sub, nonce, email, email_verified } = cuerpo;
      if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') return rechazar('emisor-invalido');
      if (aud !== cliente) return rechazar('destinatario-invalido');
      if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= reloj() / 1000 - 30) {
        return rechazar('vencimiento-invalido');
      }
      if (!identificador(sub)) return rechazar('sujeto-invalido');
      if (!texto(nonce)) return rechazar('nonce-invalido');

      const llave = await buscar(cabecera.kid);
      if ('ok' in llave) return llave;
      const { modulusLength } = llave.algorithm as RsaHashedKeyAlgorithm;
      if (firma.length !== Math.ceil(modulusLength / 8) ||
          !await crypto.subtle.verify(ALGORITMO_RSA.name, llave, firma, codificador.encode(`${h}.${p}`))) {
        return rechazar('firma-invalida');
      }
      if (exp <= reloj() / 1000 - 30) return rechazar('vencimiento-invalido');
      const consumir = contexto?.consumirNonce ?? consumirNonce;
      // Vencer la espera no cancela una operación remota, pero no admite su resultado tardío.
      const consumido = await conPlazo(Promise.resolve(consumir(nonce)), PLAZO_NONCE);
      if (consumido === undefined) return rechazar('verificacion-no-disponible');
      if (consumido !== true) return rechazar('nonce-invalido');
      const correoVerificado = email_verified === true;
      return { ok: true, persona: { sub, correoVerificado, ...(correoVerificado && texto(email) && { correo: email }) } };
    } catch {
      return rechazar('verificacion-no-disponible');
    }
  };
}
