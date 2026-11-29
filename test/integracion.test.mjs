import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createHash } from 'node:crypto';
import { crearGoogleFalso } from './falso-google.mjs';
import { crearAlmacenMemoria, crearAlmacenNoncesMemoria, crearServidorIngreso, crearSesiones, crearVerificadorPases } from '../dist/servidor.js';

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

function configuracion(relojSesion) {
  return {
    origenes: [origen], paginaRedireccion: '/', ahora: reloj,
    claveConexion: () => 'wifi-del-evento',
    google: { cliente: google.cliente, fetch: google.fetch },
    sesion: {
      reloj: relojSesion, firma, almacen: crearAlmacenMemoria(), extra: () => ({ red: 'prueba' }),
      claveSub: new Uint8Array(32).fill(1), claveRenovacion: new Uint8Array(32).fill(2),
    },
  };
}

function entorno(relojSesion, cambios, almacen) {
  instante = 1_800_000_000_000;
  const config = configuracion(relojSesion);
  if (almacen) config.sesion.almacen = almacen;
  const { atender, sesiones } = crearServidorIngreso({ ...config, ...cambios });
  const pedido = (ruta, init) => atender(new Request(`${origen}${ruta}`, init));
  const post = (ruta, datos, cookie, cabeceras = {}) => pedido(`/ingreso/${ruta}`, {
    method: 'POST', body: JSON.stringify(datos), headers: {
      Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1', ...(cookie && { Cookie: cookie }), ...cabeceras,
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

test('el servidor exige configurar claveConexion al construirse', () => {
  const { claveConexion: _resolver, ...sinResolver } = configuracion();
  const error = { name: 'TypeError', message: 'claveConexion debe ser una función o false (solo para pruebas o uso local)' };
  assert.throws(() => crearServidorIngreso(sinResolver), error);
  for (const claveConexion of [undefined, null, true, 'wifi', 0]) {
    assert.throws(() => crearServidorIngreso({ ...sinResolver, claveConexion }), error);
  }
});

for (const construir of [crearSesiones, crearServidorIngreso]) {
  test(`${construir.name} exige confirmarCierre al construir`, () => {
    const config = configuracion();
    const { confirmarCierre: _confirmar, ...legado } = config.sesion.almacen;
    const error = { name: 'TypeError', message: 'El almacén debe implementar confirmarCierre' };
    for (const almacen of [legado, { ...legado, confirmarCierre: 1 }]) {
      const sesion = { ...config.sesion, almacen };
      assert.throws(() => construir(construir === crearSesiones ? sesion : { ...config, sesion }), error);
    }
  });
}

test('claveConexion: false desactiva los dos cupos por conexión, no el tope global', async () => {
  const e = entorno(undefined, { claveConexion: false });
  for (let i = 0; i < 513; i++) await e.desafio('ventana');
  for (let i = 0; i < 11; i++) {
    const res = await e.post('ventana', { credential: 'falso' });
    assert.equal(res.status, 401);
    assert.equal(await res.text(), '{"motivo":"comprobante-invalido"}');
    assert.equal(res.headers.get('Retry-After'), null);
    assert.deepEqual(res.headers.getSetCookie(), []);
  }
  const acotado = entorno(undefined, { claveConexion: false, almacenNonces: crearAlmacenNoncesMemoria(1) });
  await acotado.desafio('ventana');
  const lleno = await acotado.post('nonce', { modo: 'ventana' });
  assert.equal(lleno.status, 503);
  assert.equal(await lleno.text(), '{"motivo":"servicio-no-disponible"}');
  assert.deepEqual(lleno.headers.getSetCookie(), []);
});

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
  await resultadoCierre(cerrar, 200, familia(pase));
  assert.equal((await e.post('renovar', {}, parCookie(ventana))).status, 401);
  const quien = await e.pedido('/ingreso/quien-soy', { headers: { Authorization: `Bearer ${pase}` } });
  assert.equal(quien.status, 200);
  const { ok, ...identidad } = personaVentana;
  assert.deepEqual(await quien.json(), identidad);
});

test('S50: extra recibe solo la identidad interna y el booleano firmado; no se invoca al rechazar ni al renovar', async () => {
  const llamadas = [];
  const config = configuracion().sesion;
  const e = entorno(undefined, { sesion: { ...config, extra: async (...args) => {
    llamadas.push(args);
    return { correoVerificado: args[1]?.correoVerificado };
  } } });
  let usuario;
  for (const [email_verified, esperado, modo, email] of [
    [true, true, 'ventana', 'persona@example.test'], [false, false, 'ventana', 'persona@example.test'],
    ['true', false, 'ventana', 'persona@example.test'], [undefined, false, 'ventana', 'persona@example.test'],
    [1, false, 'ventana', 'persona@example.test'], [true, true, 'redireccion', undefined],
  ]) {
    const reto = await e.desafio(modo);
    const cuerpo = { nonce: reto.nonce, email, email_verified };
    const antes = llamadas.length;
    if (modo === 'ventana') {
      const falsa = await google.comprobante({ cuerpo, firmarCon: 'ajena' });
      const rechazo = await e.post('ventana', { credential: falsa }, reto.cookie);
      assert.equal(rechazo.status, 401);
      assert.equal(await rechazo.text(), '{"motivo":"comprobante-invalido"}');
      assert.deepEqual(rechazo.headers.getSetCookie(), []);
      assert.equal(llamadas.length, antes);
    }
    const credential = await google.comprobante({ cuerpo });
    const entrada = modo === 'ventana' ? await e.post(modo, { credential }, reto.cookie)
      : await e.form(credential, `${reto.cookie}; g_csrf_token=doble-envio`);
    assert.equal(entrada.status, modo === 'ventana' ? 200 : 303);
    assert.equal(llamadas.length, antes + 1);
    const renovada = await e.post('renovar', {}, parCookie(entrada));
    assert.equal(renovada.status, 200);
    const { pase } = await renovada.json();
    const resultado = await e.sesiones.verificar(pase);
    assert.equal(resultado.ok, true);
    usuario ??= resultado.usuario;
    assert.deepEqual(llamadas.at(-1), [usuario, { correoVerificado: esperado }]);
    assert.deepEqual(resultado.extra, { correoVerificado: esperado });
    assert.equal(llamadas.length, antes + 1);
  }
});

test('S52: con claveCorreo, el correo firmado se lee solo desde el servicio de sesión y no se registra', async (t) => {
  const registros = ['debug', 'info', 'log', 'warn', 'error'].map((nivel) => t.mock.method(console, nivel, () => {}));
  const correo = 'persona@example.test';
  const config = configuracion().sesion;
  const e = entorno(undefined, { sesion: { ...config, claveCorreo: new Uint8Array(32).fill(3) } });
  const reto = await e.desafio('ventana');
  const credential = await google.comprobante({ cuerpo: { nonce: reto.nonce, email: correo, email_verified: true } });
  const entrada = await e.post('ventana', { credential }, reto.cookie);
  assert.equal(entrada.status, 200);
  const { pase, vence } = await entrada.json();
  const { usuario } = await e.sesiones.verificar(pase);
  assert.equal(await e.sesiones.correoDe(usuario), correo);
  const quien = await e.pedido('/ingreso/quien-soy', { headers: { Authorization: `Bearer ${pase}` } });
  assert.equal(quien.status, 200);
  assert.deepEqual(await quien.json(), { usuario, vence, via: 'google', extra: { red: 'prueba' } });
  const ruta = await e.pedido('/ingreso/correoDe', { headers: { Authorization: `Bearer ${pase}` } });
  assert.equal(ruta.status, 404);
  assert.equal(await ruta.text(), '{"motivo":"ruta-no-encontrada"}');
  assert.deepEqual(ruta.headers.getSetCookie(), []);
  assert.ok(!JSON.stringify(entrada.headers.getSetCookie()).includes(correo));
  assert.deepEqual(registros.map((registro) => registro.mock.callCount()), [0, 0, 0, 0, 0]);
});

const familia = (pase) => JSON.parse(Buffer.from(pase.split('.')[1], 'base64url')).familia;

async function resultadoCierre(res, status, id) {
  assert.equal(res.status, status);
  assert.equal(await res.text(), JSON.stringify(id ? { estado: 'cerrado', familia: id } : { motivo: 'cierre-no-confirmado' }));
  assert.deepEqual(res.headers.getSetCookie(), []);
}

async function entrarEnVentana(e) {
  const reto = await e.desafio('ventana');
  const credential = await google.comprobante({ cuerpo: { nonce: reto.nonce } });
  const res = await e.post('ventana', { credential }, reto.cookie);
  assert.equal(res.status, 200);
  return { ...(await res.json()), cookie: parCookie(res), intento: reto.nonce, vinculo: parCookie(res, '__Host-suti-intento=') };
}

async function entrarPorRedireccion(e, sub = 'por-redireccion') {
  const reto = await e.desafio('redireccion');
  const cred = await google.comprobante({ cuerpo: { nonce: reto.nonce, sub } });
  const res = await e.form(cred, `${reto.cookie}; g_csrf_token=doble-envio`);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/');
  assert.equal(await res.text(), '');
  assert.equal(res.headers.getSetCookie().length, 2);
  return res;
}

async function recuperacion(res, status, cuerpo) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), origen);
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Location'), null);
  assert.deepEqual(res.headers.getSetCookie(), []);
  assert.equal(await res.text(), JSON.stringify(cuerpo));
}

