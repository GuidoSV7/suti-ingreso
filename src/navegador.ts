export type ModoIngreso = 'ventana' | 'redireccion';

export interface OpcionesIngreso {
  clienteGoogle: string;
  prefijo?: string;
  modo?: ModoIngreso;
}

export interface IngresoNavegador {
  mostrarBoton(contenedor: HTMLElement): Promise<void>;
  iniciar(): Promise<string | null>;
  obtenerPase(): string | null;
  alEntrar(avisar: (pase: string) => void): () => void;
  alSalir(avisar: () => void): () => void;
  cerrar(): Promise<void>;
  disponer(): void;
}

type GIS = {
  initialize(config: {
    client_id: string; nonce: string; auto_select: false;
  } & ({ ux_mode: 'popup'; callback: (dato: { credential?: string }) => void }
    | { ux_mode: 'redirect'; login_uri: string })): void;
  renderButton(contenedor: HTMLElement, opciones: { type: 'standard' }): void;
};

type Pase = { pase: string; vence: number; desfasaje?: number };
type Respuesta<T> = { tipo: 'ok'; valor: T } | { tipo: 'invalida' | 'rechazada' | 'gracia' }
  | { tipo: 'reintentar'; desde: number; limitado?: boolean };
type Aviso = { momento: number } & (
  { tipo: 'renovado' | 'ingreso'; valor: Pase; renovarEn: number; enviadoEn?: number }
  | { tipo: 'cerrado'; familia: string }
  | { tipo: 'invalida' }
  | { tipo: 'esperar'; desde: number; demora: number }
  | { tipo: 'limite-renovar'; desde: number }
);
type Consulta = { id: string; arranque: boolean };
type Mensaje = Aviso | ({ tipo: 'consultar' } & Consulta) | { tipo: 'resultado'; id: string; aviso: Aviso };

const maxTemporizador = 2_147_483_647;
const vigenciaNonce = 300_000;
const plazoPedido = 5000;
const esperaPar = 500;
const esperaConsulta = 100;
const frescuraArranque = 1000;
// Vida del pase, margen de reloj y tiempo de un pedido que ya estaba en vuelo.
const vigenciaAvisoPase = 15 * 60_000 + 30_000 + plazoPedido;
const textoNavegador = 'Abrí el enlace en el navegador del teléfono.';
const cargasGIS = new WeakMap<Document, Promise<GIS>>();

function leerGIS(): GIS | undefined {
  return (window as Window & { google?: { accounts?: { id?: GIS } } }).google?.accounts?.id;
}

function cargarGIS(): Promise<GIS> {
  const listo = leerGIS();
  if (listo) return Promise.resolve(listo);
  const existente = cargasGIS.get(document);
  if (existente) return existente;
  const pagina = document;
  const guion = pagina.createElement('script');
  guion.src = 'https://accounts.google.com/gsi/client';
  guion.async = true;
  const carga = new Promise<GIS>((resolver, rechazar) => {
    const fallo = () => rechazar(new Error('No se pudo cargar el botón de Google.'));
    guion.onerror = fallo;
    guion.onload = () => {
      const gis = leerGIS();
      if (gis) resolver(gis);
      else fallo();
    };
    pagina.head.append(guion);
  }).catch((error) => {
    cargasGIS.delete(pagina);
    guion.remove();
    throw error;
  });
  cargasGIS.set(pagina, carga);
  return carga;
}

function campos(dato: unknown): Record<string, unknown> {
  return dato && typeof dato === 'object' ? dato as Record<string, unknown> : {};
}

