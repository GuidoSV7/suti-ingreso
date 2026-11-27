const codificador = new TextEncoder();
const url = 'https://www.googleapis.com/oauth2/v3/certs';

export function codificarParte(valor) {
  return Buffer.from(JSON.stringify(valor)).toString('base64url');
}

export async function crearGoogleFalso({
  cliente = 'cliente-prueba.apps.googleusercontent.com',
  ahora = Date.now,
} = {}) {
  const pares = new Map(await Promise.all(['principal', 'rotada', 'ajena'].map(async (kid) => {
    const par = await crypto.subtle.generateKey({
      name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256',
    }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', par.publicKey);
    return [kid, { privada: par.privateKey, publica: { ...jwk, kid, use: 'sig' } }];
  })));

  function respuestaLlaves({ kids = ['principal'], cacheControl = 'public, max-age=60', edad } = {}) {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (cacheControl !== null) headers.set('Cache-Control', cacheControl);
    if (edad !== undefined) headers.set('Age', String(edad));
    return new Response(JSON.stringify({ keys: kids.map((kid) => pares.get(kid).publica) }), { headers });
  }

  return {
    cliente,
    respuestaLlaves,
    async fetch(destino) {
      if (destino !== url) throw new Error('URL inesperada para las llaves de prueba');
      return respuestaLlaves();
    },
    async comprobante({ cabecera = {}, cuerpo = {}, firmarCon = 'principal' } = {}) {
      const datos = `${codificarParte({ alg: 'RS256', kid: 'principal', ...cabecera })}.${codificarParte({
        iss: 'https://accounts.google.com', aud: cliente, exp: Math.floor(ahora() / 1000) + 3600,
        sub: 'persona-google', nonce: 'nonce-prueba', ...cuerpo,
      })}`;
      const firma = await crypto.subtle.sign(
        'RSASSA-PKCS1-v1_5', pares.get(firmarCon).privada, codificador.encode(datos),
      );
      return `${datos}.${Buffer.from(firma).toString('base64url')}`;
    },
  };
}
