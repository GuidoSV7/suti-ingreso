import { datosRenovacion, PLAZO_RENOVACION_MS } from './almacen.js';
import type { AlmacenSesion, DatosRenovacion, ObjetivoCierre, ResultadoRecuperacion } from './almacen.js';
import {
  aleatorio, base64url, cifrarCorreo, deBase64url, descifrarCorreo, huellaSecreto, huellaSub, importarCorreo, importarHmac,
  instante, leerSecreto, materialClave, secretoSucesor, utf8,
} from './cripto-sesion.js';
import { emitirPase, PLAZO_PASE_SEG, prepararFirma, serializarExtra } from './pase.js';
import type { DatosExtra, Jwks, LlaveAnterior, LlaveFirma, VerificacionPase } from './pase.js';

export interface ConfigSesion {
  almacen: AlmacenSesion;
  firma: LlaveFirma;
  anteriores?: readonly LlaveAnterior[];
  claveSub: Uint8Array;
  claveRenovacion: Uint8Array;
  /** Sin clave, no se guarda el correo. */
  claveCorreo?: Uint8Array;
  /** Milisegundos Unix; por defecto, Date.now. */
  reloj?: () => number;
  extra?: (usuario: string, contexto: ContextoIngreso) => DatosExtra | undefined | Promise<DatosExtra | undefined>;
}

export interface ContextoIngreso { correoVerificado: boolean }
export interface PersonaVerificada {
  sub: string;
  /** Solo pasar el correo si ya se verificó. */
  correo?: string;
  correoVerificado?: boolean;
}
export interface CredencialesSesion { pase: string; vence: number; secreto: string }
export type CredencialCierre = { pase: string } | { secreto: string };
export type PaseSesion = Pick<CredencialesSesion, 'pase' | 'vence'>;

export interface Sesiones {
  /** El intento se pasa solo al crear una familia con un desafío de ventana consumido. */
  entrar(persona: PersonaVerificada, intento?: string): Promise<CredencialesSesion & { vinculoIntento?: string }>;
  renovar(secreto: string): Promise<CredencialesSesion | null>;
  recuperar(secreto: string, intento: string, vinculo: string, reconsulta?: boolean): Promise<ResultadoRecuperacion<PaseSesion>>;
  cerrar(secreto: string): Promise<void>;
  /** Solo para revocar: devuelve la familia confirmada o null si no es confirmable. */
  confirmarCierre(credencial: CredencialCierre): Promise<string | null>;
  verificar(pase: string): Promise<VerificacionPase>;
  jwks(): Promise<Jwks>;
  /** Borra persona, sus familias, huellas y correo cifrado (S13). */
  borrarPersona(usuario: string): Promise<void>;
  /** Solo existe al configurar claveCorreo. No se expone por HTTP. */
  correoDe?(usuario: string): Promise<string | null>;
  /**
   * Devuelve el usuario de la persona cuyo correo guardado coincide con el recibido, o null si no hay
   * ninguna (persona sin sesión no es error). La comparación es exacta, contra el correo que Google
   * trajo verificado. Solo existe al configurar claveCorreo y con un almacén que implemente
   * listarCorreos; no hay ruta HTTP y el correo no va al registro. El borrado en cascada queda en
   * borrarPersona(usuario); si vuelve a entrar, es una persona nueva con otro identificador (S13).
   */
  buscarPersonaPorCorreo?(correo: string): Promise<string | null>;
}

function esIdentificador(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length === 22 && deBase64url(valor)?.length === 16;
}

function datosVinculo(metadatos: string, intento: string) {
  return utf8(`suti:recuperar:intento:v2\0${metadatos}\0${intento}`);
}