test('S47: una recuperación demorada de A no instala cookies después de una redirección de B', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const pedirA = { intento: a.intento };
  const respuestaA = await e.post('renovar', pedirA, `${a.cookie}; ${a.vinculo}`);
  const jar = new Map();
  function aplicar(res) {
    for (const linea of res.headers.getSetCookie()) {
      const par = linea.split(';', 1)[0];
      jar.set(par.split('=', 1)[0], par);
    }
  }
  jar.set('__Host-suti-intento', a.vinculo);
  const vueltaB = await entrarPorRedireccion(e);
  aplicar(vueltaB);
  const cookieB = parCookie(vueltaB);
  assert.notEqual(cookieB, a.cookie);
  aplicar(respuestaA); // El servidor respondió antes, pero el navegador recibe esta respuesta después de B.
  await recuperacion(respuestaA, 200, { pase: a.pase, vence: a.vence });
  assert.equal(jar.get('__Host-suti-renovacion'), cookieB);
  const actual = [...jar.values()].join('; ');
  await recuperacion(await e.post('renovar', pedirA, actual), 409, { motivo: 'ingreso-no-confirmado' });
  const giroB = await e.post('renovar', {}, actual);
  assert.equal(giroB.status, 200);
  assert.equal(giroB.headers.getSetCookie().length, 1);
  assert.notEqual(parCookie(giroB), cookieB);
  const datosB = await giroB.json();
  assert.deepEqual(Object.keys(datosB).sort(), ['pase', 'vence']);
  assert.notEqual(familia(datosB.pase), familia(a.pase));
});

