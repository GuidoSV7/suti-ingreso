const codificador = new TextEncoder();
const decodificador = new TextDecoder('utf-8', { fatal: true });
// En el correo, un U+FEFF inicial es parte del texto cifrado, no una marca de transporte.
const decodificadorCorreo = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function utf8(texto: string) { return codificador.encode(texto); }
export function deUtf8(bytes: Uint8Array) { return decodificador.decode(bytes); }

export function base64url(bytes: Uint8Array): string {
  let binario = '';
  for (const byte of bytes) binario += String.fromCharCode(byte);
  return btoa(binario).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function deBase64url(valor: string): Uint8Array<ArrayBuffer> | null {
  if (typeof valor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(valor) || valor.length % 4 === 1) return null;
  const bytes = Uint8Array.from(atob(valor.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  return base64url(bytes) === valor ? bytes : null;
}

export function aleatorio(longitud: number) { return crypto.getRandomValues(new Uint8Array(longitud)); }

export function materialClave(clave: Uint8Array, nombre: string): Uint8Array<ArrayBuffer> {
  if (!(clave instanceof Uint8Array) || clave.length !== 32) throw new TypeError(`${nombre} debe tener 32 bytes`);
  return new Uint8Array(clave);
}

export function importarHmac(clave: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey('raw', clave, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function huellaSub(clave: CryptoKey, sub: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', clave, utf8(`suti:sub:google:v1\0${sub}`))));
}

export async function huellaSecreto(secreto: Uint8Array<ArrayBuffer>): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', secreto)));
}

export function leerSecreto(secreto: string): Uint8Array<ArrayBuffer> | null {
  return typeof secreto === 'string' && secreto.length === 43 ? deBase64url(secreto) : null;
}

export async function secretoSucesor(clave: CryptoKey, anterior: Uint8Array<ArrayBuffer>) {
  const dominio = utf8('suti:renovar:sucesor:v1\0');
  const datos = new Uint8Array(dominio.length + anterior.length);
  datos.set(dominio);
  datos.set(anterior, dominio.length);
  return new Uint8Array(await crypto.subtle.sign('HMAC', clave, datos));
}

export function importarCorreo(clave: Uint8Array<ArrayBuffer>) {
  return crypto.subtle.importKey('raw', clave, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function parametrosCorreo(huella: string, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
  return { name: 'AES-GCM', iv, additionalData: utf8(`suti:correo:v1\0${huella}`) };
}

export async function cifrarCorreo(clave: CryptoKey, huella: string, correo: string): Promise<string> {
  const iv = aleatorio(12);
  const cifrado = await crypto.subtle.encrypt(parametrosCorreo(huella, iv), clave, utf8(correo));
  return `v1.${base64url(iv)}.${base64url(new Uint8Array(cifrado))}`;
}

export async function descifrarCorreo(clave: CryptoKey, huella: string, guardado: string): Promise<string | null> {
  const partes = guardado.split('.');
  if (partes.length !== 3 || partes[0] !== 'v1') return null;
  const iv = deBase64url(partes[1]);
  const cifrado = deBase64url(partes[2]);
  if (iv?.byteLength !== 12 || !cifrado || cifrado.byteLength < 16) return null;
  try {
    return decodificadorCorreo.decode(await crypto.subtle.decrypt(parametrosCorreo(huella, iv), clave, cifrado));
  } catch {
    return null;
  }
}

export function instante(reloj: () => number): number {
  const ahora = reloj();
  if (!Number.isSafeInteger(ahora) || ahora < 0 || ahora > 8_640_000_000_000_000) throw new TypeError('Reloj inválido');
  return ahora;
}
