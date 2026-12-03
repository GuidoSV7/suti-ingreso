import { claveConexionCloudflare, crearAlmacenMemoria, crearServidorIngreso, crearVerificadorPases } from './dist/servidor.js';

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
    let instante = 1_800_000_000_000;
    const ahora = () => instante;
    const google = await crypto.subtle.generateKey({
      name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256',
    }, true, ['sign', 'verify']);
    const googleJwk = { ...await crypto.subtle.exportKey('jwk', google.publicKey), kid: 'falsa' };
    const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    let llamadasExtra = 0;
    const correo = 'worker@example.test';
    const { atender, sesiones } = crearServidorIngreso({
      origenes: [origen], paginaRedireccion: '/', ahora,
      // Cabecera simulada de un ingreso confiable y clave larga para ejercitar Web Crypto.
      claveConexion(pedido) {
        const ip = claveConexionCloudflare(pedido);
        exigir(ip === '2001:db8::123', 'No se resolvió la IP de Cloudflare');
        return ip.repeat(32);
      },
      google: { cliente, fetch: async (url) => {
        exigir(url === 'https://www.googleapis.com/oauth2/v3/certs', 'URL JWKS inesperada');
        return Response.json({ keys: [googleJwk] }, { headers: { 'Cache-Control': 'max-age=60' } });
      } },
      sesion: {
        firma: { kid: 'worker', privada: par.privateKey, publica: par.publicKey }, almacen: crearAlmacenMemoria(),
        claveSub: new Uint8Array(32).fill(4), claveRenovacion: new Uint8Array(32).fill(5),
        claveCorreo: new Uint8Array(32).fill(6),
        extra(usuario, contexto) {
          exigir(usuario !== 'persona' && JSON.stringify(contexto) === '{"correoVerificado":true}', 'Contexto de extra incorrecto');
          llamadasExtra++;
        },
      },
    });
    const post = (ruta, datos, Cookie) => atender(new Request(`${origen}/ingreso/${ruta}`, {
      method: 'POST', headers: {
        Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1',
        'CF-Connecting-IP': '2001:db8::123', ...(Cookie && { Cookie }),
      },
      body: JSON.stringify(datos),
    }));
    const reto = await post('nonce', { modo: 'ventana' });
    exigir(reto.status === 200, 'No se emitió el desafío');
    const cookieReto = reto.headers.getSetCookie()[0].split(';', 1)[0];
    const { nonce } = await reto.json();
    for (let i = 0; i < 11; i++) {
      const rechazo = await post('ventana', { credential: 'falso' }, cookieReto);
      exigir(rechazo.status === (i < 10 ? 401 : 429), 'Límite incorrecto para clave larga');
      exigir(rechazo.headers.get('Retry-After') === (i < 10 ? null : '60'), 'Retry-After incorrecto');
      exigir(rechazo.headers.getSetCookie().length === 0, 'Un rechazo emitió cookies');
    }
    const utf8 = new TextEncoder();
    const parte = (valor) => base64url(utf8.encode(JSON.stringify(valor)));
    const datos = `${parte({ alg: 'RS256', kid: 'falsa' })}.${parte({
      iss: 'accounts.google.com', aud: cliente, sub: 'persona', nonce, exp: ahora() / 1000 + 60,
      email: correo, email_verified: true,
    })}`;
    const firma = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', google.privateKey, utf8.encode(datos));
    const entrada = await post('ventana', { credential: `${datos}.${base64url(new Uint8Array(firma))}` }, cookieReto);
    exigir(entrada.status === 200, `Ingreso falso rechazado: ${entrada.status}`);
    const cookies = entrada.headers.getSetCookie();
    exigir(cookies.length === 3, 'No se conservaron los tres campos Set-Cookie');
    const cookie = cookies.filter((valor) => !valor.startsWith('__Host-suti-nonce-'))
      .map((valor) => valor.split(';', 1)[0]).join('; ');
    instante += 1_000;
    const recuperada = await post('renovar', { intento: nonce }, cookie);
    exigir(recuperada.status === 200 && recuperada.headers.getSetCookie().length === 0, 'La recuperación no debe girar ni emitir cookies');
    exigir(await recuperada.text() === await entrada.text(), 'No se recuperó el pase de la sesión de ventana');
    const renovada = await post('renovar', {}, cookie);
    const [nueva] = renovada.headers.getSetCookie();
    exigir(renovada.status === 200 && renovada.headers.getSetCookie().length === 1 &&
      nueva.startsWith('__Host-suti-renovacion=') && !cookie.includes(nueva.split(';', 1)[0]), 'La renovación normal no giró la cookie');
    const retirada = await post('renovar', { intento: nonce }, cookie);
    exigir(retirada.status === 409 && retirada.headers.getSetCookie().length === 0 &&
      await retirada.text() === '{"motivo":"renovacion-en-gracia"}', 'No se distinguió la cookie retirada dentro de la gracia');
    instante += 10_000;
    const reconsulta = { intento: nonce, reconsulta: true };
    const retiradaTarde = await post('renovar', reconsulta, cookie);
    exigir(retiradaTarde.status === 401 && retiradaTarde.headers.getSetCookie().length === 0, 'La reconsulta aceptó la retirada');
    const sucesora = await post('renovar', reconsulta, `${nueva.split(';', 1)[0]}; ${cookie.split('; ')[1]}`);
    exigir(sucesora.status === 200 && sucesora.headers.getSetCookie().length === 0, 'La reconsulta no conservó la sucesora');
    const { pase } = await renovada.json();
    const jwks = await atender(new Request(`${origen}/.well-known/jwks.json`));
    const offline = await crearVerificadorPases(await jwks.json(), ahora);
    const identidad = await offline(pase);
    exigir(identidad.ok, 'Pase no verificable en workerd');
    exigir(llamadasExtra === 1, 'La renovación no debe recalcular extra');
    exigir(await sesiones.correoDe(identidad.usuario) === correo, 'No se pudo leer el correo desde el servidor');
    const cuerpo = JSON.parse(atob(pase.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    exigir(!Object.hasOwn(cuerpo, 'extra'), 'El pase incluye extra aunque no se definió');
    const { familia } = cuerpo;
    instante += 900_000;
    exigir((await offline(pase)).motivo === 'vencido', 'El pase vencido sigue autenticando');
    const cerrar = await post('cerrar', { pase });
    exigir(cerrar.status === 200 && cerrar.headers.getSetCookie().length === 0, 'El cierre expirado no es seguro');
    exigir(await cerrar.text() === JSON.stringify({ estado: 'cerrado', familia }), 'Familia cerrada incorrecta');
    const muerta = await post('renovar', {}, nueva.split(';', 1)[0]);
    exigir(muerta.status === 401 && muerta.headers.getSetCookie().length === 0, 'La cookie revocada no quedó inerte');
  },
};
