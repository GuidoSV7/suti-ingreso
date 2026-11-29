import { datosRenovacion, PLAZO_RENOVACION_MS } from './almacen.js';
import type { AlmacenSesion, DatosRenovacion, ObjetivoCierre, ResultadoRecuperacion } from './almacen.js';
import {
  aleatorio, base64url, cifrarCorreo, deBase64url, huellaSecreto, huellaSub, importarCorreo, importarHmac,
  instante, leerSecreto, materialClave, secretoSucesor, utf8,
} from './cripto-sesion.js';
import { emitirPase, prepararFirma, serializarExtra } from './pase.js';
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
  extra?: (usuario: string) => DatosExtra | Promise<DatosExtra>;
}

export interface PersonaVerificada { sub: string; correo?: string }
export interface CredencialesSesion { pase: string; vence: number; secreto: string }
export type CredencialCierre = { pase: string } | { secreto: string };
export type PaseSesion = Pick<CredencialesSesion, 'pase' | 'vence'>;

export interface Sesiones {
  /** El intento se pasa solo al crear una familia con un desafío de ventana consumido. */
  entrar(persona: PersonaVerificada, intento?: string): Promise<CredencialesSesion & { vinculoIntento?: string }>;
  renovar(secreto: string): Promise<CredencialesSesion | null>;
  recuperar(secreto: string, intento: string, vinculo: string): Promise<ResultadoRecuperacion<PaseSesion>>;
  cerrar(secreto: string): Promise<void>;
  /** Solo para revocar: devuelve la familia confirmada o null si no es confirmable. */
  confirmarCierre(credencial: CredencialCierre): Promise<string | null>;
  verificar(pase: string): Promise<VerificacionPase>;
  jwks(): Promise<Jwks>;
  borrarPersona(usuario: string): Promise<void>;
}

function esIdentificador(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length === 22 && deBase64url(valor)?.length === 16;
}

function datosVinculo(familia: string, intento: string) {
  return utf8(`suti:recuperar:intento:v1\0${familia}\0${intento}`);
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

  return {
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
      const extra = serializarExtra(calcularExtra ? await calcularExtra(usuario) : {});
      const secreto = aleatorio(32);
      const huellaInicial = await huellaSecreto(secreto);
      const ahora = leerReloj();
      const familia = { usuario, extra, familia: base64url(aleatorio(16)), vence: ahora + PLAZO_RENOVACION_MS };
      const pase = await emitirPase(datosRenovacion(familia, activa.kid, ahora), firma.privadas.get(activa.kid)!);
      const mac = intento === undefined ? undefined
        : await crypto.subtle.sign('HMAC', claves.claveRenovacion, datosVinculo(familia.familia, intento));
      if (!await almacen.crearFamilia(familia, huellaInicial)) throw new Error('La persona ya no existe');
      return { ...pase, secreto: base64url(secreto),
        ...(mac && { vinculoIntento: `${familia.familia}.${base64url(new Uint8Array(mac))}` }) };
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
      return { ...await firmarRenovacion(giro, firma), secreto: base64url(siguiente) };
    },
    async recuperar(secreto, intento, vinculo) {
      const bytes = leerSecreto(secreto);
      if (!bytes || !esIdentificador(intento) || vinculo.length !== 66) return 'ingreso-no-confirmado';
      const [familia, etiqueta] = vinculo.split('.', 2);
      const mac = etiqueta?.length === 43 && deBase64url(etiqueta);
      if (!esIdentificador(familia) || !mac) return 'ingreso-no-confirmado';
      const { claveRenovacion } = await secretosListos();
      if (!await crypto.subtle.verify('HMAC', claveRenovacion, mac, datosVinculo(familia, intento))) return 'ingreso-no-confirmado';
      const firma = await firmaLista();
      const datos = await almacen.recuperar(await huellaSecreto(bytes), familia, leerReloj, activa.kid);
      return datos && datos !== 'ingreso-no-confirmado' ? firmarRenovacion(datos, firma) : datos;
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
