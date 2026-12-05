import { crearVerificadorGoogle } from './google.js';
import type { ResolverClaveConexion } from './limites.js';
import { crearRutas, type OpcionesRutas } from './rutas.js';
import { crearSesiones, type ConfigSesion } from './sesion.js';

export { crearVerificadorGoogle, type MotivoGoogle, type ResultadoGoogle } from './google.js';
export { claveConexionCloudflare, crearClaveConexionXForwardedFor, type ResolverClaveConexion } from './limites.js';
export {
  crearRutas, crearAlmacenNoncesMemoria, type AlmacenNonces, type DesafioNonce, type ModoIngreso, type OpcionesRutas,
  type EmisionRutas, type PersonaGoogleRutas, type SesionesRutas, type ValidarGoogleRutas,
} from './rutas.js';
export {
  crearAlmacenMemoria, type AlmacenSesion, type CorreoBuscado, type CorreoGuardado, type PersonaGuardada, type FamiliaNueva,
  type DatosRenovacion, type ObjetivoCierre, type ResultadoRecuperacion,
} from './almacen.js';
export { crearAlmacenSQLite, type ConexionSQLite } from './sqlite.js';
export {
  crearSesiones, type ConfigSesion, type Sesiones, type CredencialCierre, type CredencialesSesion,
  type ContextoIngreso, type PersonaVerificada, type PaseSesion,
} from './sesion.js';
export {
  crearVerificadorPases, type Jwks, type LlaveFirma, type LlaveAnterior, type LlavePublica,
  type DatosExtra, type VerificacionPase, type VerificarPase,
} from './pase.js';

export interface ConfigServidorIngreso extends Omit<OpcionesRutas, 'validarGoogle' | 'sesiones' | 'claveConexion'> {
  claveConexion: ResolverClaveConexion | false;
  google: { cliente: string; fetch?: typeof fetch };
  sesion: ConfigSesion;
}

export function crearServidorIngreso({ google, sesion, claveConexion, ...rutas }: ConfigServidorIngreso) {
  if (typeof claveConexion !== 'function' && claveConexion !== false) {
    throw new TypeError('claveConexion debe ser una función o false (solo para pruebas o uso local)');
  }
  const ahora = rutas.ahora ?? sesion.reloj ?? Date.now;
  const sesiones = crearSesiones({ ...sesion, reloj: sesion.reloj ?? ahora });
  const validarGoogle = crearVerificadorGoogle({ ...google, ahora, consumirNonce: () => false });
  return { atender: crearRutas({ ...rutas, claveConexion, ahora, validarGoogle, sesiones }), sesiones };
}
