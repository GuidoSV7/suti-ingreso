import { datosRenovacion, PLAZO_RENOVACION_MS } from './almacen.js';
import type { AlmacenSesion, ObjetivoCierre } from './almacen.js';
import {
  aleatorio, base64url, cifrarCorreo, huellaSecreto, huellaSub, importarCorreo, importarHmac,
  instante, leerSecreto, materialClave, secretoSucesor,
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

export interface Sesiones {
  entrar(persona: PersonaVerificada): Promise<CredencialesSesion>;
  renovar(secreto: string): Promise<CredencialesSesion | null>;
  cerrar(secreto: string): Promise<void>;
  /** Solo para revocar: devuelve la familia confirmada o null si no es confirmable. */
  confirmarCierre(credencial: CredencialCierre): Promise<string | null>;
  verificar(pase: string): Promise<VerificacionPase>;
  jwks(): Promise<Jwks>;
  borrarPersona(usuario: string): Promise<void>;
}

/** Recibe una identidad que ya verificó el llamador; no valida comprobantes de Google. */
export function crearSesiones(config: ConfigSesion): Sesiones {
  const { almacen, reloj = Date.now, extra: calcularExtra } = config;
  if (typeof almacen?.confirmarCierre !== 'function') throw new TypeError('El almacén debe implementar confirmarCierre');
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
      importarHmac(sub), importarHmac(renovacion), correo && importarCorreo(correo),
    ]);
    return { claveSub, claveRenovacion, claveCorreo };
  }

  return {
    async entrar(persona) {
      if (typeof persona.sub !== 'string' || !persona.sub || /[\uD800-\uDFFF]/u.test(persona.sub)) {
        throw new TypeError('sub verificado inválido');
      }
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
      if (!await almacen.crearFamilia(familia, huellaInicial)) throw new Error('La persona ya no existe');
      return { ...pase, secreto: base64url(secreto) };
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
      const privada = firma.privadas.get(giro.kid);
      if (!privada) throw new Error('Falta la llave privada para repetir la renovación');
      return { ...await emitirPase(giro, privada), secreto: base64url(siguiente) };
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