test('S47: una huella sin autenticar no liga un intento a la sesión de una redirección', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const cookieB = parCookie(await entrarPorRedireccion(e));
  const resumen = createHash('sha256').update(cookieB.split('=')[1]).digest('base64url');
  const inventado = `__Host-suti-intento=${a.intento}.${resumen}`;
  await recuperacion(await e.post('renovar', { intento: a.intento }, `${cookieB}; ${inventado}`),
    409, { motivo: 'ingreso-no-confirmado' });
  const ultimo = a.vinculo.at(-1);
  const alterado = a.vinculo.slice(0, -1) + (ultimo === 'A' ? 'E' : 'A');
  const { nonce: otro } = await e.desafio('ventana');
  for (const [intento, vinculo] of [[a.intento, alterado], [otro, a.vinculo]]) {
    await recuperacion(await e.post('renovar', { intento }, `${a.cookie}; ${vinculo}`),
      409, { motivo: 'ingreso-no-confirmado' });
  }
  await recuperacion(await e.post('renovar', { intento: a.intento }, `${a.cookie}; ${a.vinculo}`),
    200, { pase: a.pase, vence: a.vence });
  const legitima = await e.post('renovar', {}, cookieB);
  assert.equal(legitima.status, 200);
  assert.equal(legitima.headers.getSetCookie().length, 1);
  assert.notEqual(familia((await legitima.json()).pase), familia(a.pase));
});

const noConfirmada = { motivo: 'ingreso-no-confirmado' };

