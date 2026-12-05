import type { ResultadoRecuperacion } from './almacen.js';
import { crearLimiteInvalidos, resolverConexion, type ResolverClaveConexion } from './limites.js';
import { crearAlmacenNoncesMemoria, type AlmacenNonces, type ModoIngreso } from './nonce.js';
import type { CredencialCierre, PaseSesion, PersonaVerificada } from './sesion.js';

export { crearAlmacenNoncesMemoria, type AlmacenNonces, type DesafioNonce, type ModoIngreso } from './nonce.js';

type Resultado<T> = T | Promise<T>;
export type PersonaGoogleRutas = PersonaVerificada;
export interface EmisionRutas { pase: string; vence: number; secreto: string }
export type ValidarGoogleRutas = (
  comprobante: string,
  opciones: { consumirNonce(nonce: string): Promise<boolean> },
) => Resultado<{ ok: true; persona: PersonaGoogleRutas } | { ok: false; motivo: string }>;

export interface SesionesRutas {
  entrar(persona: PersonaGoogleRutas, intento?: string): Resultado<EmisionRutas & { vinculoIntento?: string }>;
  renovar(secreto: string): Resultado<EmisionRutas | null>;
  recuperar(secreto: string, intento: string, vinculo: string, reconsulta?: boolean): Resultado<ResultadoRecuperacion<PaseSesion>>;
  /** Método legado: no confirma una familia y la ruta ya no lo llama. */
  cerrar?(secreto: string): unknown;
  confirmarCierre(credencial: CredencialCierre): Resultado<string | null>;
  verificar(pase: string): Resultado<
    { ok: true; usuario: string; vence: number; via: 'google'; extra?: unknown } | { ok: false; motivo: string }
  >;
  jwks(): unknown;
}

export interface OpcionesRutas {
  origenes: readonly string[];
  paginaRedireccion: string;
  validarGoogle: ValidarGoogleRutas;
  sesiones: SesionesRutas;
  prefijo?: string;
  almacenNonces?: AlmacenNonces;
  /** Usar metadatos confiables del anfitrión. false desactiva los cupos por conexión. */
  claveConexion?: ResolverClaveConexion | false;
  /** Reloj en milisegundos desde época Unix; por defecto Date.now. */
  ahora?(): number;
}

const EDAD_NONCE = 300;
const EDAD_RENOVACION = 30 * 24 * 60 * 60;
const RENOVACION = '__Host-suti-renovacion';
const INTENTO = '__Host-suti-intento';
const JWKS = '/.well-known/jwks.json';
const MAX_CUERPO = 16_384;
const MAX_CABECERA_CREDENCIAL = 16_384;
const MIME_JSON = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const MIME_FORMULARIO = /^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const OCTETO_COOKIE_INVALIDO = /[^\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]/;
const CARACTER_NONCE_INVALIDO = /[^A-Za-z0-9_-]/;
const CADENA_JSON = /"(?:[^"\\\u0000-\u001f]|\\.)*"/.source;
const OBJETO_UN_CAMPO = new RegExp(`^\\s*\\{\\s*${CADENA_JSON}\\s*:\\s*${CADENA_JSON}\\s*\\}\\s*$`);
const CAMPO_RECONSULTA = `${CADENA_JSON}\\s*:\\s*(?:${CADENA_JSON}|true)`;
const OBJETO_RECONSULTA = new RegExp(`^\\s*\\{\\s*${CAMPO_RECONSULTA}\\s*,\\s*${CAMPO_RECONSULTA}\\s*\\}\\s*$`);
const OBJETO_VACIO = /^[ \r\n\t]*\{[ \r\n\t]*\}[ \r\n\t]*$/;
const RUTAS = ['nonce', 'ventana', 'redireccion', 'renovar', 'cerrar', 'quien-soy'] as const;

