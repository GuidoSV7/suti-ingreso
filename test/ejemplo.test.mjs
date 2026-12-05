import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { request as pedirHttps } from 'node:https';
import { test } from 'node:test';
import { crearGoogleFalso } from './falso-google.mjs';

const origen = 'https://ingreso.example';
const clienteGoogle = 'cliente-prueba.apps.googleusercontent.com';
const reloj = Date.now();
const ahora = () => reloj;
const nombreRenovacion = '__Host-suti-renovacion';
const cabecerasJson = { Origin: origen, 'X-Suti-Ingreso': '1', 'Content-Type': 'application/json' };

async function levantar(t, opciones = {}) {
  const { crearServidorEjemplo } = await import('../ejemplo/servidor.mjs');
  const { servidor, escuchar } = await crearServidorEjemplo({
    origen, clienteGoogle, proxy: true, ahora, fetchGoogle: t.mock.fn(() => assert.fail('Google no debe recibir un pedido real')),
    ...opciones,
  });
  const direccion = await escuchar(0);
  t.after(() => new Promise((resolver) => servidor.close(resolver)));
  assert.equal(direccion.address, '127.0.0.1');
  const raiz = `http://127.0.0.1:${direccion.port}`;
  return (ruta, opciones) => fetch(raiz + ruta, { redirect: 'manual', ...opciones });
}

function cookie(respuesta, nombre) {
  const valor = respuesta.headers.getSetCookie().find((linea) => linea.startsWith(`${nombre}=`));
  assert.ok(valor, `Falta la cookie ${nombre}`);
  return valor.split(';')[0];
}

function post(pedir, ruta, cuerpo, cookies, extras) {
  return pedir(`/ingreso/${ruta}`, {
    method: 'POST', body: JSON.stringify(cuerpo),
    headers: { ...cabecerasJson, ...(cookies && { Cookie: cookies }), ...extras },
  });
}

test('el arranque exige cliente, origen HTTPS público y un modo explícito de transporte', () => {
  const base = { GOOGLE_CLIENT_ID: clienteGoogle, SUTI_ORIGEN: origen };
  const casos = [
    [{ ...base, GOOGLE_CLIENT_ID: 'dato-que-no-se-debe-reflejar' }, 'Configurá GOOGLE_CLIENT_ID con el ID del cliente web de Google.'],
    [{ ...base, SUTI_ORIGEN: undefined }, 'Configurá SUTI_ORIGEN con el origen HTTPS público, sin barra final.'],
    [{ ...base, SUTI_ORIGEN: 'http://ingreso.example' }, 'Configurá SUTI_ORIGEN con el origen HTTPS público, sin barra final.'],
    [{ ...base, SUTI_ORIGEN: 'https://localhost:8443' }, 'Configurá SUTI_ORIGEN con el origen HTTPS público, sin barra final.'],
    [{ ...base, SUTI_ORIGEN: `${origen}/` }, 'Configurá SUTI_ORIGEN con el origen HTTPS público, sin barra final.'],
    [base, 'Configurá SUTI_TLS_CERT y SUTI_TLS_KEY, o SUTI_DETRAS_DE_PROXY=1, no ambos.'],
    [{ ...base, SUTI_DETRAS_DE_PROXY: '1', SUTI_TLS_KEY: 'ruta-que-no-se-debe-leer' }, 'Configurá SUTI_TLS_CERT y SUTI_TLS_KEY, o SUTI_DETRAS_DE_PROXY=1, no ambos.'],
  ];
  for (const [env, mensaje] of casos) {
    const resultado = spawnSync(process.execPath, ['ejemplo/servidor.mjs'], {
      cwd: new URL('..', import.meta.url), env: Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)),
      encoding: 'utf8', timeout: 5_000,
    });
    assert.ifError(resultado.error);
    assert.equal(resultado.status, 1);
    assert.equal(resultado.stdout, '');
    assert.equal(resultado.stderr, `${mensaje}\n`);
  }
});

