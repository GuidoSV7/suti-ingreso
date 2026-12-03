import { base64url, deBase64url, deUtf8, instante, utf8 } from './cripto-sesion.js';
import type { DatosRenovacion } from './almacen.js';

export const PLAZO_PASE_SEG = 15 * 60;

type ValorJson = null | string | boolean | number | readonly ValorJson[] | DatosExtra;
export type DatosExtra = { readonly [clave: string]: ValorJson };

export interface LlaveFirma {
  kid: string;
  publica: CryptoKey;
  privada: CryptoKey;
}

export type LlaveAnterior = Omit<LlaveFirma, 'privada'> & { privada?: CryptoKey };

export interface LlavePublica {
  kty: 'OKP';
  crv: 'Ed25519';
  kid: string;
  x: string;
  alg?: 'EdDSA';
  use?: 'sig';
}

export interface Jwks { keys: readonly LlavePublica[] }

export type VerificacionPase =
  | { ok: true; usuario: string; vence: number; via: 'google'; extra: DatosExtra }
  | { ok: false; motivo: 'formato' | 'algoritmo' | 'llave' | 'firma' | 'contenido' | 'vencido' };

export type VerificarPase = (pase: string) => Promise<VerificacionPase>;

function kidValido(kid: unknown): kid is string {
  return typeof kid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(kid);
}

function objeto(valor: unknown): valor is Record<string, unknown> {
  return !!valor && typeof valor === 'object' && !Array.isArray(valor);
}

function jsonCodificado(valor: unknown): string { return base64url(utf8(JSON.stringify(valor))); }

export function serializarExtra(extra: DatosExtra | undefined): string {
  if (extra === undefined) return 'null';
  const json = JSON.stringify(extra);
  if (json === undefined || !objeto(JSON.parse(json))) throw new TypeError('extra debe ser un objeto JSON');
  return json;
}

type PaseComprobado = Extract<VerificacionPase, { ok: false }> | (
  Extract<VerificacionPase, { ok: true }> & { familia: string; emitido: number; ahora: number }
);

function leerJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(deUtf8(bytes)); }
  catch { return undefined; }
}

function verificarConLlaves(llaves: ReadonlyMap<string, CryptoKey>, reloj: () => number) {
  async function comprobar(pase: string): Promise<PaseComprobado> {
    if (typeof pase !== 'string') return { ok: false, motivo: 'formato' };
    const partes = pase.split('.');
    if (partes.length !== 3) return { ok: false, motivo: 'formato' };
    const [cabecera, cuerpo] = partes;
    const [encabezado, datos, firma] = partes.map(deBase64url);
    if (!encabezado || !datos || firma?.length !== 64) return { ok: false, motivo: 'formato' };
    const header = leerJson(encabezado);
    if (!objeto(header) || header.typ !== 'JWT' || 'crit' in header || 'b64' in header) return { ok: false, motivo: 'formato' };
    if (header.alg !== 'EdDSA') return { ok: false, motivo: 'algoritmo' };
    const llave = kidValido(header.kid) ? llaves.get(header.kid) : undefined;
    if (!llave) return { ok: false, motivo: 'llave' };
    if (!await crypto.subtle.verify('Ed25519', llave, firma, utf8(`${cabecera}.${cuerpo}`))) return { ok: false, motivo: 'firma' };
    const payload = leerJson(datos);
    if (payload === undefined) return { ok: false, motivo: 'formato' };
    if (!objeto(payload)) return { ok: false, motivo: 'contenido' };
    const { sub, via, iat, exp, familia, extra } = payload;
    const ahora = instante(reloj);
    const emitido = typeof iat === 'number' ? iat * 1000 : NaN;
    if (typeof sub !== 'string' || !sub || typeof familia !== 'string' || !familia || via !== 'google'
      || typeof iat !== 'number' || !Number.isSafeInteger(iat) || iat < 0 || emitido - ahora > 30_000
      || typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp !== iat + PLAZO_PASE_SEG
      || (extra !== undefined && !objeto(extra))) return { ok: false, motivo: 'contenido' };
    return { ok: true, usuario: sub, vence: exp, via, extra: (extra ?? {}) as DatosExtra, familia, emitido, ahora };
  }

  const verificar: VerificarPase = async (pase) => {
    try {
      const comprobado = await comprobar(pase);
      if (!comprobado.ok) return comprobado;
      const { usuario, vence, via, extra, ahora } = comprobado;
      if (Math.floor(ahora / 1000) >= vence) return { ok: false, motivo: 'vencido' };
      return { ok: true, usuario, vence, via, extra };
    } catch {
      return { ok: false, motivo: 'formato' };
    }
  };
  return { verificar, verificarParaCierre: comprobar };
}