test('S47 R1-001: recuperaciones repetidas conservan el pase original', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const pedir = () => e.post('renovar', { intento: a.intento }, `${a.cookie}; ${a.vinculo}`);
  const original = { pase: a.pase, vence: a.vence };
  await recuperacion(await pedir(), 200, original);
  instante += 1_000;
  await recuperacion(await pedir(), 200, original);
  instante = a.vence * 1_000 - 1;
  await recuperacion(await pedir(), 200, original);
});

test('S47 R1-001: al exp original se rechaza solo la recuperación', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  instante = a.vence * 1_000;
  await recuperacion(await e.post('renovar', { intento: a.intento }, `${a.cookie}; ${a.vinculo}`), 409, noConfirmada);
  const giro = await e.post('renovar', {}, a.cookie);
  assert.equal(giro.status, 200);
  assert.notEqual(parCookie(giro), a.cookie);
  assert.equal(familia((await giro.json()).pase), familia(a.pase));
});

test('S47 R4-002: recuperar conserva el pase original o cambia solo su firma y kid', async () => {
  const almacen = crearAlmacenMemoria();
  const vieja = entorno(undefined, {}, almacen);
  const a = await entrarEnVentana(vieja);
  const otra = await entrarEnVentana(vieja);
  const giroAnterior = await vieja.post('renovar', {}, otra.cookie);
  assert.equal(giroAnterior.status, 200);
  const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const nueva = { kid: 'prueba-2', privada: par.privateKey, publica: par.publicKey };
  const instancia = (anterior) => entorno(undefined, { sesion: { ...configuracion().sesion,
    almacen, firma: nueva, anteriores: [anterior] } });
  const pedir = (e, vinculo = a.vinculo) => e.post('renovar', { intento: a.intento }, `${a.cookie}; ${vinculo}`);
  const e = instancia(firma);
  await recuperacion(await pedir(e), 200, { pase: a.pase, vence: a.vence });
  const partes = a.vinculo.split('.');
  for (const [indice, valor] of [[2, String(a.vence - 899)], [3, nueva.kid]]) {
    await recuperacion(await pedir(e, partes.with(indice, valor).join('.')), 409, noConfirmada);
  }
  const sinPrivada = instancia({ kid: firma.kid, publica: firma.publica });
  const recuperada = await pedir(sinPrivada);
  assert.equal(recuperada.status, 200);
  const { pase } = await recuperada.clone().json();
  const [cabecera, datos] = pase.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(cabecera, 'base64url')), { alg: 'EdDSA', typ: 'JWT', kid: nueva.kid });
  assert.equal(datos, a.pase.split('.')[1]);
  assert.equal((await sinPrivada.sesiones.verificar(pase)).ok, true);
  await recuperacion(recuperada, 200, { pase, vence: a.vence });

  await recuperacion(await sinPrivada.post('renovar', {}, otra.cookie), 503, { motivo: 'servicio-no-disponible' });
  const repetida = await e.post('renovar', {}, otra.cookie);
  assert.equal(repetida.status, 200);
  assert.deepEqual(repetida.headers.getSetCookie(), giroAnterior.headers.getSetCookie());
  assert.equal(await repetida.text(), await giroAnterior.text());

  instante = a.vence * 1_000 - 1;
  await recuperacion(await pedir(sinPrivada), 200, { pase, vence: a.vence });
  instante++;
  await recuperacion(await pedir(sinPrivada), 409, noConfirmada);
});