// El cuerpo del pase no se verifica aquí (el servidor comprueba la firma); se
// lee para distinguir familia, usuario y emisión declarada.
function datosDe(pase: string): Record<string, unknown> {
  const partes = pase.split('.');
  if (partes.length !== 3 || !/^[\w-]+$/.test(partes[1])) return {};
  try {
    const bytes = Uint8Array.from(atob(partes[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return campos(JSON.parse(new TextDecoder().decode(bytes)));
  } catch { return {}; }
}

// Vencimiento del pase en el reloj local: el vencimiento declarado más el
// desfasaje del reloj cliente adelantado que se ancló al leerlo.
const venceLocal = (valor: Pase): number => valor.vence * 1000 + (valor.desfasaje ?? 0);

function leerPase(dato: unknown): Pase | undefined {
  const { pase, vence, desfasaje } = campos(dato);
  if (typeof pase === 'string' && pase && typeof vence === 'number' && Number.isSafeInteger(vence * 1000)) {
    // Un pase recién respondido nació en el reloj del servidor (iat): medir al
    // recibirlo cuánto está adelantado el reloj local permite comparar el
    // vencimiento con un reloj adelantado más de la vigencia del pase sin
    // descartarlo. Un desfasaje ya anclado (pase compartido por otra pestaña)
    // se conserva, para no extender la vida al adoptarlo más tarde.
    const margen = typeof desfasaje === 'number' && Number.isSafeInteger(desfasaje) && desfasaje >= 0
      ? desfasaje : desfasajeDeReloj(pase);
    if (vence * 1000 + (margen ?? 0) > Date.now()) {
      return { pase, vence, ...(margen !== undefined && { desfasaje: margen }) };
    }
  }
}

// El reloj del servidor estaba como mínimo en iat cuando llegó la respuesta:
// el excedente del reloj local sobre esa emisión es una cota del adelanto.
function desfasajeDeReloj(pase: string): number | undefined {
  const { iat } = datosDe(pase);
  if (typeof iat !== 'number' || !Number.isSafeInteger(iat)) return;
  return Math.max(0, Date.now() - iat * 1000);
}

function esFamilia(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length > 0;
}

// La familia solo distingue sesiones en el cliente; el servidor verifica el pase.
function familiaDe(pase: string | undefined): string | undefined {
  const { familia } = datosDe(pase ?? '');
  return esFamilia(familia) ? familia : undefined;
}

// El usuario del pase (S4: nunca el correo) para distinguir cuentas adoptadas.
function usuarioDe(pase: string | undefined): string | undefined {
  const { sub } = datosDe(pase ?? '');
  return typeof sub === 'string' && sub ? sub : undefined;
}

function fechaReintento(cabecera: string | null): number {
  const valor = cabecera?.trim();
  if (!valor) return 0;
  if (/^\d+$/.test(valor)) return Math.min(Number.MAX_SAFE_INTEGER, Date.now() + Number(valor) * 1000);
  return /[A-Za-z]/.test(valor) ? Date.parse(valor) || 0 : 0;
}

function fechaProxima(servidor: number, demora: number): number {
  const ahora = Date.now();
  return servidor >= ahora ? Math.max(ahora + 1000, servidor) : ahora + demora;
}

// Entre pestañas, no usar un reloj que pueda retroceder por un ajuste de hora.
const momento = () => performance.timeOrigin + performance.now();

function avisoPase(tipo: 'renovado' | 'ingreso', valor: Pase, enviadoEn?: number): Aviso {
  const ahora = Date.now();
  const queda = venceLocal(valor) - ahora;
  return { tipo, valor, momento: momento(), renovarEn: ahora + Math.max(500, queda - Math.min(60_000, queda / 2)),
    ...(enviadoEn !== undefined && { enviadoEn }) };
}

function leerAviso(dato: unknown): Aviso | undefined {
  const { tipo, momento, valor, renovarEn, desde, demora, familia, enviadoEn } = campos(dato);
  if (typeof momento !== 'number' || !Number.isFinite(momento)) return;
  if (tipo === 'invalida') return { tipo, momento };
  if (tipo === 'cerrado' && esFamilia(familia)) return { tipo, momento, familia };
  if (tipo === 'ingreso' || tipo === 'renovado') {
    const pase = leerPase(valor);
    if (enviadoEn !== undefined && (tipo !== 'ingreso' || typeof enviadoEn !== 'number'
      || !Number.isFinite(enviadoEn) || enviadoEn > momento)) return;
    if (pase && typeof renovarEn === 'number' && Number.isFinite(renovarEn)) {
      return { tipo, momento, valor: pase, renovarEn, enviadoEn };
    }
  } else if (typeof desde === 'number' && Number.isFinite(desde)) {
    if (tipo === 'limite-renovar') return { tipo, momento, desde };
    if (tipo === 'esperar' && typeof demora === 'number' && demora >= 1000 && demora <= 30_000) {
      return { tipo, momento, desde, demora };
    }
  }
}

function reutilizable(aviso: Aviso, arranque: boolean): boolean {
  const ahora = Date.now();
  if (aviso.tipo === 'esperar' || aviso.tipo === 'limite-renovar') return ahora < aviso.desde;
  if (momento() - aviso.momento > (arranque ? frescuraArranque : vigenciaAvisoPase)) return false;
  return (aviso.tipo === 'renovado' || aviso.tipo === 'ingreso')
    && ahora < aviso.renovarEn && venceLocal(aviso.valor) > ahora;
}

function programar(hora: number, tarea: () => void): () => void {
  let id: ReturnType<typeof setTimeout>;
  const armar = () => {
    id = setTimeout(() => {
      if (Date.now() < hora) armar();
      else tarea();
    }, Math.min(maxTemporizador, Math.max(0, hora - Date.now())));
  };
  armar();
  return () => clearTimeout(id);
}

function mientrasVivo<T>(promesa: Promise<T>, senal: AbortSignal): Promise<T> {
  return new Promise((resolver, rechazar) => {
    const cancelar = () => rechazar(senal.reason);
    if (senal.aborted) cancelar();
    else senal.addEventListener('abort', cancelar, { once: true });
    promesa.then(resolver, rechazar).finally(() => senal.removeEventListener('abort', cancelar));
  });
}

function suscribir<T extends (...args: never[]) => void>(conjunto: Set<T>, fn: T): () => void {
  conjunto.add(fn);
  return () => { conjunto.delete(fn); };
}

function emitir<T extends unknown[]>(conjunto: Set<(...args: T) => void>, ...args: T): void {
  for (const fn of conjunto) {
    try { fn(...args); } catch { /* Un observador no cambia el resultado de la sesión. */ }
  }
}

export function crearIngreso(opciones: OpcionesIngreso): IngresoNavegador {
  const url = new URL(opciones.prefijo ?? '/ingreso', window.location.href);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('El prefijo de ingreso no es válido.');
  }
  const prefijo = url.href.replace(/\/+$/, '');
  const nombre = `suti-ingreso:${prefijo}`;
  const vida = new AbortController();
  const entradas = new Set<(pase: string) => void>();
  const salidas = new Set<() => void>();
  const esperando = new Set<() => void>();
  const recuperaciones = new Set<AbortController>();
  const familiasCerradas = new Map<string, number>();
  const locks = navigator.locks;
  let canal: BroadcastChannel | undefined;
  if (locks && typeof BroadcastChannel === 'function') {
    try { canal = new BroadcastChannel(nombre); } catch { /* Gracia del servidor. */ }
  }

  let actual: Pase | undefined;
  let ultimoPase: string | undefined;
  let inicioSesion = -1;
  let invalidada = false;
  let revalidando = false;
  let epoca = 0;
  let revision = 0;
  let ultimoAviso = -1;
  let ultimoEstado = -1;
  let ultimoCierre = -1;
  let resultadoPropio: Aviso | undefined;
  let consulta: (Consulta & { soloEspera: boolean }) | undefined;
  let demora = 1000;
  let proxima = 0;
  let renovarDesde = 0;
  let limiteRenovar = 0;
  let ventanaDesde = 0;
  let cancelarAlarma: (() => void) | undefined;
  let cola: Promise<unknown> = Promise.resolve();
  let renovacion: Promise<string | null> | undefined;
  let cierre: Promise<void> | undefined;
  let cierreRemoto: { familia: string; terminar: () => void } | undefined;
  let boton: { contenedor: HTMLElement; control: AbortController; edicion: number } | undefined;
  // Cada llamada a mostrarBoton empieza una edición del montaje; así el remontaje
  // sabe si ganó alguien más y cede en lugar de pelear el contenedor.
  let edicion = 0;
  let remontando = false;

  function obtenerPase(): string | null {
    return actual && venceLocal(actual) > Date.now() ? actual.pase : null;
  }

  function quitarBoton(): void {
    boton?.control.abort();
    boton?.contenedor.replaceChildren();
    boton = undefined;
  }

  function despertar(): void {
    for (const listo of esperando) listo();
  }

  function esperar(hora: number, senal: AbortSignal = vida.signal, compartida = false): Promise<void> {
    if (senal.aborted) return Promise.resolve();
    return new Promise((resolver) => {
      const listo = () => {
        cancelar();
        esperando.delete(listo);
        senal.removeEventListener('abort', listo);
        resolver();
      };
      const cancelar = programar(hora, listo);
      senal.addEventListener('abort', listo, { once: true });
      if (compartida) esperando.add(listo);
    });
  }

  function agendar(hora: number, propia = true): void {
    cancelarAlarma?.();
    // El primer turno es de quien obtuvo el resultado anterior. Si ya no está,
    // las demás pestañas pueden tomar el turno sin depender de ella.
    proxima = hora && !propia ? hora + esperaPar : hora;
    cancelarAlarma = proxima && !vida.signal.aborted && !cierre && !invalidada
      ? programar(proxima, () => {
        // Respetar también la espera que el sondeo pudo conocer antes que la renovación ordinaria.
        if (recuperaciones.size && proxima <= renovarDesde) agendar(Math.max(Date.now(), renovarDesde) + esperaPar);
        else void renovar();
      }) : undefined;
  }

  function recordarEspera(aviso: Aviso): void {
    if (aviso.tipo === 'limite-renovar') limiteRenovar = Math.max(limiteRenovar, aviso.desde);
    if (aviso.tipo === 'esperar' || aviso.tipo === 'limite-renovar') renovarDesde = Math.max(renovarDesde, aviso.desde);
  }

  function aplazarRenovacion(): boolean {
    if (Date.now() >= limiteRenovar) return false;
    if (proxima < limiteRenovar) agendar(limiteRenovar);
    return true;
  }

  function cancelarRecuperaciones(): void {
    for (const control of recuperaciones) control.abort();
  }

  function aplicar(aviso: Aviso, propio: boolean): boolean | undefined {
    if (vida.signal.aborted) return;
    recordarEspera(aviso);
    if (aviso.tipo === 'limite-renovar') {
      if (propio) enviar(aviso);
      return;
    }
    const definitivo = aviso.tipo === 'cerrado' || aviso.tipo === 'invalida';
    const familia = aviso.tipo === 'renovado' || aviso.tipo === 'ingreso' ? familiaDe(aviso.valor.pase) : undefined;
    const familiaActual = familiaDe(actual?.pase);
    if (familia || aviso.tipo === 'cerrado') {
      const ahora = momento();
      for (const [id, vence] of familiasCerradas) {
        if (vence > ahora) break;
        familiasCerradas.delete(id);
      }
      if (aviso.tipo === 'cerrado') {
        // Recordar el cierre y confirmar el pedido original sin tocar otra sesión local.
        familiasCerradas.delete(aviso.familia);
        familiasCerradas.set(aviso.familia, ahora + vigenciaAvisoPase);
        if (!propio && cierreRemoto?.familia === aviso.familia) {
          cierreRemoto.terminar();
          despertar();
        }
      } else if (familia && familiasCerradas.has(familia)) return;
    }
    if (aviso.tipo === 'ingreso' && aviso.enviadoEn !== undefined && actual) {
      // El sondeo confirma el ingreso viejo, no una sesión nueva ni otro giro de la cookie.
      if (familia && familia === familiaActual ? actual.vence >= aviso.valor.vence : inicioSesion > aviso.enviadoEn) return true;
    }
    if (propio) enviar(aviso);
    if (!propio) {
      if (revalidando && aviso.tipo !== 'cerrado') return;
      if (cierre && aviso.tipo !== 'cerrado') {
        if (!familia || familia === familiaDe(ultimoPase) || familia === cierreRemoto?.familia) return;
      }
      // Ni una renovación ni el inicio de una revalidación desmienten la revocación de esta familia.
      const revocaActual = aviso.tipo === 'cerrado' && aviso.familia === familiaDe(ultimoPase);
      if (!revocaActual && (definitivo ? aviso.momento < ultimoEstado : aviso.momento <= ultimoAviso)) return;
      if (!definitivo && aviso.momento <= ultimoCierre) return;
    }
    if (aviso.tipo === 'cerrado' && aviso.familia !== familiaDe(ultimoPase) && (!propio || ultimoPase)) return;
    if (invalidada && !propio && (aviso.tipo === 'renovado' || aviso.tipo === 'esperar')) return;
    ultimoAviso = Math.max(ultimoAviso, aviso.momento);
    if (aviso.tipo !== 'esperar') ultimoEstado = Math.max(ultimoEstado, aviso.momento);
    resultadoPropio = propio && !definitivo ? aviso : undefined;
    revision++;
    despertar();
    if (aviso.tipo === 'renovado' || aviso.tipo === 'ingreso') {
      const primera = !actual;
      const cambiaFamilia = familia !== familiaActual;
      // Un ingreso de otra familia puede ser otra cuenta: la pestaña que
      // adopta el aviso anuncia la salida y la entrada con el usuario de cada
      // pase (S4, nunca el correo), como haría un cierre seguido de un ingreso.
      const cuentaVieja = usuarioDe(actual?.pase);
      const cuentaNueva = usuarioDe(aviso.valor.pase);
      const cambioCuenta = cambiaFamilia && cuentaVieja !== undefined
        && cuentaNueva !== undefined && cuentaVieja !== cuentaNueva;
      if (cambioCuenta) {
        actual = undefined;
        emitir(salidas);
      }
      if (primera || cambiaFamilia) inicioSesion = aviso.enviadoEn ?? aviso.momento;
      actual = aviso.valor;
      ultimoPase = actual.pase;
      invalidada = false;
      demora = 1000;
      agendar(aviso.renovarEn, propio);
      if (primera || cambioCuenta
        || (propio && aviso.enviadoEn !== undefined && cambiaFamilia)) emitir(entradas, actual.pase);
      return true;
    } else if (aviso.tipo === 'esperar') {
      demora = aviso.demora;
      agendar(aviso.desde, propio);
    } else {
      const estaba = !!actual;
      ultimoCierre = Math.max(ultimoCierre, aviso.momento);
      const contenedor = aviso.tipo === 'cerrado' ? boton?.contenedor : undefined;
      if (aviso.tipo === 'cerrado') {
        ultimoPase = undefined;
        cancelarRecuperaciones();
        if (contenedor) quitarBoton();
      }
      actual = undefined;
      invalidada = true;
      agendar(0);
      if (estaba) emitir(salidas);
      if (contenedor && !boton && !cierre && !vida.signal.aborted) void remontar(contenedor);
    }
  }

  function enviar(mensaje: Mensaje): boolean {
    if (!canal) return false;
    try { canal.postMessage(mensaje); return true; } catch { return false; }
  }

  if (canal) canal.onmessage = ({ data }) => {
    const { tipo, id, arranque, aviso: dato } = campos(data);
    if (tipo === 'consultar') {
      if (typeof id === 'string' && typeof arranque === 'boolean') {
        if (Date.now() < limiteRenovar) {
          enviar({ tipo: 'resultado', id, aviso: { tipo: 'limite-renovar', momento: momento(), desde: limiteRenovar } });
        }
        if (!cierre && resultadoPropio && reutilizable(resultadoPropio, arranque)) {
          enviar({ tipo: 'resultado', id, aviso: resultadoPropio });
        }
      }
    } else if (tipo === 'resultado') {
      if (!consulta || id !== consulta.id) return;
      const aviso = leerAviso(dato);
      if (aviso && reutilizable(aviso, consulta.arranque)) {
        if (consulta.soloEspera) recordarEspera(aviso);
        else aplicar(aviso, false);
      }
    } else {
      const aviso = leerAviso(data);
      if (aviso && (aviso.tipo === 'cerrado' || aviso.tipo === 'invalida' || reutilizable(aviso, !actual))) {
        aplicar(aviso, false);
      }
    }
  };

  function publicar(aviso: Aviso): boolean | undefined {
    return aplicar(aviso, true);
  }

  async function consultarPar(arranque: boolean, vigente: () => boolean, soloEspera = false): Promise<void> {
    if (!canal) return;
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-');
    consulta = { id, arranque, soloEspera };
    // El lock puede estar libre aunque el aviso anterior siga en cola. Preguntar
    // bajo el lock impide que otro pedido se adelante durante la consulta.
    if (enviar({ tipo: 'consultar', id, arranque }) && vigente()) {
      await esperar(Date.now() + esperaConsulta, vida.signal, true);
    }
    consulta = undefined;
  }

  async function pedir<T>(ruta: 'nonce' | 'ventana' | 'renovar' | 'cerrar', cuerpo: object,
    leer: (dato: unknown, status: number) => T | undefined): Promise<Respuesta<T>> {
    if (vida.signal.aborted) return { tipo: 'rechazada' };
    const control = new AbortController();
    const cancelar = () => control.abort();
    const alarma = setTimeout(cancelar, ruta === 'renovar' || ruta === 'cerrar' ? plazoPedido : 30_000);
    vida.signal.addEventListener('abort', cancelar, { once: true });
    try {
      return await mientrasVivo((async (): Promise<Respuesta<T>> => {
        const r = await fetch(`${prefijo}/${ruta}`, {
          method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1' },
          body: JSON.stringify(cuerpo), signal: control.signal,
        });
        control.signal.throwIfAborted();
        if (r.status === 429 || r.status >= 500) return { tipo: 'reintentar', desde: fechaReintento(r.headers.get('Retry-After')), limitado: r.status === 429 };
        const dato: unknown = r.status === 204 ? undefined : await r.json().catch(() => undefined);
        if (r.status === 401 && campos(dato).motivo === 'sesion-invalida') return { tipo: 'invalida' };
        if (r.status === 409 && ruta === 'renovar' && 'intento' in cuerpo
          && campos(dato).motivo === 'renovacion-en-gracia') return { tipo: 'gracia' };
        if (!r.ok) return { tipo: 'rechazada' };
        const valor = leer(dato, r.status);
        return valor === undefined ? { tipo: 'reintentar', desde: 0 } : { tipo: 'ok', valor };
      })(), control.signal);
    } catch {
      return { tipo: 'reintentar', desde: 0 };
    } finally {
      clearTimeout(alarma);
      vida.signal.removeEventListener('abort', cancelar);
    }
  }

  // La cola local conserva el orden de las respuestas Set-Cookie inclusive sin Web Locks.
  function encolar<T>(tarea: () => Promise<T>): Promise<T> {
    const siguiente = cola.then(tarea);
    cola = siguiente.then(() => undefined, () => undefined);
    return siguiente;
  }

  async function conCandado(tarea: () => Promise<void>, vigente: () => boolean): Promise<void> {
    while (vigente()) {
      if (!canal) return tarea();
      let entro = false;
      try {
        await locks.request(nombre, { ifAvailable: true }, async (lock) => {
          if (!lock) return;
          entro = true;
          if (vigente()) await tarea();
        });
      } catch (error) {
        if (entro) throw error;
        if (!vigente()) return;
        canal?.close();
        canal = undefined;
        despertar();
        continue;
      }
      if (entro || !vigente()) return;
      // Esperar el mensaje, no solo la liberación del lock: son colas de tareas distintas.
      await esperar(Date.now() + esperaPar, vida.signal, true);
    }
  }

  function renovar(explicita = false, forzar = explicita && recuperaciones.size > 0): Promise<string | null> {
    if (vida.signal.aborted || cierre || (invalidada && !explicita)) return Promise.resolve(obtenerPase());
    if (renovacion) {
      const era = epoca;
      return (explicita && invalidada) || (forzar && !revalidando) || (!explicita && revalidando)
        ? renovacion.then(() => era === epoca ? renovar(explicita, forzar) : null) : renovacion;
    }
    const revalidar = invalidada || forzar;
    if (!revalidar && (aplazarRenovacion() || Date.now() < proxima)) return Promise.resolve(obtenerPase());
    if (revalidar) {
      // La cookie puede haber cambiado después de un 401 o durante un sondeo.
      // Consultarla sin reutilizar avisos ni resultados en cola.
      const ahora = momento();
      ultimoAviso = Math.max(ultimoAviso, ahora);
      ultimoEstado = Math.max(ultimoEstado, ahora);
      invalidada = false;
      revalidando = true;
    }
    const era = epoca;
    const vio = revision;
    const arranque = !actual;
    const vigente = () => !vida.signal.aborted && !cierre && !invalidada && epoca === era;
    const turno = () => vigente() && (revalidar || (!aplazarRenovacion() && revision === vio));
    let enviado = false;
    const ejecutar = () => encolar(async () => {
      await conCandado(async () => {
        // Otra pestaña pudo recibir un Retry-After antes de cedernos este turno.
        await consultarPar(arranque, turno, revalidar);
        if (!turno() || (revalidar && Date.now() < renovarDesde)) return;
        enviado = true;
        const r = await pedir('renovar', {}, leerPase);
        if (!vigente()) return;
        const horaAviso = momento();
        if (r.tipo === 'ok') publicar(avisoPase('renovado', r.valor));
        else if (r.tipo === 'invalida') publicar({ tipo: 'invalida', momento: horaAviso });
        else publicar({ tipo: 'esperar', momento: horaAviso, desde: fechaProxima(r.tipo === 'reintentar' ? r.desde : 0, demora), demora: Math.min(30_000, demora * 2) });
      }, turno);
    });
    renovacion = (async () => {
      do {
        await ejecutar();
        if (!revalidar || enviado) break;
        while (vigente() && Date.now() < renovarDesde) await esperar(renovarDesde, vida.signal, true);
      } while (vigente());
      return obtenerPase();
    })().finally(() => { renovacion = undefined; revalidando = false; });
    return renovacion;
  }

  async function recuperar(intento: string, era: number, enviadoEn: number): Promise<boolean> {
    const control = new AbortController();
    recuperaciones.add(control);
    const vigente = () => !control.signal.aborted;
    const turno = () => vigente() && Date.now() >= renovarDesde;
    const sondear = (reconsulta = false) => pedir('renovar', reconsulta ? { intento, reconsulta } : { intento }, leerPase);
    let confirmada = false;
    const intentar = async (): Promise<Respuesta<Pase>> => {
      while (vigente()) {
        if (!turno()) {
          await esperar(renovarDesde, control.signal, true);
          continue;
        }
        let resultado: Respuesta<Pase> | undefined;
        await encolar(() => conCandado(async () => {
          await consultarPar(!actual, turno, true);
          if (!turno()) return;
          resultado = await sondear();
          // Una sola lectura nueva: la cookie sucesora puede haber llegado mientras se leía el 409.
          // No esperar otro turno con una cookie retirada que podría quedar fuera de la gracia.
          const releer = resultado.tipo === 'gracia' && turno();
          if (releer) resultado = await sondear(true);
          if (resultado.tipo === 'reintentar') {
            if (resultado.limitado) {
              publicar({ tipo: 'limite-renovar', momento: momento(), desde: fechaProxima(resultado.desde, 1000) });
            }
            if (releer) resultado = { tipo: 'rechazada' };
          }
          // Un cierre remoto detiene los reintentos, no una respuesta ya enviada de otra familia.
          if (resultado.tipo !== 'ok' || vida.signal.aborted || era !== epoca) return;
          confirmada = publicar(avisoPase('ingreso', resultado.valor, enviadoEn)) === true;
        }, turno));
        if (resultado) return resultado;
      }
      return { tipo: 'rechazada' };
    };
    try {
      // Un rechazo del intento no dice nada sobre la sesión de otra familia.
      await reintentar(intentar, vigente, control.signal);
      return confirmada;
    } finally {
      recuperaciones.delete(control);
    }
  }

  async function reintentar<T>(pedido: () => Promise<Respuesta<T>>, vigente: () => boolean,
    senal: AbortSignal, hasta = Infinity): Promise<Respuesta<T>> {
    let pausa = 1000;
    while (vigente()) {
      const r = await pedido();
      if (r.tipo !== 'reintentar' || !vigente()) return r;
      const hora = fechaProxima(r.desde, pausa);
      if (hora >= hasta) return { tipo: 'rechazada' };
      pausa = Math.min(30_000, pausa * 2);
      await esperar(hora, senal);
      if (Date.now() >= hasta) break;
    }
    return { tipo: 'rechazada' };
  }

  async function mostrarBoton(contenedor: HTMLElement): Promise<void> {
    if (vida.signal.aborted) throw vida.signal.reason;
    if (cierre) throw new Error('Se está cerrando la sesión.');
    quitarBoton();
    const agente = navigator.userAgent;
    if (/Instagram|FBAN|FBAV|FB_IAB|FB4A|TikTok|musical[_.]?ly|BytedanceWebview|com\.ss\.android\.ugc\.trill/i.test(agente)) {
      contenedor.textContent = textoNavegador;
      throw new Error(textoNavegador);
    }
    const modo = opciones.modo ?? (/iPhone/i.test(agente) ? 'redireccion' : 'ventana');
    const control = new AbortController();
    boton = { contenedor, control, edicion: ++edicion };
    const vigente = () => !control.signal.aborted;
    const gis = await mientrasVivo(cargarGIS(), control.signal);
    const pedirNonce = () => pedir('nonce', { modo }, (dato) => {
      const { nonce } = campos(dato);
      return typeof nonce === 'string' && nonce ? nonce : undefined;
    });
    const r = await reintentar(async () => {
      while (vigente() && Date.now() < ventanaDesde) await esperar(ventanaDesde, control.signal);
      return vigente() ? pedirNonce() : { tipo: 'rechazada' };
    }, vigente, control.signal);
    if (!vigente()) throw control.signal.reason;
    if (Date.now() < ventanaDesde) return mostrarBoton(contenedor);
    if (r.tipo !== 'ok') throw new Error('No se pudo preparar el ingreso con Google.');
    const config = { client_id: opciones.clienteGoogle, nonce: r.valor, auto_select: false } as const;
    if (modo === 'redireccion') gis.initialize({ ...config, ux_mode: 'redirect', login_uri: `${prefijo}/redireccion` });
    else {
      const vence = Date.now() + vigenciaNonce;
      let usado = false;
      gis.initialize({ ...config, ux_mode: 'popup', callback: async ({ credential }) => {
        if (usado || !vigente() || typeof credential !== 'string' || !credential) return;
        usado = true;
        const era = epoca;
        const habilitado = () => vigente() && Date.now() < vence && Date.now() >= ventanaDesde;
        let resultado: Respuesta<Pase> | undefined;
        let enviadoEn = 0;
        await encolar(() => conCandado(async () => {
          enviadoEn = momento();
          resultado = await pedir('ventana', { credential }, leerPase);
          if (resultado.tipo === 'reintentar' && resultado.limitado) {
            ventanaDesde = Math.max(ventanaDesde, fechaProxima(resultado.desde, 1000));
          }
          // Remontar cancela callbacks no enviados, no un ingreso ya enviado.
          if (vida.signal.aborted || era !== epoca) return;
          if (resultado.tipo === 'ok') publicar(avisoPase('ingreso', resultado.valor));
          else if (vigente() && resultado.tipo === 'invalida') publicar({ tipo: 'invalida', momento: momento() });
        }, habilitado));
        if (vida.signal.aborted || era !== epoca) return;
        let confirmada = resultado?.tipo === 'ok';
        if (resultado?.tipo === 'reintentar') {
          confirmada = !resultado.limitado && await recuperar(r.valor, era, enviadoEn);
          if (!vigente() || era !== epoca) return;
          if (!confirmada) { await remontar(contenedor); return; }
        }
        if (vigente()) contenedor.textContent = confirmada ? '' : 'No se pudo entrar con Google. Volvé a mostrar el botón.';
      } });
    }
    gis.renderButton(contenedor, { type: 'standard' });
  }

  function cerrar(): Promise<void> {
    if (cierre) return cierre;
    if (vida.signal.aborted) return Promise.reject(vida.signal.reason);
    // Mantener el pase original aunque venza durante la espera o cambie la cookie.
    const pase = ultimoPase;
    const familia = familiaDe(pase);
    const cuerpo = pase ? { pase } : {};
    const contenedor = boton?.contenedor;
    let confirmado = false;
    quitarBoton();
    epoca++;
    cancelarRecuperaciones();
    despertar();
    cancelarAlarma?.();
    const control = new AbortController();
    const terminar = () => control.abort();
    cierreRemoto = familia ? { familia, terminar } : undefined;
    vida.signal.addEventListener('abort', terminar, { once: true });
    const vigente = () => !control.signal.aborted;
    const intentar = async () => {
      let resultado: Respuesta<string | null> = { tipo: 'rechazada' };
      await encolar(() => conCandado(async () => {
        resultado = await pedir('cerrar', cuerpo, (dato, status) => {
          const { estado, familia: cerrada } = campos(dato);
          return status === 200 && estado === 'cerrado' && esFamilia(cerrada)
            && (!pase || familia === cerrada) ? cerrada : null;
        });
        if (vigente() && resultado.tipo === 'ok' && resultado.valor) {
          publicar({ tipo: 'cerrado', momento: momento(), familia: resultado.valor });
        }
      }, vigente));
      return resultado;
    };
    // Sin una credencial ligada a la familia, un segundo intento podría cerrar otra.
    cierre = (familia ? reintentar(intentar, vigente, control.signal) : intentar()).then((r) => {
      if (vida.signal.aborted) throw vida.signal.reason;
      if (vigente() && (r.tipo !== 'ok' || !r.valor)) throw new Error('No se pudo cerrar la sesión.');
      confirmado = true;
    }).finally(() => {
      vida.signal.removeEventListener('abort', terminar);
      cierreRemoto = undefined;
      cierre = undefined;
      if (!invalidada && proxima) agendar(proxima);
      if (confirmado && contenedor && !boton && !ultimoPase && !vida.signal.aborted) void remontar(contenedor);
    });
    return cierre;
  }

  function disponer(): void {
    if (vida.signal.aborted) return;
    vida.abort();
    cancelarRecuperaciones();
    quitarBoton();
    cancelarAlarma?.();
    canal?.close();
    canal = undefined;
    resultadoPropio = undefined;
    actual = undefined;
    ultimoPase = undefined;
    familiasCerradas.clear();
    entradas.clear();
    salidas.clear();
  }

  // El remontaje no es una cancelación esperada: si falla, el motivo queda en el
  // campo del contenedor ya existente (como el aviso de navegador no compatible)
  // y el botón sigue reintentando, un ciclo por vez, con esperas crecientes acotadas.
  async function remontar(contenedor: HTMLElement): Promise<void> {
    if (remontando) return;
    remontando = true;
    try {
      for (let pausa = 1000, intento = 0; intento < 3; intento++) {
        if (vida.signal.aborted || cierre) return;
        if (boton && boton.contenedor !== contenedor) return; // Un montaje explícito tomó otro contenedor.
        const previa = edicion;
        try {
          // El aviso anterior se limpia antes: después de montar, borraría el botón.
          contenedor.textContent = '';
          await mostrarBoton(contenedor);
          return;
        } catch (error) {
          if (vida.signal.aborted || cierre) return;
          // Ganó un montaje posterior a este intento: ceder el turno sin avisar.
          if (boton && boton.edicion > previa + 1) return;
          contenedor.textContent = error instanceof Error && error.message
            ? error.message : 'No se pudo volver a mostrar el botón.';
        }
        if (intento < 2) await esperar(Date.now() + pausa);
        pausa = Math.min(30_000, pausa * 2);
      }
    } finally {
      remontando = false;
    }
  }

  return {
    mostrarBoton, iniciar: () => renovar(true), obtenerPase,
    alEntrar: (fn) => vida.signal.aborted ? () => {} : suscribir(entradas, fn),
    alSalir: (fn) => vida.signal.aborted ? () => {} : suscribir(salidas, fn),
    cerrar, disponer,
  };
}