/** Importa una instantánea del JWKS; el verificador resultante no usa red ni almacén. */
export async function crearVerificadorPases(jwks: Jwks, reloj: () => number = Date.now): Promise<VerificarPase> {
  if (!Array.isArray(jwks?.keys) || !jwks.keys.length) throw new TypeError('JWKS vacío o inválido');
  const llaves = new Map<string, CryptoKey>();
  for (const jwk of jwks.keys) {
    if (!jwk || !kidValido(jwk.kid) || jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || 'd' in jwk
      || (jwk.alg !== undefined && jwk.alg !== 'EdDSA') || (jwk.use !== undefined && jwk.use !== 'sig')
      || deBase64url(jwk.x)?.length !== 32) throw new TypeError('JWK Ed25519 inválida');
    if (llaves.has(jwk.kid)) throw new TypeError('kid repetido');
    llaves.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, 'Ed25519', false, ['verify']));
  }
  return verificarConLlaves(llaves, reloj).verificar;
}

export async function prepararFirma(activa: LlaveFirma, anteriores: readonly LlaveAnterior[], reloj: () => number) {
  if (!activa.privada) throw new TypeError('Falta la llave privada Ed25519 activa');
  const llaves = new Map<string, CryptoKey>();
  const privadas = new Map<string, CryptoKey>();
  const jwks: LlavePublica[] = [];
  for (const { kid, publica, privada } of [activa, ...anteriores]) {
    if (!kidValido(kid)) throw new TypeError('kid inválido');
    if (llaves.has(kid)) throw new TypeError('kid repetido');
    if (publica?.type !== 'public' || publica.algorithm.name !== 'Ed25519' || !publica.extractable || !publica.usages.includes('verify')) {
      throw new TypeError('Se requiere una llave pública Ed25519 exportable para verificar');
    }
    const { x } = await crypto.subtle.exportKey('jwk', publica);
    if (typeof x !== 'string' || deBase64url(x)?.length !== 32) throw new TypeError('JWK Ed25519 inválida');
    if (privada !== undefined) {
      if (privada?.type !== 'private' || privada.algorithm.name !== 'Ed25519' || !privada.usages.includes('sign')) {
        throw new TypeError('Se requiere una llave privada Ed25519 para firmar');
      }
      const prueba = utf8('suti:prueba-par-ed25519:v1');
      const firma = await crypto.subtle.sign('Ed25519', privada, prueba);
      if (!await crypto.subtle.verify('Ed25519', publica, firma, prueba)) throw new TypeError('Las llaves de firma no coinciden');
      privadas.set(kid, privada);
    }
    llaves.set(kid, publica);
    jwks.push({ kty: 'OKP', crv: 'Ed25519', kid, alg: 'EdDSA', use: 'sig', x });
  }
  return { jwks, privadas, ...verificarConLlaves(llaves, reloj) };
}

export async function emitirPase(datos: DatosRenovacion, privada: CryptoKey) {
  const iat = Math.floor(datos.emitido / 1000);
  const vence = iat + PLAZO_PASE_SEG;
  const encabezado = jsonCodificado({ alg: 'EdDSA', typ: 'JWT', kid: datos.kid });
  const extra: DatosExtra | null = JSON.parse(datos.extra);
  const cuerpo = jsonCodificado({
    sub: datos.usuario, via: 'google', iat, exp: vence, familia: datos.familia, ...(extra !== null && { extra }),
  });
  const sinFirma = `${encabezado}.${cuerpo}`;
  const firma = await crypto.subtle.sign('Ed25519', privada, utf8(sinFirma));
  return { pase: `${sinFirma}.${base64url(new Uint8Array(firma))}`, vence };
}