test('sirve la página, los módulos y solo configuración pública; el origen no depende de cabeceras de proxy', async (t) => {
  const pedir = await levantar(t, { modo: 'redireccion' });
  const pagina = await pedir('/');
  assert.equal(pagina.status, 200);
  assert.equal(pagina.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(pagina.headers.get('Cache-Control'), 'no-store');
  assert.equal(pagina.headers.get('Cross-Origin-Opener-Policy'), 'same-origin-allow-popups');
  const html = await pagina.text();
  assert.match(html, /<script type="module" src="\/pagina\.mjs"><\/script>/);
  assert.doesNotMatch(html, /accounts\.google\.com|GOOGLE_CLIENT_ID|credential/);
  const mapa = /<script type="importmap">\s*([^<]+)\s*<\/script>/.exec(html);
  assert.ok(mapa, 'falta el mapa de importación del navegador');
  assert.ok(mapa.index < html.indexOf('<script type="module"'));
  const navegador = '/modulos/ingreso-navegador.js';
  assert.deepEqual(JSON.parse(mapa[1]), { imports: { '@suti/ingreso/navegador': navegador } });
  for (const recurso of ['/pagina.mjs', navegador]) {
    const respuesta = await pedir(recurso);
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
    assert.match(await respuesta.text(), recurso === navegador ? /export function crearIngreso/ : /from ['"]@suti\/ingreso\/navegador['"]/);
  }
  assert.deepEqual(await (await pedir('/configuracion.json')).json(), { clienteGoogle, modo: 'redireccion' });
  const ajeno = await post(pedir, 'nonce', { modo: 'ventana' }, undefined, {
    Origin: 'https://otro.example', Host: 'otro.example', 'X-Forwarded-Host': 'otro.example',
    'X-Forwarded-Proto': 'https', Forwarded: 'host=otro.example;proto=https',
  });
  assert.equal(ajeno.status, 403);
  assert.equal(ajeno.headers.get('Access-Control-Allow-Origin'), null);
  assert.deepEqual(ajeno.headers.getSetCookie(), []);
  assert.deepEqual(await ajeno.json(), { motivo: 'origen-no-permitido' });
});

async function comprobarRechazo(respuesta, estado) {
  assert.equal(respuesta.status, estado);
  assert.equal(respuesta.headers.get('Cache-Control'), 'no-store');
  assert.equal(respuesta.headers.get('Access-Control-Allow-Origin'), origen);
  assert.equal(respuesta.headers.get('Retry-After'), estado === 429 ? '60' : null);
  assert.equal(respuesta.headers.get('Access-Control-Expose-Headers'), estado === 429 ? 'Retry-After' : null);
  assert.deepEqual(respuesta.headers.getSetCookie(), []);
  assert.equal(await respuesta.text(), '{"motivo":"comprobante-invalido"}');
}

test('S57: el modo proxy separa los límites por la IP más a la derecha de X-Forwarded-For', async (t) => {
  const google = await crearGoogleFalso({ cliente: clienteGoogle, ahora });
  const pedir = await levantar(t, { fetchGoogle: google.fetch });
  const cabecerasB = { 'X-Forwarded-For': '198.51.100.1, 203.0.113.20' };
  const reto = await post(pedir, 'nonce', { modo: 'ventana' }, undefined, cabecerasB);
  assert.equal(reto.status, 200);
  const { nonce } = await reto.json();
  const vinculo = cookie(reto, `__Host-suti-nonce-${nonce}`);
  const falso = { credential: await google.comprobante({ cuerpo: { nonce }, firmarCon: 'ajena' }) };

  for (let i = 1; i <= 10; i++) {
    await comprobarRechazo(await post(pedir, 'ventana', falso, vinculo, {
      'X-Forwarded-For': `198.51.100.${i}, 203.0.113.10`,
    }), 401);
  }
  await comprobarRechazo(await post(pedir, 'ventana', falso, vinculo, {
    'X-Forwarded-For': '203.0.113.10',
  }), 429);
  await comprobarRechazo(await post(pedir, 'ventana', falso, vinculo, cabecerasB), 401);

  const entrada = await post(pedir, 'ventana', { credential: await google.comprobante({ cuerpo: { nonce } }) }, vinculo, cabecerasB);
  assert.equal(entrada.status, 200);
  assert.equal(entrada.headers.get('Access-Control-Allow-Origin'), origen);
  assert.match(entrada.headers.getSetCookie()[0], /^__Host-suti-renovacion=.+; HttpOnly; Secure; SameSite=Strict$/);
  const { pase, vence } = await entrada.json();
  assert.match(pase, /^[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(vence, Math.floor(reloj / 1_000) + 15 * 60);
});

// Certificado X.509 autofirmado de prueba: no requiere openssl ni guarda una llave en disco.
// La validez va de `reloj - 60 s` a `reloj + 60 s` respecto del reloj real de la máquina: el margen
// atrás (NotBefore) cubre el desfase entre generar el certificado y completar el TLS, y el margen
// adelante (NotAfter) cubre el resto de la corrida hasta la última conexión. Verificado 10 corridas
// seguidas de la prueba TLS sin fallos (corte T24, 2026-12-05).
function tlsDePrueba() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  function der(tipo, ...campos) {
    const cuerpo = Buffer.concat(campos);
    const longitud = cuerpo.length;
    assert.ok(longitud < 256);
    return Buffer.concat([Buffer.from(longitud < 128 ? [tipo, longitud] : [tipo, 0x81, longitud]), cuerpo]);
  }
  const secuencia = (...campos) => der(0x30, ...campos);
  const algoritmo = secuencia(Buffer.from('06032b6570', 'hex')); // OID Ed25519
  const nombre = secuencia(der(0x31, secuencia(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('localhost')))));
  const fecha = (ms) => der(0x18, Buffer.from(new Date(ms).toISOString().replace(/[-:T]|\.\d{3}/g, '')));
  const datos = secuencia(Buffer.from('020101', 'hex'), algoritmo, nombre,
    secuencia(fecha(reloj - 60_000), fecha(reloj + 60_000)), nombre, publicKey.export({ type: 'spki', format: 'der' }));
  const certificado = secuencia(datos, algoritmo, der(0x03, Buffer.from([0]), sign(null, datos, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${certificado.toString('base64')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

test('TLS directo conserva el límite por socket aunque cambien las cabeceras reenviadas', async (t) => {
  const tls = tlsDePrueba();
  const { crearServidorEjemplo } = await import('../ejemplo/servidor.mjs');
  const { servidor } = await crearServidorEjemplo({
    origen, clienteGoogle, tls, ahora, fetchGoogle: () => assert.fail('Google no debe recibir un pedido real'),
  });
  // La prueba ejerce TLS directo, pero no abre un puerto fuera de loopback.
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise((resolver) => servidor.close(resolver)));
  const pedir = (ruta, { method, headers, body }) => new Promise((resolver, rechazar) => {
    const pedido = pedirHttps({
      hostname: '127.0.0.1', port: servidor.address().port, servername: 'localhost', ca: tls.cert,
      path: ruta, method, headers,
    }, async (respuesta) => {
      try {
        const trozos = [];
        for await (const trozo of respuesta) trozos.push(trozo);
        const cabeceras = new Headers();
        for (let i = 0; i < respuesta.rawHeaders.length; i += 2) {
          cabeceras.append(respuesta.rawHeaders[i], respuesta.rawHeaders[i + 1]);
        }
        resolver(new Response(Buffer.concat(trozos), { status: respuesta.statusCode, headers: cabeceras }));
      } catch (error) { rechazar(error); }
    });
    pedido.on('error', rechazar).end(body);
  });
  for (let i = 1; i <= 11; i++) {
    await comprobarRechazo(await post(pedir, 'ventana', { credential: 'no-es-un-jwt' }, undefined, {
      'X-Forwarded-For': `198.51.100.${i}`,
      Forwarded: `for=203.0.113.${i}`,
    }), i === 11 ? 429 : 401);
  }
});

test('S54: el ejemplo depura cada hora con su reloj solo mientras escucha', async (t) => {
  const hora = 3_600_000;
  let instante = reloj;
  const relojEjemplo = () => instante;
  const google = await crearGoogleFalso({ cliente: clienteGoogle, ahora: relojEjemplo });
  const { crearServidorEjemplo } = await import('../ejemplo/servidor.mjs');
  const intervalos = new Map();
  const iniciar = globalThis.setInterval;
  const limpiar = globalThis.clearInterval;
  const programar = t.mock.method(globalThis, 'setInterval', (fn, plazo, ...args) => {
    if (plazo !== hora) return iniciar(fn, plazo, ...args);
    const alarma = { unref() { return alarma; } };
    intervalos.set(alarma, fn);
    return alarma;
  });
  t.mock.method(globalThis, 'clearInterval', (alarma) => {
    if (!intervalos.delete(alarma)) limpiar(alarma);
  });
  const { servidor, escuchar } = await crearServidorEjemplo({
    origen, clienteGoogle, proxy: true, ahora: relojEjemplo, fetchGoogle: google.fetch,
  });
  t.after(() => { if (servidor.listening) return new Promise((resolver) => servidor.close(resolver)); });
  assert.equal(intervalos.size, 0);
  const direccion = await escuchar(0);
  assert.equal(intervalos.size, 1);
  const pedir = (ruta, opciones) => fetch(`http://127.0.0.1:${direccion.port}${ruta}`, opciones);
  const reto = await post(pedir, 'nonce', { modo: 'ventana' });
  assert.equal(reto.status, 200);
  const { nonce } = await reto.json();
  const credential = await google.comprobante({ cuerpo: { nonce } });
  const entrada = await post(pedir, 'ventana', { credential }, cookie(reto, `__Host-suti-nonce-${nonce}`));
  assert.equal(entrada.status, 200);
  const anterior = cookie(entrada, nombreRenovacion);
  instante += 30 * 86_400_000;
  [...intervalos.values()][0]();
  // Volver atrás permite distinguir una familia eliminada de una que solo venció.
  instante = reloj;
  const renovada = await post(pedir, 'renovar', {}, anterior);
  assert.equal(renovada.status, 401);
  assert.equal(await renovada.text(), '{"motivo":"sesion-invalida"}');
  assert.deepEqual(renovada.headers.getSetCookie(), []);
  await new Promise((resolver) => servidor.close(resolver));
  assert.equal(intervalos.size, 0);
  await escuchar(0);
  assert.equal(intervalos.size, 1);
  assert.deepEqual(programar.mock.calls.filter(({ arguments: [, plazo] }) => plazo === hora).map(({ arguments: [, plazo] }) => plazo), [hora, hora]);
  await new Promise((resolver) => servidor.close(resolver));
  assert.equal(intervalos.size, 0);
});

test('la vuelta GIS comprueba CSRF y recupera la misma identidad que la ventana, sin credenciales en la URL', async (t) => {
  const google = await crearGoogleFalso({ cliente: clienteGoogle, ahora });
  const fetchGoogle = t.mock.fn(google.fetch);
  const pedir = await levantar(t, { fetchGoogle });

  async function desafio(modo, sameSite) {
    const respuesta = await post(pedir, 'nonce', { modo });
    assert.equal(respuesta.status, 200);
    assert.equal(respuesta.headers.get('Access-Control-Allow-Origin'), origen);
    const { nonce } = await respuesta.json();
    const nombre = `__Host-suti-nonce-${nonce}`;
    assert.match(respuesta.headers.getSetCookie()[0], new RegExp(`; HttpOnly; Secure; SameSite=${sameSite}$`));
    return { nombre, vinculo: cookie(respuesta, nombre), credential: await google.comprobante({ cuerpo: { nonce } }) };
  }
  const redireccion = await desafio('redireccion', 'None');
  const formulario = (csrfCookie) => pedir('/ingreso/redireccion', {
    method: 'POST', body: new URLSearchParams({ credential: redireccion.credential, g_csrf_token: 'formulario-prueba' }),
    headers: { Cookie: `${redireccion.vinculo}; g_csrf_token=${csrfCookie}` },
  });
  const rechazada = await formulario('no-coincide');
  assert.equal(rechazada.status, 403);
  assert.equal(rechazada.headers.get('Location'), null);
  assert.deepEqual(rechazada.headers.getSetCookie(), []);
  assert.deepEqual(await rechazada.json(), { motivo: 'csrf-invalido' });
  assert.equal(fetchGoogle.mock.callCount(), 0);
  const vuelta = await formulario('formulario-prueba');
  assert.equal(vuelta.status, 303);
  assert.equal(vuelta.headers.get('Location'), '/');
  assert.equal(await vuelta.text(), '');
  assert.equal(vuelta.headers.getSetCookie().length, 2);
  assert.match(vuelta.headers.getSetCookie()[0], /; HttpOnly; Secure; SameSite=Strict$/);
  assert.ok(vuelta.headers.getSetCookie()[1].startsWith(`${redireccion.nombre}=; Path=/; Max-Age=0;`));

  const renovado = await post(pedir, 'renovar', {}, cookie(vuelta, nombreRenovacion));
  assert.equal(renovado.status, 200);
  const paseRedireccion = await renovado.json();
  assert.deepEqual(Object.keys(paseRedireccion).sort(), ['pase', 'vence']);
  assert.notEqual(cookie(renovado, nombreRenovacion), cookie(vuelta, nombreRenovacion));

  const ventana = await desafio('ventana', 'Strict');
  const entrada = await post(pedir, 'ventana', { credential: ventana.credential }, ventana.vinculo);
  assert.equal(entrada.status, 200);
  assert.equal(entrada.headers.get('Location'), null);
  assert.equal(entrada.headers.getSetCookie().length, 3);
  assert.ok(entrada.headers.getSetCookie().some((valor) => valor.startsWith(`${ventana.nombre}=; Path=/; Max-Age=0;`)));
  assert.ok(entrada.headers.getSetCookie().some((valor) => /^__Host-suti-intento=.+; HttpOnly; Secure; SameSite=Strict$/.test(valor)));
  const paseVentana = await entrada.json();
  assert.deepEqual(Object.keys(paseVentana).sort(), ['pase', 'vence']);
  assert.equal(fetchGoogle.mock.callCount(), 1);

  async function quienSoy({ pase, vence }) {
    const respuesta = await pedir('/ingreso/quien-soy', { headers: { Authorization: `Bearer ${pase}` } });
    assert.equal(respuesta.status, 200);
    const datos = await respuesta.json();
    assert.deepEqual(datos, { usuario: datos.usuario, vence, via: 'google', extra: {} });
    assert.match(datos.usuario, /^[\w-]{22}$/);
    return datos.usuario;
  }
  assert.equal(await quienSoy(paseRedireccion), await quienSoy(paseVentana));
  const jwks = await pedir('/.well-known/jwks.json');
  assert.equal(jwks.status, 200);
  const { keys } = await jwks.json();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].crv, 'Ed25519');
  assert.ok(!Object.hasOwn(keys[0], 'd'));

  const cerrada = await post(pedir, 'cerrar', {}, cookie(renovado, nombreRenovacion));
  assert.equal(cerrada.status, 200);
  const { familia } = JSON.parse(Buffer.from(paseRedireccion.pase.split('.')[1], 'base64url'));
  assert.deepEqual(await cerrada.json(), { estado: 'cerrado', familia });
  assert.deepEqual(cerrada.headers.getSetCookie(), []);
  const invalida = await post(pedir, 'renovar', {}, cookie(renovado, nombreRenovacion));
  assert.equal(invalida.status, 401);
  assert.deepEqual(invalida.headers.getSetCookie(), []);
  assert.deepEqual(await invalida.json(), { motivo: 'sesion-invalida' });
});

function simularPagina(t, agente, modo, paseGuardado = false) {
  const peticiones = [];
  const guiones = [];
  const botones = [];
  let gis;
  const google = { accounts: { id: {
    initialize(opciones) { gis = opciones; },
    renderButton(contenedor, opciones) { botones.push({ contenedor, opciones }); },
  } } };
  const ids = ['estado', 'mostrar-google', 'boton-google', 'consultar', 'cerrar', 'resultado'];
  const elementos = Object.fromEntries(ids.map((id) => [id, {
    textContent: '', hidden: false, disabled: false,
    replaceChildren() { this.textContent = ''; },
    addEventListener(evento, fn) { assert.equal(evento, 'click'); this.click = fn; },
  }]));
  const documento = {
    getElementById: (id) => elementos[id],
    createElement: (nombre) => { assert.equal(nombre, 'script'); return {}; },
    head: { append(guion) { guiones.push(guion); globalThis.window.google = google; guion.onload(); } },
  };
  const vence = Math.floor(Date.now() / 1000) + 900;
  const familia = Buffer.alloc(16, 1).toString('base64url');
  const pase = `eyJhbGciOiJFZERTQSJ9.${Buffer.from(JSON.stringify({ familia })).toString('base64url')}.firma`;
  async function pedir(url, opciones) {
    peticiones.push({ url, opciones });
    switch (url) {
      case '/configuracion.json': return Response.json({ clienteGoogle, ...(modo && { modo }) });
      case `${origen}/ingreso/renovar`:
        return paseGuardado ? Response.json({ pase, vence }) : Response.json({ motivo: 'sesion-invalida' }, { status: 401 });
      case `${origen}/ingreso/nonce`: return Response.json({ nonce: 'nonce-falso' });
      case `${origen}/ingreso/ventana`: return Response.json({ pase, vence });
      case '/ingreso/quien-soy': return Response.json({ usuario: 'persona-suti', vence, via: 'google' });
      case `${origen}/ingreso/cerrar`: return opciones.body === JSON.stringify({ pase })
        ? Response.json({ estado: 'cerrado', familia })
        : Response.json({ motivo: 'cierre-no-confirmado' }, { status: 401 });
      default: assert.fail(`Ruta inesperada ${url}`);
    }
  }
  for (const [clave, valor] of Object.entries({ document: documento, window: { location: { href: `${origen}/` } },
    navigator: { userAgent: agente }, fetch: pedir })) {
    const previo = Object.getOwnPropertyDescriptor(globalThis, clave);
    Object.defineProperty(globalThis, clave, { configurable: true, value: valor });
    t.after(() => {
      if (previo) Object.defineProperty(globalThis, clave, previo);
      else Reflect.deleteProperty(globalThis, clave);
    });
  }
  return { elementos, peticiones, guiones, botones, gis: () => gis, pase };
}

test('la página monta el botón GIS oficial a pedido y manda el comprobante de ventana como JSON', async (t) => {
  const { montarPagina } = await import('../ejemplo/pagina.mjs');
  const { elementos, peticiones, guiones, botones, gis, pase } = simularPagina(t, 'Chrome');
  const ingreso = await montarPagina();
  t.after(() => ingreso.disponer());
  assert.equal(elementos.estado.textContent, 'Sin sesión.');
  assert.deepEqual(guiones, []);
  await elementos['mostrar-google'].click();
  assert.deepEqual(guiones.map(({ src }) => src), ['https://accounts.google.com/gsi/client']);
  assert.deepEqual(botones, [{ contenedor: elementos['boton-google'], opciones: { type: 'standard' } }]);
  assert.deepEqual(JSON.parse(peticiones.at(-1).opciones.body), { modo: 'ventana' });
  assert.equal(gis().ux_mode, 'popup');
  assert.equal(gis().client_id, clienteGoogle);
  assert.equal(gis().nonce, 'nonce-falso');
  assert.equal(gis().auto_select, false);
  assert.ok(!Object.hasOwn(gis(), 'login_uri'));
  await gis().callback({ credential: 'comprobante-falso' });
  assert.equal(peticiones.at(-1).url, `${origen}/ingreso/ventana`);
  assert.equal(peticiones.at(-1).opciones.body, '{"credential":"comprobante-falso"}');
  assert.equal(elementos.estado.textContent, 'Sesión abierta.');
  await elementos.consultar.click();
  assert.equal(peticiones.at(-1).url, '/ingreso/quien-soy');
  assert.equal(peticiones.at(-1).opciones.headers.Authorization, `Bearer ${pase}`);
  assert.equal(elementos.resultado.textContent, 'Usuario: persona-suti');
  await elementos.cerrar.click();
  assert.equal(peticiones.at(-2).url, `${origen}/ingreso/cerrar`);
  assert.equal(peticiones.at(-2).opciones.body, JSON.stringify({ pase }));
  assert.equal(peticiones.at(-1).url, `${origen}/ingreso/nonce`);
  assert.deepEqual(JSON.parse(peticiones.at(-1).opciones.body), { modo: 'ventana' });
  await new Promise(setImmediate);
  assert.equal(botones.length, 2);
  assert.equal(elementos.estado.textContent, 'Sin sesión.');
  assert.equal(elementos.resultado.textContent, '');
});

test('iPhone y modo forzado configuran exactamente la redirección GIS; una vuelta recupera el pase sin volver a cargar GIS', async (t) => {
  const { montarPagina } = await import('../ejemplo/pagina.mjs');
  for (const [agente, forzado, esperado] of [
    ['Mobile Safari iPhone', undefined, 'redireccion'], ['Chrome', 'redireccion', 'redireccion'],
    ['Mobile Safari iPhone', 'ventana', 'ventana'],
  ]) {
    await t.test(`${agente} / ${forzado ?? 'automático'}`, async (sub) => {
      const { elementos, peticiones, gis } = simularPagina(sub, agente, forzado);
      const ingreso = await montarPagina();
      sub.after(() => ingreso.disponer());
      await elementos['mostrar-google'].click();
      assert.deepEqual(JSON.parse(peticiones.at(-1).opciones.body), { modo: esperado });
      if (esperado === 'redireccion') {
        assert.deepEqual(gis(), { client_id: clienteGoogle, nonce: 'nonce-falso', auto_select: false,
          ux_mode: 'redirect', login_uri: `${origen}/ingreso/redireccion` });
      } else assert.equal(gis().ux_mode, 'popup');
    });
  }
  await t.test('vuelta a /', async (sub) => {
    const { elementos, peticiones, guiones } = simularPagina(sub, 'Mobile Safari iPhone', undefined, true);
    const ingreso = await montarPagina();
    sub.after(() => ingreso.disponer());
    assert.deepEqual(peticiones.map(({ url }) => url), ['/configuracion.json', `${origen}/ingreso/renovar`]);
    assert.deepEqual(guiones, []);
    assert.equal(elementos.estado.textContent, 'Sesión abierta.');
    assert.equal(elementos['mostrar-google'].hidden, true);
  });
});

test('el navegador embebido muestra el aviso sin cargar Google ni pedir un nonce', async (t) => {
  const { montarPagina } = await import('../ejemplo/pagina.mjs');
  for (const agente of ['Instagram', 'FBAN', 'TikTok']) {
    await t.test(agente, async (sub) => {
      const { elementos, peticiones, guiones } = simularPagina(sub, agente);
      const ingreso = await montarPagina();
      sub.after(() => ingreso.disponer());
      await elementos['mostrar-google'].click();
      assert.equal(elementos['boton-google'].textContent, 'Abrí el enlace en el navegador del teléfono.');
      assert.deepEqual(guiones, []);
      assert.deepEqual(peticiones.map(({ url }) => url), ['/configuracion.json', `${origen}/ingreso/renovar`]);
      assert.equal(elementos.estado.textContent, 'Sin sesión.');
    });
  }
});

test('S53: sin import.meta.resolve, el ejemplo sirve los bytes del export público import', async (t) => {
  const { cp, mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const temporal = await mkdtemp(join(tmpdir(), 'suti-export-navegador-'));
  t.after(() => rm(temporal, { recursive: true, force: true }));
  const paquete = pathToFileURL(join(temporal, 'package.json'));
  const origenPaquete = new URL('../package.json', import.meta.url);
  const manifiesto = JSON.parse(await readFile(origenPaquete, 'utf8'));
  const entrada = manifiesto.exports['./navegador'];
  const bytes = Buffer.concat([Buffer.from('// entrada pública ☕\n'), await readFile(new URL(entrada.import, origenPaquete))]);
  entrada.import = './entrada-navegador.mjs';
  const ejemplo = new URL('./ejemplo/', paquete);
  await mkdir(ejemplo);
  const servidorEjemplo = new URL('servidor.mjs', ejemplo);
  const fuente = await readFile(new URL('../ejemplo/servidor.mjs', import.meta.url), 'utf8');
  await Promise.all([
    ...['http.mjs', 'index.html', 'pagina.mjs'].map((archivo) => cp(new URL(`../ejemplo/${archivo}`, import.meta.url), new URL(archivo, ejemplo))),
    cp(new URL('./dist/', origenPaquete), new URL('./dist/', paquete), { recursive: true }),
    writeFile(paquete, JSON.stringify(manifiesto)),
    writeFile(new URL(entrada.import, paquete), bytes),
    writeFile(servidorEjemplo, `delete import.meta.resolve;\n${fuente}`),
  ]);
  const { crearServidorEjemplo } = await import(servidorEjemplo.href);
  const { servidor, escuchar } = await crearServidorEjemplo({ origen, clienteGoogle, proxy: true, ahora });
  t.after(() => new Promise((resolver) => servidor.close(resolver)));
  const { port } = await escuchar(0);
  const respuesta = await fetch(`http://127.0.0.1:${port}/modulos/ingreso-navegador.js`, { headers: { Connection: 'close' } });
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('Content-Type'), 'text/javascript; charset=utf-8');
  assert.deepEqual(Buffer.from(await respuesta.arrayBuffer()), bytes);
});
