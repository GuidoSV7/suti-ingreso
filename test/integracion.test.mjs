import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { crearGoogleFalso } from './falso-google.mjs';
import { crearAlmacenMemoria, crearServidorIngreso, crearVerificadorPases } from '../dist/servidor.js';

const origen = 'https://evento.example';
let instante;
const reloj = () => instante;
let google;
let firma;
before(async () => {
  google = await crearGoogleFalso({ ahora: reloj });
  const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  firma = { kid: 'prueba-1', privada: par.privateKey, publica: par.publicKey };
});

function entorno() {
  instante = 1_800_000_000_000;
  const { atender, sesiones } = crearServidorIngreso({
    origenes: [origen], paginaRedireccion: '/', ahora: reloj,
    claveConexion: () => 'wifi-del-evento',
    google: { cliente: google.cliente, fetch: google.fetch },
    sesion: {
      firma, almacen: crearAlmacenMemoria(), extra: () => ({ red: 'prueba' }),
      claveSub: new Uint8Array(32).fill(1), claveRenovacion: new Uint8Array(32).fill(2),
    },
  });
  const pedido = (ruta, init) => atender(new Request(`${origen}${ruta}`, init));
  const post = (ruta, datos, cookie) => pedido(`/ingreso/${ruta}`, {
    method: 'POST', body: JSON.stringify(datos), headers: {
      Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1', ...(cookie && { Cookie: cookie }),
    },
  });
  const form = (credential, cookie, csrf = 'doble-envio') => pedido('/ingreso/redireccion', {
    method: 'POST', body: new URLSearchParams({ credential, g_csrf_token: csrf }),
    headers: { Cookie: cookie },
  });
  async function desafio(modo) {
    const respuesta = await post('nonce', { modo });
    assert.equal(respuesta.status, 200);
    return { ...(await respuesta.json()), cookie: parCookie(respuesta, '__Host-suti-nonce-') };
  }
  return { pedido, post, form, desafio, sesiones };
}

function parCookie(respuesta, prefijo = '__Host-suti-renovacion=') {
  const cookie = respuesta.headers.getSetCookie().find((valor) => valor.startsWith(prefijo));
  assert.ok(cookie);
  return cookie.split(';', 1)[0];
}

test('ventana y formulario consumen un desafío ligado y comparten identidad, pase y renovación', async () => {
  const e = entorno();
  const v = await e.desafio('ventana');
  const r = await e.desafio('redireccion');
  const credVentana = await google.comprobante({ cuerpo: { nonce: v.nonce } });
  const credVuelta = await google.comprobante({ cuerpo: { nonce: r.nonce, email: 'prueba@example.org', email_verified: true } });
  assert.equal((await e.post('ventana', { credential: credVentana }, r.cookie)).status, 401);
  const ventana = await e.post('ventana', { credential: credVentana }, v.cookie);
  assert.equal(ventana.status, 200);
  const { pase, vence } = await ventana.json();
  assert.equal((await e.post('ventana', { credential: credVentana }, v.cookie)).status, 401);
  const rechazo = await e.form(credVuelta, `${r.cookie}; g_csrf_token=otro`);
  assert.equal(rechazo.status, 403);
  assert.deepEqual(await rechazo.json(), { motivo: 'csrf-invalido' });
  assert.deepEqual(rechazo.headers.getSetCookie(), []);
  const vuelta = await e.form(credVuelta, `${r.cookie}; g_csrf_token=doble-envio`);
  assert.equal(vuelta.status, 303);
  assert.equal(vuelta.headers.get('Location'), '/');
  assert.equal(await vuelta.text(), '');
  const anterior = parCookie(vuelta);
  assert.equal(vuelta.headers.getSetCookie().length, 2);
  const jwks = await (await e.pedido('/.well-known/jwks.json')).json();
  const offline = await crearVerificadorPases(jwks, reloj);
  const personaVentana = await offline(pase);
  assert.equal(personaVentana.ok, true);
  assert.equal(personaVentana.vence, vence);
  assert.deepEqual(personaVentana.extra, { red: 'prueba' });
  const [a, b] = await Promise.all([e.post('renovar', {}, anterior), e.post('renovar', {}, anterior)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const actual = parCookie(a);
  assert.notEqual(actual, anterior);
  assert.equal(parCookie(b), actual);
  const primero = await a.text();
  assert.equal(await b.text(), primero);
  assert.deepEqual(await offline(JSON.parse(primero).pase), personaVentana);
  instante += 10_000;
  for (const cookie of [anterior, actual]) {
    const respuesta = await e.post('renovar', {}, cookie);
    assert.equal(respuesta.status, 401);
    assert.deepEqual(await respuesta.json(), { motivo: 'sesion-invalida' });
  }
  const cerrar = await e.post('cerrar', {}, parCookie(ventana));
  assert.equal(cerrar.status, 204);
  assert.match(cerrar.headers.getSetCookie()[0], /Max-Age=0/);
  assert.equal((await e.post('renovar', {}, parCookie(ventana))).status, 401);
  const quien = await e.pedido('/ingreso/quien-soy', { headers: { Authorization: `Bearer ${pase}` } });
  assert.equal(quien.status, 200);
  const { ok, ...identidad } = personaVentana;
  assert.deepEqual(await quien.json(), identidad);
});

test('entran 150 personas distintas en 298 segundos desde la misma conexión que manda firmas falsas', async () => {
  const e = entorno();
  const usuarios = new Set();
  const inicio = instante;
  for (let i = 0; i < 150; i++) {
    instante = inicio + i * 2_000;
    const v = await e.desafio('ventana');
    const falso = await google.comprobante({ firmarCon: 'ajena', cuerpo: { nonce: v.nonce } });
    const invalido = await e.post('ventana', { credential: falso }, v.cookie);
    const posicionVentana = i % 30;
    assert.equal(invalido.status, posicionVentana < 10 ? 401 : 429);
    assert.deepEqual(await invalido.json(), { motivo: 'comprobante-invalido' });
    assert.equal(invalido.headers.get('Retry-After'), posicionVentana < 10 ? null : String(60 - 2 * posicionVentana));
    assert.deepEqual(invalido.headers.getSetCookie(), []);
    const real = await google.comprobante({ cuerpo: { nonce: v.nonce, sub: `asistente-${i}` } });
    const respuesta = await e.post('ventana', { credential: real }, v.cookie);
    assert.equal(respuesta.status, 200);
    const { pase } = await respuesta.json();
    const persona = await e.sesiones.verificar(pase);
    assert.equal(persona.ok, true);
    usuarios.add(persona.usuario);
  }
  assert.equal(usuarios.size, 150);
  assert.equal(instante - inicio, 298_000);
});