test('S47 R4-001: la gracia pide una nueva lectura de cookies sin confirmar la retirada', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const otra = await entrarEnVentana(e);
  const renovar = (cookie, cuerpo = { intento: a.intento }) => e.post('renovar', cuerpo, `${cookie}; ${a.vinculo}`);
  instante += 1_000;
  const giro = await renovar(a.cookie, {});
  assert.equal(giro.status, 200);
  assert.equal(giro.headers.getSetCookie().length, 1);
  const nueva = parCookie(giro);
  assert.notEqual(nueva, a.cookie);
  const original = await giro.text();
  const enGracia = { motivo: 'renovacion-en-gracia' };
  await recuperacion(await renovar(a.cookie), 409, enGracia); // Todavía no llegó la respuesta con el sucesor.
  instante += 9_999;
  await recuperacion(await renovar(a.cookie), 409, enGracia); // Si se perdió, la retirada sigue sin confirmar.
  await recuperacion(await e.post('renovar', { intento: a.intento }, a.cookie), 409, noConfirmada);
  await recuperacion(await renovar(otra.cookie), 409, noConfirmada);
  await recuperacion(await e.post('renovar', { intento: otra.intento }, `${a.cookie}; ${otra.vinculo}`), 409, noConfirmada);
  const repetida = await renovar(a.cookie, {});
  assert.equal(repetida.status, 200);
  assert.deepEqual(repetida.headers.getSetCookie(), giro.headers.getSetCookie());
  assert.equal(await repetida.text(), original);
  await recuperacion(await renovar(nueva), 200, { pase: a.pase, vence: a.vence }); // Nuevo pedido tras instalar el sucesor.
  instante++;
  await recuperacion(await e.post('renovar', { intento: otra.intento }, `${a.cookie}; ${otra.vinculo}`), 409, noConfirmada);
  const invalida = { motivo: 'sesion-invalida' };
  const reconsulta = { reconsulta: true, intento: a.intento };
  for (const cuerpo of [{ reconsulta: true }, { ...reconsulta, reconsulta: 'true' }, { ...reconsulta, otro: true }]) {
    await recuperacion(await renovar(a.cookie, cuerpo), 400, { motivo: 'pedido-invalido' });
  }
  await recuperacion(await renovar(a.cookie, reconsulta), 401, invalida);
  await recuperacion(await renovar(otra.cookie, reconsulta), 409, noConfirmada);
  await recuperacion(await renovar(nueva, reconsulta), 200, { pase: a.pase, vence: a.vence });
  await recuperacion(await renovar(nueva), 200, { pase: a.pase, vence: a.vence });
  await recuperacion(await renovar(a.cookie), 401, invalida);
  await recuperacion(await renovar(nueva), 401, invalida);
  await recuperacion(await renovar(nueva, {}), 401, invalida);
});

test('A cierra, B entra por redirección firmada, y ni el reintento de A ni su respuesta demorada pisan a B', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const cierre = { pase: a.pase };
  const realizada = await e.post('cerrar', cierre, a.cookie);
  let entregar;
  const demorada = new Promise((resolve) => { entregar = () => resolve(realizada); });

  const reto = await e.desafio('redireccion');
  const cred = await google.comprobante({ cuerpo: { nonce: reto.nonce } });
  const vuelta = await e.form(cred, `${reto.cookie}; ${a.cookie}; g_csrf_token=doble-envio`);
  assert.equal(vuelta.status, 303);
  assert.equal(vuelta.headers.get('Location'), '/');
  const cookieB = parCookie(vuelta);
  assert.notEqual(cookieB, a.cookie);
  await resultadoCierre(await e.post('cerrar', cierre, cookieB), 200, familia(a.pase));
  entregar();
  await resultadoCierre(await demorada, 200, familia(a.pase));

  const muerta = await e.post('renovar', {}, a.cookie);
  assert.equal(muerta.status, 401);
  assert.equal(await muerta.text(), '{"motivo":"sesion-invalida"}');
  assert.deepEqual(muerta.headers.getSetCookie(), []);
  const viva = await e.post('renovar', {}, cookieB);
  assert.equal(viva.status, 200);
  assert.notEqual(familia((await viva.json()).pase), familia(a.pase));
});

test('un pase expirado solo cierra antes de iat + 30 días, aunque otro giro extienda la familia', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  const b = await entrarEnVentana(e);
  const inicio = instante;
  instante += 900_000;
  assert.deepEqual(await e.sesiones.verificar(a.pase), { ok: false, motivo: 'vencido' });
  const quien = await e.pedido('/ingreso/quien-soy', { headers: { Authorization: `Bearer ${a.pase}` } });
  assert.equal(quien.status, 401);
  assert.equal(await quien.text(), '{"motivo":"sesion-invalida"}');
  for (const sesion of [a, b]) {
    const giro = await e.post('renovar', {}, sesion.cookie);
    assert.equal(giro.status, 200);
    sesion.cookie = parCookie(giro);
  }
  instante = inicio + 30 * 86_400_000 - 1;
  await resultadoCierre(await e.post('cerrar', { pase: a.pase }), 200, familia(a.pase));
  instante++;
  await resultadoCierre(await e.post('cerrar', { pase: b.pase }, b.cookie), 401);
  const viva = await e.post('renovar', {}, b.cookie);
  assert.equal(viva.status, 200);
  const { pase } = await viva.json();
  assert.equal(familia(pase), familia(b.pase));
  await resultadoCierre(await e.post('cerrar', { pase }), 200, familia(b.pase));
});