/** Recibe una identidad que ya verificó el llamador; no valida comprobantes de Google. */
export function crearSesiones(config: ConfigSesion): Sesiones {
  const { almacen, reloj = Date.now, extra: calcularExtra } = config;
  if (typeof almacen?.confirmarCierre !== 'function') throw new TypeError('El almacén debe implementar confirmarCierre');
  if (typeof almacen.recuperar !== 'function') throw new TypeError('El almacén debe implementar recuperar');
  const leerReloj = () => instante(reloj);
  const activa = { ...config.firma };
  const anteriores = config.anteriores?.map((llave) => ({ ...llave })) ?? [];
  const sub = materialClave(config.claveSub, 'claveSub');
  const renovacion = materialClave(config.claveRenovacion, 'claveRenovacion');
  const correo = config.claveCorreo === undefined ? undefined : materialClave(config.claveCorreo, 'claveCorreo');
  if (correo && typeof almacen.leerCorreo !== 'function') {
    throw new TypeError('El almacén debe implementar leerCorreo cuando se configura claveCorreo');
  }

  let llaves: ReturnType<typeof prepararFirma> | undefined;
  let secretos: ReturnType<typeof importarSecretos> | undefined;
  const firmaLista = () => llaves ??= prepararFirma(activa, anteriores, reloj);
  const secretosListos = () => secretos ??= importarSecretos();

  async function importarSecretos() {
    const [claveSub, claveRenovacion, claveCorreo] = await Promise.all([
      importarHmac(sub),
      crypto.subtle.importKey('raw', renovacion, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
      correo && importarCorreo(correo),
    ]);
    return { claveSub, claveRenovacion, claveCorreo };
  }

  async function firmarRenovacion(datos: DatosRenovacion, firma: Awaited<ReturnType<typeof prepararFirma>>) {
    const privada = firma.privadas.get(datos.kid);
    if (!privada) throw new Error('Falta la llave privada para repetir la renovación');
    return emitirPase(datos, privada);
  }

  async function correoDe(usuario: string): Promise<string | null> {
    const guardado = await almacen.leerCorreo!(usuario);
    if (!guardado) return null;
    const { claveCorreo } = await secretosListos();
    return descifrarCorreo(claveCorreo!, guardado.huellaSub, guardado.correoCifrado);
  }

  async function buscarPersonaPorCorreo(correoBuscado: string): Promise<string | null> {
    if (typeof correoBuscado !== 'string') throw new TypeError('El correo debe ser una cadena');
    const { claveCorreo } = await secretosListos();
    for (const { usuario, huellaSub, correoCifrado } of await almacen.listarCorreos!()) {
      const plano = await descifrarCorreo(claveCorreo!, huellaSub, correoCifrado);
      if (plano === correoBuscado) return usuario;
    }
    return null;
  }

  return {
    ...(correo && { correoDe }),
    ...((correo && typeof almacen.listarCorreos === 'function') && { buscarPersonaPorCorreo }),
    async entrar(persona, intento) {
      if (typeof persona.sub !== 'string' || !persona.sub || /[\uD800-\uDFFF]/u.test(persona.sub)) {
        throw new TypeError('sub verificado inválido');
      }
      if (intento !== undefined && !esIdentificador(intento)) throw new TypeError('Intento inválido');
      const [firma, claves] = await Promise.all([firmaLista(), secretosListos()]);
      const huella = await huellaSub(claves.claveSub, persona.sub);
      const correoCifrado = claves.claveCorreo && persona.correo !== undefined
        ? await cifrarCorreo(claves.claveCorreo, huella, persona.correo) : undefined;
      const usuario = await almacen.guardarPersona({
        usuario: base64url(aleatorio(16)), huellaSub: huella, ...(correoCifrado === undefined ? {} : { correoCifrado }),
      });
      const extra = serializarExtra(await calcularExtra?.(usuario, { correoVerificado: persona.correoVerificado === true }));
      const secreto = aleatorio(32);
      const huellaInicial = await huellaSecreto(secreto);
      const ahora = leerReloj();
      const familia = { usuario, extra, familia: base64url(aleatorio(16)), vence: ahora + PLAZO_RENOVACION_MS };
      const pase = await emitirPase(datosRenovacion(familia, activa.kid, ahora), firma.privadas.get(activa.kid)!);
      let vinculoIntento: string | undefined;
      if (intento !== undefined) {
        const metadatos = `v2.${familia.familia}.${pase.vence - PLAZO_PASE_SEG}.${activa.kid}`;
        const mac = await crypto.subtle.sign('HMAC', claves.claveRenovacion, datosVinculo(metadatos, intento));
        vinculoIntento = `${metadatos}.${base64url(new Uint8Array(mac))}`;
      }
      if (!await almacen.crearFamilia(familia, huellaInicial)) throw new Error('La persona ya no existe');
      return { ...pase, secreto: base64url(secreto), ...(vinculoIntento && { vinculoIntento }) };
    },
    async renovar(secreto) {
      const anterior = leerSecreto(secreto);
      if (!anterior) return null;
      const [firma, claves] = await Promise.all([firmaLista(), secretosListos()]);
      const [huella, siguiente] = await Promise.all([
        huellaSecreto(anterior), secretoSucesor(claves.claveRenovacion, anterior),
      ]);
      const huellaSiguiente = await huellaSecreto(siguiente);
      const giro = await almacen.rotar(huella, huellaSiguiente, leerReloj, activa.kid);
      if (!giro) return null;
      // Pendiente «Sesión R4-002»: el giro ya se guardó antes de firmar y un fallo en la
      // firma podría perder la respuesta. Con los mismos datos del giro, la firma EdDSA
      // es determinista y reproduce el mismo pase, así que se repite una vez; si vuelve
      // a fallar se propaga como error de infraestructura y el reintento con el pase
      // anterior sigue cubierto por la gracia de 10 segundos.
      let pase;
      try {
        pase = await firmarRenovacion(giro, firma);
      } catch {
        pase = await firmarRenovacion(giro, firma);
      }
      return { ...pase, secreto: base64url(siguiente) };
    },
    async recuperar(secreto, intento, vinculo, reconsulta = false) {
      const bytes = leerSecreto(secreto);
      if (!bytes || !esIdentificador(intento)) return 'ingreso-no-confirmado';
      const partes = /^v2\.([A-Za-z0-9_-]{22})\.(0|[1-9][0-9]{0,12})\.([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{43})$/.exec(vinculo);
      if (!partes || partes[0] !== vinculo) return 'ingreso-no-confirmado';
      const [, familia, iat, kid, etiqueta] = partes;
      const mac = deBase64url(etiqueta);
      const emitido = Number(iat) * 1_000;
      const vence = emitido + PLAZO_PASE_SEG * 1_000;
      if (!esIdentificador(familia) || !mac || !Number.isSafeInteger(vence)) return 'ingreso-no-confirmado';
      const { claveRenovacion } = await secretosListos();
      const metadatos = vinculo.slice(0, vinculo.lastIndexOf('.'));
      if (!await crypto.subtle.verify('HMAC', claveRenovacion, mac, datosVinculo(metadatos, intento))) return 'ingreso-no-confirmado';
      const datos = await almacen.recuperar(await huellaSecreto(bytes), familia, leerReloj, kid, reconsulta);
      if (!datos || typeof datos === 'string') return datos;
      const firma = await firmaLista();
      const kidFirma = firma.privadas.has(kid) ? kid : activa.kid;
      if (leerReloj() >= vence) return 'ingreso-no-confirmado';
      // Pendiente «Sesión R4-002»: el almacén ya consumió el intento antes de firmar y
      // un fallo en la firma perdería la respuesta. Con los datos fijados por el almacén
      // la firma EdDSA es determinista y reproduce el mismo pase, así que se repite una
      // vez; si vuelve a fallar se propaga como error de infraestructura.
      let pase;
      try {
        pase = await firmarRenovacion({ ...datos, kid: kidFirma, emitido }, firma);
      } catch {
        pase = await firmarRenovacion({ ...datos, kid: kidFirma, emitido }, firma);
      }
      return leerReloj() < vence ? pase : 'ingreso-no-confirmado';
    },
    async cerrar(secreto) {
      const bytes = leerSecreto(secreto);
      if (bytes) await almacen.cerrar(await huellaSecreto(bytes));
    },
    async confirmarCierre(credencial) {
      let objetivo: ObjetivoCierre;
      if ('pase' in credencial) {
        if (!credencial.pase) return null;
        const pase = await (await firmaLista()).verificarParaCierre(credencial.pase);
        if (!pase.ok) return null;
        objetivo = { familia: pase.familia, usuario: pase.usuario, hasta: pase.emitido + PLAZO_RENOVACION_MS };
      } else {
        const bytes = leerSecreto(credencial.secreto);
        if (!bytes) return null;
        objetivo = { huella: await huellaSecreto(bytes) };
      }
      return almacen.confirmarCierre(objetivo, leerReloj);
    },
    async verificar(pase) { return (await firmaLista()).verificar(pase); },
    async jwks() { return { keys: (await firmaLista()).jwks.map((llave) => ({ ...llave })) }; },
    async borrarPersona(usuario) { await almacen.borrarPersona(usuario); },
  };
}