function rutaLocal(ruta: string): boolean {
  return ruta.startsWith('/') && !ruta.startsWith('//') && !/[\\?#\s\u0000-\u001f\u007f]/.test(ruta)
    && new URL(ruta, 'https://ruta.invalid').pathname === ruta;
}

function respuesta(cabeceras: Headers, estado: number, datos?: unknown): Response {
  const cuerpo = datos === undefined ? null : JSON.stringify(datos);
  cabeceras.set('Cache-Control', 'no-store');
  if (cuerpo !== null) cabeceras.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(cuerpo, { status: estado, headers: cabeceras });
}

function fallo(cabeceras: Headers, estado: number, motivo: string) {
  return respuesta(cabeceras, estado, { motivo });
}

function preflight(pedido: Request, cabeceras: Headers, permitido: boolean, metodo: string): Response {
  cabeceras.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
  const origen = pedido.headers.get('Origin');
  if (!permitido || origen === null) return fallo(cabeceras, 403, 'origen-no-permitido');
  const admitidas = metodo === 'GET' ? ['Authorization'] : ['Content-Type', 'X-Suti-Ingreso'];
  const lista = pedido.headers.get('Access-Control-Request-Headers');
  if (pedido.headers.get('Access-Control-Request-Method') !== metodo ||
      lista !== null && lista.split(',').some((h) => !admitidas.some((a) => a.toLowerCase() === h.trim().toLowerCase()))) {
    return fallo(cabeceras, 403, 'preflight-invalido');
  }
  cors(cabeceras, origen);
  cabeceras.set('Access-Control-Allow-Methods', metodo);
  cabeceras.set('Access-Control-Allow-Headers', admitidas.join(', '));
  return respuesta(cabeceras, 204);
}

function cors(cabeceras: Headers, origen: string) {
  cabeceras.set('Access-Control-Allow-Origin', origen);
  cabeceras.set('Access-Control-Allow-Credentials', 'true');
}

function leerCookie(pedido: Request, nombre: string): string | undefined {
  const cabecera = pedido.headers.get('Cookie');
  if (!cabecera || cabecera.length > MAX_CABECERA_CREDENCIAL) return;
  let valor: string | undefined;
  for (const parte of cabecera.split(';')) {
    const separador = parte.indexOf('=');
    if ((separador < 0 ? parte : parte.slice(0, separador)).trim() !== nombre) continue;
    if (separador < 0 || valor !== undefined) return;
    valor = parte.slice(separador + 1).trim();
  }
  return valor && !OCTETO_COOKIE_INVALIDO.test(valor) ? valor : undefined;
}

function cookie(nombre: string, valor: string, edad: number, sameSite: 'Strict' | 'None') {
  return `${nombre}=${valor}; Path=/; Max-Age=${edad}; HttpOnly; Secure; SameSite=${sameSite}`;
}

function cookieNonce(nonce: string) { return `__Host-suti-nonce-${nonce}`; }
function esValorNonce(valor: string) { return valor.length === 22 && !CARACTER_NONCE_INVALIDO.test(valor); }
function aleatorio() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function leerCuerpo(pedido: Request, senal?: AbortSignal): Promise<string | 400 | 413> {
  senal?.throwIfAborted();
  const longitud = pedido.headers.get('Content-Length');
  if (longitud && /^\d+$/.test(longitud) && Number(longitud) > MAX_CUERPO) return 413;
  if (!pedido.body) return 400;
  const lector = pedido.body.getReader();
  const cancelar = () => { void lector.cancel().catch(() => {}); };
  senal?.addEventListener('abort', cancelar, { once: true });
  const decodificador = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let bytes = 0;
  let texto = '';
  try {
    for (;;) {
      const { value, done } = await lector.read();
      senal?.throwIfAborted();
      if (done) return texto + decodificador.decode();
      bytes += value.byteLength;
      if (bytes > MAX_CUERPO) {
        void lector.cancel().catch(() => {});
        return 413;
      }
      texto += decodificador.decode(value, { stream: true });
    }
  } catch {
    void lector.cancel().catch(() => {});
    return 400;
  } finally {
    senal?.removeEventListener('abort', cancelar);
    lector.releaseLock();
  }
}

function unCampoJson(cuerpo: string, nombre: string): string | undefined {
  // JSON.parse solo se usa después de excluir claves duplicadas y campos adicionales.
  if (!OBJETO_UN_CAMPO.test(cuerpo)) return;
  try {
    const objeto = JSON.parse(cuerpo);
    if (Object.hasOwn(objeto, nombre)) return objeto[nombre];
  } catch { /* JSON malformado */ }
}

function intentoDeReconsulta(cuerpo: string): string | undefined {
  if (!OBJETO_RECONSULTA.test(cuerpo)) return;
  try {
    const { intento, reconsulta } = JSON.parse(cuerpo);
    if (typeof intento === 'string' && reconsulta === true) return intento;
  } catch { /* JSON malformado */ }
}

function leerFormulario(cuerpo: string) {
  if (cuerpo.startsWith('?')) return;
  try { decodeURIComponent(cuerpo); } catch { return; }
  const datos = new URLSearchParams(cuerpo);
  const credenciales = datos.getAll('credential');
  const csrf = datos.getAll('g_csrf_token');
  if (credenciales.length === 1 && credenciales[0] && csrf.length === 1 && csrf[0]) {
    return { comprobante: credenciales[0], csrf: csrf[0] };
  }
}

function volver(cabeceras: Headers, destino: string): Response {
  const resultado = respuesta(cabeceras, 303);
  resultado.headers.set('Location', destino);
  return resultado;
}

function emitir(cabeceras: Headers, sesion: EmisionRutas, destino?: string) {
  if (!sesion.secreto || OCTETO_COOKIE_INVALIDO.test(sesion.secreto)) throw new TypeError('Secreto de renovación inválido');
  const resultado = destino === undefined
    ? respuesta(cabeceras, 200, { pase: sesion.pase, vence: sesion.vence })
    : volver(cabeceras, destino);
  resultado.headers.append('Set-Cookie', cookie(RENOVACION, sesion.secreto, EDAD_RENOVACION, 'Strict'));
  return resultado;
}

export function crearRutas(opciones: OpcionesRutas): (pedido: Request) => Promise<Response> {
  const { prefijo = '/ingreso', paginaRedireccion, sesiones, validarGoogle, claveConexion,
    ahora = Date.now, almacenNonces = crearAlmacenNoncesMemoria() } = opciones;
  if (typeof sesiones?.confirmarCierre !== 'function') throw new TypeError('El adaptador de sesiones debe implementar confirmarCierre');
  if (typeof sesiones.recuperar !== 'function') throw new TypeError('El adaptador de sesiones debe implementar recuperar');
  if (prefijo !== '' && (!rutaLocal(prefijo) || prefijo.endsWith('/'))) throw new TypeError('Prefijo inválido');
  if (!rutaLocal(paginaRedireccion)) throw new TypeError('Página de redirección inválida');
  const origenes = new Set(opciones.origenes);
  for (const origen of origenes) {
    const url = new URL(origen);
    if (!['https:', 'http:'].includes(url.protocol) || url.origin !== origen) throw new TypeError('Origen inválido');
  }
  const rutas = new Map<string, typeof RUTAS[number] | 'jwks'>(RUTAS.map((ruta) => [`${prefijo}/${ruta}`, ruta]));
  rutas.set(JWKS, 'jwks');
  rutas.set(prefijo + JWKS, 'jwks');
  const registrarInvalido = crearLimiteInvalidos();

  async function ingreso(pedido: Request, cabeceras: Headers, comprobante: string, modo: ModoIngreso, senal?: AbortSignal) {
    let consumido: string | undefined;
    let falloAlmacen = false;
    let seIntentoConsumir = false;
    let validando = true;
    async function consumirNonce(nonce: string): Promise<boolean> {
      if (!validando || seIntentoConsumir || senal?.aborted) return false;
      seIntentoConsumir = true;
      if (!esValorNonce(nonce)) return false;
      const vinculo = leerCookie(pedido, cookieNonce(nonce));
      if (!vinculo || !esValorNonce(vinculo)) return false;
      try {
        if (!await almacenNonces.consumir(nonce, modo, vinculo, ahora())) return false;
        consumido = nonce;
        return true;
      } catch {
        falloAlmacen = true;
        return false;
      }
    }
    let google;
    try {
      google = await validarGoogle(comprobante, { consumirNonce });
    } finally {
      validando = false;
    }
    senal?.throwIfAborted();

    function rechazo(estado: number, motivo: string): Response {
      // En modo redirección, los errores de la fase de desafío (nonce vencido o no válido,
      // verificación caída o cupo agotado) vuelven a la página con el código fijo
      // `suti=reintentar` en la consulta, como el resto del modo (S49), sin cookies
      // y sin datos de la persona ni del comprobante.
      return modo === 'redireccion'
        ? volver(cabeceras, `${paginaRedireccion}?suti=reintentar`)
        : fallo(cabeceras, estado, motivo);
    }

    if (falloAlmacen) return rechazo(503, 'verificacion-no-disponible');
    if (!google.ok && (google.motivo === 'google-no-disponible' || google.motivo === 'verificacion-no-disponible')) {
      return rechazo(503, google.motivo);
    }
    if (!google.ok || !consumido) {
      const conexion = await resolverConexion(claveConexion, pedido);
      senal?.throwIfAborted();
      const espera = registrarInvalido(conexion, ahora());
      if (espera !== undefined) {
        cabeceras.set('Retry-After', String(espera));
        if (cabeceras.has('Access-Control-Allow-Origin')) cabeceras.set('Access-Control-Expose-Headers', 'Retry-After');
      }
      return rechazo(espera === undefined ? 401 : 429, 'comprobante-invalido');
    }
    const sesion = modo === 'ventana' ? await sesiones.entrar(google.persona, consumido) : await sesiones.entrar(google.persona);
    senal?.throwIfAborted();
    const resultado = emitir(cabeceras, sesion, modo === 'redireccion' ? paginaRedireccion : undefined);
    resultado.headers.append('Set-Cookie', cookie(cookieNonce(consumido), '', 0, modo === 'ventana' ? 'Strict' : 'None'));
    if (modo === 'ventana') {
      const vinculo = sesion.vinculoIntento;
      if (!vinculo || OCTETO_COOKIE_INVALIDO.test(vinculo)) throw new TypeError('Vínculo de intento inválido');
      resultado.headers.append('Set-Cookie', cookie(INTENTO, vinculo, EDAD_RENOVACION, 'Strict'));
    }
    return resultado;
  }

  async function redirigirIngreso(pedido: Request, cabeceras: Headers): Promise<Response> {
    const control = new AbortController();
    let terminar!: () => void;
    const fin = new Promise<Response>((resolver) => {
      terminar = () => {
        resolver(volver(cabeceras, `${paginaRedireccion}?suti=reintentar`));
        control.abort();
      };
    });
    if (pedido.signal.aborted) { terminar(); return fin; }
    pedido.signal.addEventListener('abort', terminar, { once: true });
    const alarma = setTimeout(terminar, 30_000);
    try {
      return await Promise.race([fin, (async () => {
        const cuerpo = await leerCuerpo(pedido, control.signal);
        control.signal.throwIfAborted();
        if (cuerpo === 413) return fallo(cabeceras, 413, 'cuerpo-demasiado-grande');
        const formulario = cuerpo === 400 ? undefined : leerFormulario(cuerpo);
        if (!formulario) return fallo(cabeceras, 400, 'pedido-invalido');
        if (formulario.csrf !== leerCookie(pedido, 'g_csrf_token')) return fallo(cabeceras, 403, 'csrf-invalido');
        return ingreso(pedido, cabeceras, formulario.comprobante, 'redireccion', control.signal);
      })()]);
    } finally {
      clearTimeout(alarma);
      pedido.signal.removeEventListener('abort', terminar);
    }
  }

  return async (pedido) => {
    const cabeceras = new Headers();
    const ruta = rutas.get(new URL(pedido.url).pathname);
    if (!ruta) return fallo(cabeceras, 404, 'ruta-no-encontrada');
    const metodo = ruta === 'jwks' || ruta === 'quien-soy' ? 'GET' : 'POST';
    const usaCors = ruta !== 'redireccion' && ruta !== 'jwks';
    const origen = pedido.headers.get('Origin');
    const permitido = origen !== null && origenes.has(origen);
    if (usaCors) {
      if (pedido.method === 'OPTIONS') return preflight(pedido, cabeceras, permitido, metodo);
      cabeceras.set('Vary', 'Origin');
      if (permitido) cors(cabeceras, origen);
    }
    if (pedido.method !== metodo) {
      cabeceras.set('Allow', usaCors ? `${metodo}, OPTIONS` : metodo);
      return fallo(cabeceras, 405, 'metodo-no-permitido');
    }
    try {
      if (ruta === 'jwks') return respuesta(cabeceras, 200, await sesiones.jwks());
      if (usaCors && !permitido && (origen !== null || ruta !== 'quien-soy')) return fallo(cabeceras, 403, 'origen-no-permitido');
      if (ruta === 'quien-soy') {
        const auth = pedido.headers.get('Authorization') ?? '';
        const pase = auth.length <= MAX_CABECERA_CREDENCIAL && /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(auth)?.[1];
        if (!pase) return fallo(cabeceras, 401, 'sesion-invalida');
        const verificacion = await sesiones.verificar(pase);
        if (!verificacion.ok) return fallo(cabeceras, 401, 'sesion-invalida');
        const { usuario, vence, via, extra } = verificacion;
        return respuesta(cabeceras, 200, { usuario, vence, via, extra });
      }
      if (usaCors && pedido.headers.get('X-Suti-Ingreso') !== '1') return fallo(cabeceras, 403, 'cabecera-invalida');
      const mime = ruta === 'redireccion' ? MIME_FORMULARIO : MIME_JSON;
      if (!mime.test(pedido.headers.get('Content-Type') ?? '')) return fallo(cabeceras, 415, 'tipo-no-admitido');
      if (ruta === 'redireccion') return await redirigirIngreso(pedido, cabeceras);
      const cuerpo = await leerCuerpo(pedido);
      if (cuerpo === 413) return fallo(cabeceras, 413, 'cuerpo-demasiado-grande');
      const invalido = () => fallo(cabeceras, 400, ruta === 'cerrar' ? 'cierre-no-confirmado' : 'pedido-invalido');
      if (cuerpo === 400) return invalido();
      if (ruta === 'nonce') {
        const modo = unCampoJson(cuerpo, 'modo');
        if (modo !== 'ventana' && modo !== 'redireccion') return invalido();
        const nonce = aleatorio();
        const vinculo = aleatorio();
        const emitido = ahora();
        const conexion = await resolverConexion(claveConexion, pedido);
        if (!await almacenNonces.guardar(nonce, { modo, vinculo, vence: emitido + EDAD_NONCE * 1_000 }, emitido, conexion)) {
          return fallo(cabeceras, 503, 'servicio-no-disponible');
        }
        cabeceras.append('Set-Cookie', cookie(cookieNonce(nonce), vinculo, EDAD_NONCE, modo === 'ventana' ? 'Strict' : 'None'));
        return respuesta(cabeceras, 200, { nonce });
      }
      if (ruta === 'ventana') {
        const comprobante = unCampoJson(cuerpo, 'credential');
        return comprobante ? await ingreso(pedido, cabeceras, comprobante, ruta) : invalido();
      }
      if (ruta === 'cerrar') {
        const pase = unCampoJson(cuerpo, 'pase');
        let credencial: CredencialCierre;
        if (pase !== undefined) {
          if (!pase) return fallo(cabeceras, 401, 'cierre-no-confirmado');
          credencial = { pase };
        } else {
          if (!OBJETO_VACIO.test(cuerpo)) return invalido();
          const secreto = leerCookie(pedido, RENOVACION);
          if (!secreto) return fallo(cabeceras, 401, 'cierre-no-confirmado');
          credencial = { secreto };
        }
        const familia = await sesiones.confirmarCierre(credencial);
        return familia ? respuesta(cabeceras, 200, { estado: 'cerrado', familia }) : fallo(cabeceras, 401, 'cierre-no-confirmado');
      }
      const reconsulta = intentoDeReconsulta(cuerpo);
      const intento = reconsulta ?? unCampoJson(cuerpo, 'intento');
      if (intento === undefined && !OBJETO_VACIO.test(cuerpo)) return invalido();
      const secreto = leerCookie(pedido, RENOVACION);
      if (intento !== undefined) {
        const vinculo = !pedido.headers.get('Cookie')?.includes(',') && leerCookie(pedido, INTENTO); // Evitar cookies combinadas.
        if (!secreto || !vinculo || !esValorNonce(intento)) return fallo(cabeceras, 409, 'ingreso-no-confirmado');
        const datos = await sesiones.recuperar(secreto, intento, vinculo, reconsulta !== undefined);
        if (datos === 'ingreso-no-confirmado' || datos === 'renovacion-en-gracia') return fallo(cabeceras, 409, datos);
        if (!datos) return fallo(cabeceras, 401, 'sesion-invalida');
        return respuesta(cabeceras, 200, { pase: datos.pase, vence: datos.vence });
      }
      if (!secreto) return fallo(cabeceras, 401, 'sesion-invalida');
      const sesion = await sesiones.renovar(secreto);
      return sesion ? emitir(cabeceras, sesion) : fallo(cabeceras, 401, 'sesion-invalida');
    } catch {
      return fallo(cabeceras, 503, ruta === 'cerrar' ? 'cierre-no-confirmado' : 'servicio-no-disponible');
    }
  };
}