test('cerrar con {} y Bearer vencido revoca solo la familia de la cookie', async () => {
  const e = entorno();
  const a = await entrarEnVentana(e);
  instante += 900_000;
  assert.deepEqual(await e.sesiones.verificar(a.pase), { ok: false, motivo: 'vencido' });
  const b = await entrarEnVentana(e);
  const auth = { Authorization: `Bearer ${a.pase}` };
  await resultadoCierre(await e.post('cerrar', {}, b.cookie, auth), 200, familia(b.pase));
  const muerta = await e.post('renovar', {}, b.cookie);
  assert.equal(muerta.status, 401);
  assert.equal(await muerta.text(), '{"motivo":"sesion-invalida"}');
  assert.deepEqual(muerta.headers.getSetCookie(), []);
  const viva = await e.post('renovar', {}, a.cookie);
  assert.equal(viva.status, 200);
  assert.equal(familia((await viva.json()).pase), familia(a.pase));
});

test('un pase inválido o un almacén caído nunca recurre a la cookie legítima', async () => {
  const memoria = crearAlmacenMemoria();
  let disponible = false;
  const e = entorno(undefined, {}, {
    ...memoria,
    async confirmarCierre(...args) {
      if (!disponible) throw new Error('falla local simulada');
      return memoria.confirmarCierre(...args);
    },
  });
  const { pase, cookie } = await entrarEnVentana(e);
  const partes = pase.split('.');
  partes[2] = (partes[2][0] === 'A' ? 'B' : 'A') + partes[2].slice(1);
  for (const datos of [{ pase: partes.join('.') }, { pase: '' }, { pase: 'malformado' }]) {
    await resultadoCierre(await e.post('cerrar', datos, cookie), 401);
  }
  await resultadoCierre(await e.post('cerrar', { pase: partes.join('.') }, cookie, { Authorization: `Bearer ${pase}` }), 401);
  for (const datos of [{ pase: null }, { pase: 1 }]) await resultadoCierre(await e.post('cerrar', datos, cookie), 400);
  for (const datos of [{ pase }, {}]) await resultadoCierre(await e.post('cerrar', datos, cookie), 503);
  const viva = await e.post('renovar', {}, cookie);
  assert.equal(viva.status, 200);
  disponible = true;
  const actual = parCookie(viva);
  for (const recibida of [cookie, actual]) {
    await resultadoCierre(await e.post('cerrar', {}, recibida), 200, familia(pase));
  }
  await resultadoCierre(await e.post('cerrar', {}, `__Host-suti-renovacion=${'A'.repeat(43)}`), 401);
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


test('sesión conserva su reloj explícito aunque la ruta y Google tengan otro', async () => {
  const e = entorno(() => instante + 60_000);
  const d = await e.desafio('ventana');
  const credential = await google.comprobante({ cuerpo: { nonce: d.nonce } });
  const res = await e.post('ventana', { credential }, d.cookie);
  assert.equal(res.status, 200);
  const { pase, vence } = await res.json();
  assert.equal(vence, instante / 1_000 + 60 + 900);
  assert.equal((await e.sesiones.verificar(pase)).ok, true);
});

test('450 desafíos simultáneos: 150 personas de la misma conexión entran tras dos recargas', async () => {
  const e = entorno();
  let desafios;
  for (let carga = 0; carga < 3; carga++) {
    desafios = await Promise.all(Array.from({ length: 150 }, () => e.desafio('ventana')));
  }
  const usuarios = new Set();
  for (const [i, d] of desafios.entries()) {
    const credential = await google.comprobante({ cuerpo: { nonce: d.nonce, sub: `recarga-${i}` } });
    const res = await e.post('ventana', { credential }, d.cookie);
    assert.equal(res.status, 200);
    const persona = await e.sesiones.verificar((await res.json()).pase);
    assert.equal(persona.ok, true);
    usuarios.add(persona.usuario);
  }
  assert.equal(usuarios.size, 150);
});
