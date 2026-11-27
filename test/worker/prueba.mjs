import { crearAlmacenMemoria, crearServidorIngreso, crearVerificadorPases } from './dist/servidor.js';

function exigir(condicion, descripcion) {
  if (!condicion) throw new Error(descripcion);
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export default {
  async test() {
    const origen = 'https://evento.example';
    const cliente = 'worker-falso.apps.googleusercontent.com';
    const ahora = () => 1_800_000_000_000;
    const google = await crypto.subtle.generateKey({
      name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256',
    }, true, ['sign', 'verify']);
    const googleJwk = { ...await crypto.subtle.exportKey('jwk', google.publicKey), kid: 'falsa' };
    const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const { atender } = crearServidorIngreso({
      origenes: [origen], paginaRedireccion: '/', ahora,
      google: { cliente, fetch: async (url) => {
        exigir(url === 'https://www.googleapis.com/oauth2/v3/certs', 'URL JWKS inesperada');
        return Response.json({ keys: [googleJwk] }, { headers: { 'Cache-Control': 'max-age=60' } });
      } },
      sesion: {
        firma: { kid: 'worker', privada: par.privateKey, publica: par.publicKey }, almacen: crearAlmacenMemoria(),
        claveSub: new Uint8Array(32).fill(4), claveRenovacion: new Uint8Array(32).fill(5),
      },
    });
    const post = (ruta, datos, Cookie) => atender(new Request(`${origen}/ingreso/${ruta}`, {
      method: 'POST', headers: { Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1', ...(Cookie && { Cookie }) },
      body: JSON.stringify(datos),
    }));
    const reto = await post('nonce', { modo: 'ventana' });
    exigir(reto.status === 200, 'No se emitió el desafío');
    const cookieReto = reto.headers.getSetCookie()[0].split(';', 1)[0];
    const { nonce } = await reto.json();
    const utf8 = new TextEncoder();
    const parte = (valor) => base64url(utf8.encode(JSON.stringify(valor)));
    const datos = `${parte({ alg: 'RS256', kid: 'falsa' })}.${parte({
      iss: 'accounts.google.com', aud: cliente, sub: 'persona', nonce, exp: ahora() / 1000 + 60,
    })}`;
    const firma = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', google.privateKey, utf8.encode(datos));
    const entrada = await post('ventana', { credential: `${datos}.${base64url(new Uint8Array(firma))}` }, cookieReto);
    exigir(entrada.status === 200, `Ingreso falso rechazado: ${entrada.status}`);
    const cookies = entrada.headers.getSetCookie();
    exigir(cookies.length === 2, 'No se conservaron ambos campos Set-Cookie');
    const cookie = cookies.find((valor) => valor.startsWith('__Host-suti-renovacion=')).split(';', 1)[0];
    const renovada = await post('renovar', {}, cookie);
    exigir(renovada.status === 200, 'Falló la renovación');
    const { pase } = await renovada.json();
    const jwks = await atender(new Request(`${origen}/.well-known/jwks.json`));
    const offline = await crearVerificadorPases(await jwks.json(), ahora);
    exigir((await offline(pase)).ok, 'Pase no verificable en workerd');
  },
};
