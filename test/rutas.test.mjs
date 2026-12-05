import assert from 'node:assert/strict';
import test from 'node:test';
import { crearAlmacenNoncesMemoria, crearRutas } from '../dist/rutas.js';

const ORIGEN = 'https://app.example';
const GOOGLE = 'https://accounts.google.com';
const HOST = 'https://api.example';
const RENOVACION = '__Host-suti-renovacion';
const INTENTO = '__Host-suti-intento';
const CABECERA = 'X-Suti-Ingreso';
const publico = { keys: [{ kid: 'ed', kty: 'OKP', crv: 'Ed25519', x: 'publica' }] };

function entorno(cambio = {}) {
  let ahora = 1_000;
  const llamadas = { google: [], entrar: [], renovar: [], cerrar: [], verificar: [], recuperar: [] };
  const comprobantes = new Map();
  const sesiones = new Set();
  const opciones = {
    origenes: [ORIGEN], paginaRedireccion: '/bienvenida', ahora: () => ahora,
    claveConexion: () => 'wifi-del-evento',
    async validarGoogle(comprobante, { consumirNonce }) {
      llamadas.google.push(comprobante);
      if (comprobante === 'falla') return { ok: false, motivo: 'google-no-disponible' };
      if (comprobante === 'verificacion-falla') return { ok: false, motivo: 'verificacion-no-disponible' };
      if (comprobante === 'sin-desafio') return { ok: true, persona: { sub: 'omitido' } };
      const firmado = comprobantes.get(comprobante);
      if (firmado && await consumirNonce(firmado.nonce)) {
        return { ok: true, persona: { sub: firmado.sub, correo: 'persona@example.test' } };
      }
      return { ok: false, motivo: comprobante }; // La ruta no debe reflejar motivos arbitrarios.
    },
    sesiones: {
      entrar(persona, intento) {
        llamadas.entrar.push(persona);
        sesiones.add('secreto-entrada');
        return { pase: 'pase-entrada', vence: 900, secreto: 'secreto-entrada',
          ...(intento && { vinculoIntento: vinculoSimulado(intento) }) };
      },
      recuperar(secreto, intento, vinculo) {
        llamadas.recuperar.push([secreto, intento, vinculo]);
        if (vinculo !== vinculoSimulado(intento)) return 'ingreso-no-confirmado';
        if (!sesiones.has(secreto)) return null;
        return secreto === 'secreto-entrada' ? { pase: 'pase-entrada', vence: 900 } : { pase: 'pase-nuevo', vence: 901 };
      },
      renovar(secreto) {
        llamadas.renovar.push(secreto);
        if (!sesiones.delete(secreto)) return null;
        const siguiente = secreto === 'secreto-nuevo' ? 'secreto-siguiente' : 'secreto-nuevo';
        sesiones.add(siguiente);
        return { pase: 'pase-nuevo', vence: 901, secreto: siguiente };
      },
      confirmarCierre({ secreto }) {
        llamadas.cerrar.push(secreto);
        return sesiones.delete(secreto) ? 'familia-cerrada' : null;
      },
      verificar(pase) {
        llamadas.verificar.push(pase);
        return pase === 'pase-entrada'
          ? { ok: true, usuario: 'persona', vence: 900, via: 'google', extra: { red: 'prueba' } }
          : { ok: false, motivo: pase };
      },
      jwks: () => publico,
    },
    ...cambio,
  };
  return {
    rutas: crearRutas(opciones), opciones, llamadas, sesiones,
    avanzar: (ms) => { ahora += ms; },
    firmar: (nonce, sub = 'google-sub') => {
      const comprobante = `comprobante-privado-${comprobantes.size}`;
      comprobantes.set(comprobante, { nonce, sub });
      return comprobante;
    },
  };
}

function json(rutas, camino, cuerpo, { cookie, origen = ORIGEN, extra = {}, crudo = false } = {}) {
  const headers = new Headers({ 'Content-Type': 'application/json', [CABECERA]: '1', ...extra });
  if (origen !== null) headers.set('Origin', origen);
  if (cookie !== undefined) headers.set('Cookie', cookie);
  return rutas(new Request(HOST + camino, {
    method: 'POST', headers, body: crudo ? cuerpo : JSON.stringify(cuerpo),
  }));
}

function formulario(rutas, cuerpo, cookie = 'g_csrf_token=csrf', tipo = 'application/x-www-form-urlencoded') {
  return rutas(new Request(HOST + '/ingreso/redireccion', {
    method: 'POST', headers: { Origin: GOOGLE, Cookie: cookie, 'Content-Type': tipo }, body: cuerpo,
  }));
}

async function respuesta(res, status, datos) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(await res.text(), datos === undefined ? '' : JSON.stringify(datos));
  assert.equal(res.headers.get('Content-Type'), datos === undefined ? null : 'application/json; charset=utf-8');
}

async function error(res, status, motivo) {
  await respuesta(res, status, { motivo });
  assert.deepEqual(res.headers.getSetCookie(), []);
  assert.equal(res.headers.get('Location'), null);
}

// Los errores de la fase de desafío en modo redirección vuelven a la página con el
// código fijo en la consulta, sin cookies y sin cuerpo JSON.
async function vueltaAviso(res) {
  await respuesta(res, 303);
  assert.equal(res.headers.get('Location'), '/bienvenida?suti=reintentar');
  assert.deepEqual(res.headers.getSetCookie(), []);
}

async function desafio(rutas, modo = 'ventana', prefijo = '/ingreso') {
  const res = await json(rutas, `${prefijo}/nonce`, { modo });
  const { nonce } = await res.clone().json().catch(() => ({}));
  await respuesta(res, 200, { nonce });
  assert.match(nonce, /^[\w-]{22}$/);
  const [cookie, ...otras] = res.headers.getSetCookie();
  assert.deepEqual(otras, []);
  assert.match(cookie, new RegExp(`^__Host-suti-nonce-${nonce}=[\\w-]{22}; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=${modo === 'ventana' ? 'Strict' : 'None'}$`));
  assert.notEqual(cookie.split('=')[1].split(';')[0], nonce);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGEN);
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
  return { nonce, cookie: cookie.split(';')[0] };
}

function ventana(rutas, credential, cookie, extra) {
  return json(rutas, '/ingreso/ventana', { credential }, { cookie, extra });
}

const atributosRenovacion = '; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict';
const borrarDesafio = ({ cookie }, modo = 'Strict') =>
  `${cookie.split('=')[0]}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=${modo}`;

const vinculoSimulado = (nonce) => `${nonce}.vinculo-opaco`;
const pruebaIntento = (nonce) => `${INTENTO}=${vinculoSimulado(nonce)}`;
const parCookie = (valor) => valor.split(';', 1)[0];

async function entrada(res, d) {
  await respuesta(res, 200, { pase: 'pase-entrada', vence: 900 });
  assert.deepEqual(res.headers.getSetCookie(), [RENOVACION + '=secreto-entrada' + atributosRenovacion, borrarDesafio(d),
    pruebaIntento(d.nonce) + atributosRenovacion]);
  assert.equal(res.headers.get('Location'), null);
}

test('renovar intento: rechaza vínculos ausentes, malformados, duplicados o para otro intento sin girar', async () => {
  const e = entorno();
  const a = await desafio(e.rutas);
  const ingreso = await ventana(e.rutas, e.firmar(a.nonce), a.cookie);
  const [actual, , prueba] = ingreso.headers.getSetCookie().map(parCookie);
  const { nonce: otro } = await desafio(e.rutas);
  for (const [intento, cookie] of [
    [otro, actual], [otro, `${actual}; ${prueba}`], [a.nonce, actual], [a.nonce, prueba],
    [a.nonce, `${actual}; ${INTENTO}=malformado`], [a.nonce, `${actual}; ${prueba}; ${prueba}`],
    [a.nonce, `${actual}; ${actual}; ${prueba}`], [a.nonce, `${actual}, ${prueba}`],
    ['', `${actual}; ${prueba}`],
  ]) await error(await json(e.rutas, '/ingreso/renovar', { intento }, { cookie }), 409, 'ingreso-no-confirmado');
  assert.deepEqual(e.llamadas.recuperar, [['secreto-entrada', otro, vinculoSimulado(a.nonce)],
    ['secreto-entrada', a.nonce, 'malformado']]);
  assert.deepEqual(e.llamadas.renovar, []);
  assert.deepEqual([...e.sesiones], ['secreto-entrada']);
  const normal = await json(e.rutas, '/ingreso/renovar', {}, { cookie: actual });
  await respuesta(normal, 200, { pase: 'pase-nuevo', vence: 901 });
  assert.deepEqual(normal.headers.getSetCookie(), [RENOVACION + '=secreto-nuevo' + atributosRenovacion]);
});

test('renovar intento: el adaptador entrega solo el pase, mientras que el giro normal emite una sola cookie', async () => {
  const e = entorno();
  const d = await desafio(e.rutas);
  const ingreso = await ventana(e.rutas, e.firmar(d.nonce), d.cookie);
  const [actual, , prueba] = ingreso.headers.getSetCookie().map(parCookie);
  const renovar = (cuerpo, cookie) => json(e.rutas, '/ingreso/renovar', cuerpo, { cookie });
  const recuperada = await renovar({ intento: d.nonce }, `${actual}; ${prueba}`);
  await respuesta(recuperada, 200, { pase: 'pase-entrada', vence: 900 });
  assert.deepEqual(recuperada.headers.getSetCookie(), []);
  assert.deepEqual([...e.sesiones], ['secreto-entrada']);
  const normal = await renovar({}, `${actual}; ${prueba}`);
  await respuesta(normal, 200, { pase: 'pase-nuevo', vence: 901 });
  assert.deepEqual(normal.headers.getSetCookie(), [RENOVACION + '=secreto-nuevo' + atributosRenovacion]);
  const siguiente = await renovar({ intento: d.nonce }, `${RENOVACION}=secreto-nuevo; ${prueba}`);
  await respuesta(siguiente, 200, { pase: 'pase-nuevo', vence: 901 });
  assert.deepEqual(siguiente.headers.getSetCookie(), []);
  assert.deepEqual(e.llamadas.renovar, ['secreto-entrada']);
});

test('ventana: el nonce depende de la cookie y del modo, y se usa una vez sin mezclar pestañas', async () => {
  const e = entorno();
  const [a, b] = await Promise.all([desafio(e.rutas), desafio(e.rutas)]);
  const red = await desafio(e.rutas, 'redireccion');
  assert.notEqual(a.nonce, b.nonce);
  const cred = e.firmar(a.nonce);
  for (const cookie of [undefined, b.cookie, `${a.cookie}; ${a.cookie}`, a.cookie.replace(/=.*/, '=' + a.nonce)]) {
    await error(await ventana(e.rutas, cred, cookie), 401, 'comprobante-invalido');
  }
  const credRed = e.firmar(red.nonce);
  await error(await ventana(e.rutas, credRed, red.cookie), 401, 'comprobante-invalido');
  // La misma credencial en modo redirección vuelve a la página con el aviso fijo.
  await vueltaAviso(await formulario(e.rutas, `credential=${cred}&g_csrf_token=csrf`, `g_csrf_token=csrf; ${a.cookie}`));
  await error(await ventana(e.rutas, 'sin-desafio', a.cookie), 401, 'comprobante-invalido');
  assert.deepEqual(e.llamadas.entrar, []);
  assert.equal(e.sesiones.size, 0);
  await entrada(await ventana(e.rutas, cred, a.cookie), a);
  await error(await ventana(e.rutas, cred, a.cookie), 401, 'comprobante-invalido');
  await entrada(await ventana(e.rutas, e.firmar(b.nonce), `${a.cookie}; ${b.cookie}`), b);
  assert.deepEqual(e.llamadas.entrar, Array(2).fill({ sub: 'google-sub', correo: 'persona@example.test' }));
});

test('el consumo es atómico con dos manejadores que comparten el almacén y vence a los cinco minutos', async () => {
  const e = entorno({ almacenNonces: crearAlmacenNoncesMemoria() });
  const otraInstancia = crearRutas(e.opciones);
  const a = await desafio(e.rutas);
  const b = await desafio(e.rutas);
  const cred = e.firmar(a.nonce);
  e.avanzar(299_999);
  const resultados = await Promise.all([ventana(e.rutas, cred, a.cookie), ventana(otraInstancia, cred, a.cookie)]);
  resultados.sort((x, y) => x.status - y.status);
  await entrada(resultados[0], a);
  await error(resultados[1], 401, 'comprobante-invalido');
  e.avanzar(1);
  await error(await ventana(otraInstancia, e.firmar(b.nonce), b.cookie), 401, 'comprobante-invalido');
  assert.equal(e.llamadas.entrar.length, 1);
});

test('el almacén de memoria conserva los nonces activos al llenarse y recupera espacio al vencer', async () => {
  const e = entorno({ almacenNonces: crearAlmacenNoncesMemoria(1) });
  const a = await desafio(e.rutas);
  await error(await json(e.rutas, '/ingreso/nonce', { modo: 'ventana' }), 503, 'servicio-no-disponible');
  await entrada(await ventana(e.rutas, e.firmar(a.nonce), a.cookie), a);
  await desafio(e.rutas);
  e.avanzar(300_000);
  await desafio(e.rutas);
});

test('la conexión tiene 512 plazas; consumir o vencer un desafío libera su plaza', async () => {
  let conexion = 'wifi-1';
  const e = entorno({ claveConexion: () => conexion });
  const pedir = () => json(e.rutas, '/ingreso/nonce', { modo: 'ventana' });
  const primero = await pedir();
  assert.equal(primero.status, 200);
  const { nonce } = await primero.json();
  const cookie = primero.headers.getSetCookie()[0].split(';')[0];
  for (let i = 1; i < 512; i++) assert.equal((await pedir()).status, 200);
  await error(await pedir(), 503, 'servicio-no-disponible');
  conexion = 'wifi-2';
  assert.equal((await pedir()).status, 200);
  assert.equal((await ventana(e.rutas, e.firmar(nonce), cookie)).status, 200);
  conexion = 'wifi-1';
  e.avanzar(299_999);
  assert.equal((await pedir()).status, 200);
  await error(await pedir(), 503, 'servicio-no-disponible');
  e.avanzar(1);
  assert.equal((await pedir()).status, 200);
});

test('sin clave: el desafío 513 de un único grupo de claves vacías o ausentes se rechaza sin cookie', async () => {
  let conexion;
  const e = entorno({ claveConexion: () => conexion });
  const primero = await desafio(e.rutas);
  for (let i = 1; i < 512; i++) {
    conexion = i % 2 === 0 ? undefined : '';
    assert.equal((await json(e.rutas, '/ingreso/nonce', { modo: 'ventana' })).status, 200);
  }
  for (const vacia of [undefined, '']) {
    conexion = vacia;
    const res = await json(e.rutas, '/ingreso/nonce', { modo: 'ventana' });
    await error(res, 503, 'servicio-no-disponible');
    assert.equal(res.headers.get('Retry-After'), null);
  }
  await entrada(await ventana(e.rutas, e.firmar(primero.nonce), primero.cookie), primero);
  await desafio(e.rutas);
  await error(await json(e.rutas, '/ingreso/nonce', { modo: 'ventana' }), 503, 'servicio-no-disponible');
});

test('sin clave: una conexión sin identificar no agota el almacén ni bloquea la clave real sin-clave', async () => {
  let conexion = '';
  const e = entorno({ claveConexion: () => conexion });
  const pedir = () => json(e.rutas, '/ingreso/nonce', { modo: 'ventana' });
  // Se intentan tantas altas sin clave como plazas totales hay en el almacén.
  for (let i = 0; i < 16_384; i++) await pedir();
  for (const otra of ['sin-clave', 'otra-conexion']) {
    conexion = otra;
    const d = await desafio(e.rutas);
    await entrada(await ventana(e.rutas, e.firmar(d.nonce), d.cookie), d);
  }
});

test('el almacén predeterminado admite 16.384 desafíos en total', async () => {
  const almacen = crearAlmacenNoncesMemoria();
  const pendiente = { modo: 'ventana', vinculo: 'vínculo', vence: 300_000 };
  for (let i = 0; i < 16_384; i++) assert.equal(almacen.guardar(String(i), pendiente, 0), true);
  assert.equal(almacen.guardar('otro', pendiente, 0), false);
  assert.equal(almacen.consumir('0', 'ventana', 'vínculo', 0), true);
  assert.equal(almacen.guardar('otro', pendiente, 0), true);
  assert.equal(almacen.consumir('1', 'ventana', 'vínculo', 0), true);
});

test('redirección: a los treinta segundos vuelve sin cookies y cancela la lectura del formulario', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const e = entorno();
  let cancelado = false, lista = false;
  const cuerpo = new ReadableStream({ cancel() { cancelado = true; } });
  const vuelta = e.rutas(new Request(HOST + '/ingreso/redireccion', {
    method: 'POST', duplex: 'half', headers: { Cookie: 'g_csrf_token=csrf', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: cuerpo,
  })).then((r) => { lista = true; return r; });
  t.mock.timers.tick(29_999);
  await Promise.resolve();
  assert.deepEqual([lista, cancelado], [false, false]);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.deepEqual([lista, cancelado], [true, true]);
  const r = await vuelta;
  await respuesta(r, 303);
  assert.equal(r.headers.get('Location'), '/bienvenida?suti=reintentar');
  assert.deepEqual(r.headers.getSetCookie(), []);
  assert.deepEqual([e.llamadas.google, e.llamadas.entrar, e.sesiones.size], [[], [], 0]);
});

test('redirección: una verificación que termina después del plazo no crea una sesión', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const e = entorno();
  let seguir;
  const pausa = new Promise((resolver) => { seguir = resolver; });
  let validado;
  const llego = new Promise((resolver) => { validado = resolver; });
  const validarGoogle = async (...args) => {
    const resultado = await e.opciones.validarGoogle(...args);
    validado();
    await pausa;
    return resultado;
  };
  const rutas = crearRutas({ ...e.opciones, validarGoogle });
  const nuevo = await desafio(rutas, 'redireccion');
  const datos = new URLSearchParams({ credential: e.firmar(nuevo.nonce), g_csrf_token: 'csrf' });
  const vuelta = formulario(rutas, datos.toString(), `${nuevo.cookie}; g_csrf_token=csrf`);
  await llego;
  t.mock.timers.tick(30_000);
  await new Promise(setImmediate);
  // Desbloquear también contra la base, para que RED falle por aserción.
  seguir();
  const r = await vuelta;
  await respuesta(r, 303);
  assert.equal(r.headers.get('Location'), '/bienvenida?suti=reintentar');
  assert.deepEqual(r.headers.getSetCookie(), []);
  await new Promise(setImmediate);
  assert.deepEqual([e.llamadas.google.length, e.llamadas.entrar, e.sesiones.size], [1, [], 0]);
});

test('redirección: un desafío vencido, no válido o una verificación caída vuelven a la página, no JSON crudo', async () => {
  const e = entorno();
  const d = await desafio(e.rutas, 'redireccion');
  const cuerpo = `credential=${e.firmar(d.nonce)}&g_csrf_token=csrf`;
  const cookie = `g_csrf_token=csrf; ${d.cookie}`;
  e.avanzar(300_000); // El desafío vence a los cinco minutos desde su emisión.
  await vueltaAviso(await formulario(e.rutas, cuerpo, cookie));
  // Sin la cookie del desafío el comprobante tampoco vale.
  await vueltaAviso(await formulario(e.rutas, cuerpo, 'g_csrf_token=csrf'));
  // Google caído durante el desafío también vuelve a la página.
  await vueltaAviso(await formulario(e.rutas, 'credential=falla&g_csrf_token=csrf', cookie));
  assert.deepEqual([e.llamadas.entrar, e.sesiones.size], [[], 0]);
  // Cuando la conexión queda limitada, la vuelta sigue a la página, con el aviso en la consulta.
  for (let i = 0; i < 8; i++) await vueltaAviso(await formulario(e.rutas, 'credential=falso&g_csrf_token=csrf', cookie));
  const limitada = await formulario(e.rutas, 'credential=falso&g_csrf_token=csrf', cookie);
  await vueltaAviso(limitada);
  assert.equal(limitada.headers.get('Retry-After'), '60');
});

test('redirección: Google envía formulario y doble CSRF; el éxito emite solo cookies y una vuelta fija', async () => {
  const e = entorno();
  const d = await desafio(e.rutas, 'redireccion');
  const cred = e.firmar(d.nonce);
  const cuerpo = `credential=${cred}&g_csrf_token=csrf&select_by=btn`;
  const cookie = `g_csrf_token=csrf; ${d.cookie}`;
  for (const [form, cookies, status, motivo] of [
    [cuerpo, d.cookie, 403, 'csrf-invalido'],
    [cuerpo, `g_csrf_token=no; ${d.cookie}`, 403, 'csrf-invalido'],
    [cuerpo, `g_csrf_token=csrf; ${cookie}`, 403, 'csrf-invalido'],
    [cuerpo, `${cookie}; g_csrf_token`, 403, 'csrf-invalido'],
    [`${cuerpo}&%67_csrf_token=csrf`, cookie, 400, 'pedido-invalido'],
    [`${cuerpo}&%63redential=${cred}`, cookie, 400, 'pedido-invalido'],
    [`credential=${cred}`, cookie, 400, 'pedido-invalido'],
    ['g_csrf_token=csrf', cookie, 400, 'pedido-invalido'],
    ['credential=&g_csrf_token=csrf', cookie, 400, 'pedido-invalido'],
    [`${cuerpo}&otro=%GG`, cookie, 400, 'pedido-invalido'],
    [`${cuerpo}&otro=%C0%AF`, cookie, 400, 'pedido-invalido'],
  ]) await error(await formulario(e.rutas, form, cookies), status, motivo);
  await error(await formulario(e.rutas, cuerpo, cookie, 'application/json'), 415, 'tipo-no-admitido');
  assert.deepEqual(e.llamadas.google, []);
  assert.equal(e.sesiones.size, 0);
  const res = await formulario(e.rutas, cuerpo, cookie, 'application/x-www-form-urlencoded; charset=UTF-8');
  await respuesta(res, 303);
  assert.equal(res.headers.get('Location'), '/bienvenida');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  assert.deepEqual(res.headers.getSetCookie(), [RENOVACION + '=secreto-entrada' + atributosRenovacion, borrarDesafio(d, 'None')]);
  await vueltaAviso(await formulario(e.rutas, cuerpo, cookie)); // Comprobante reutilizado.
  assert.deepEqual(e.llamadas.google, [cred, cred]);
  assert.deepEqual(e.llamadas.entrar, [{ sub: 'google-sub', correo: 'persona@example.test' }]);
});

for (const metodo of ['confirmarCierre', 'recuperar']) {
  test(`crearRutas exige el método ${metodo} al montar el adaptador`, () => {
    const { opciones, llamadas } = entorno();
    const { [metodo]: _omitido, ...sesiones } = opciones.sesiones;
    const error = { name: 'TypeError', message: `El adaptador de sesiones debe implementar ${metodo}` };
    assert.throws(() => crearRutas({ ...opciones, sesiones }), error);
    assert.throws(() => crearRutas({ ...opciones, sesiones: { ...sesiones, [metodo]: true } }), error);
    assert.ok(Object.values(llamadas).every((lista) => lista.length === 0));
  });
}

test('cerrar ignora una cabecera Authorization genérica y usa la cookie con {}', async () => {
  const e = entorno();
  const reto = await desafio(e.rutas);
  const ingreso = await ventana(e.rutas, e.firmar(reto.nonce), reto.cookie);
  const [cookie] = ingreso.headers.getSetCookie()[0].split(';');
  const cierre = await json(e.rutas, '/ingreso/cerrar', {}, { cookie, extra: { Authorization: 'Basic ZGVtbw==' } });
  await respuesta(cierre, 200, { estado: 'cerrado', familia: 'familia-cerrada' });
  assert.deepEqual(cierre.headers.getSetCookie(), []);
  assert.deepEqual(e.llamadas.cerrar, ['secreto-entrada']);
  assert.deepEqual(e.llamadas.verificar, []);
  await error(await json(e.rutas, '/ingreso/renovar', {}, { cookie }), 401, 'sesion-invalida');
});

test('renovar y cerrar conservan las defensas de origen y CSRF, sin cambiar estado al rechazar', async () => {
  const e = entorno();
  e.sesiones.add('secreto-entrada');
  const cookie = RENOVACION + '=secreto-entrada';
  for (const camino of ['renovar', 'cerrar']) {
    const destino = `/ingreso/${camino}`;
    for (const origen of [null, 'null', 'https://app.example.evil.test', `${ORIGEN}, ${GOOGLE}`]) {
      const res = await json(e.rutas, destino, {}, { origen, cookie });
      await error(res, 403, 'origen-no-permitido');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
      assert.equal(res.headers.get('Access-Control-Allow-Credentials'), null);
      assert.match(res.headers.get('Vary'), /Origin/);
    }
    await error(await json(e.rutas, destino, {}, { cookie, extra: { [CABECERA]: '0' } }), 403, 'cabecera-invalida');
    await error(await json(e.rutas, destino, {}, { cookie, extra: { 'Content-Type': 'text/plain' } }), 415, 'tipo-no-admitido');
    for (const cuerpo of [null, [], { secreto: 'secreto-entrada' }]) {
      await error(await json(e.rutas, destino, cuerpo, { cookie }), 400,
        camino === 'cerrar' ? 'cierre-no-confirmado' : 'pedido-invalido');
    }
    for (const ambigua of [undefined, `${cookie}; ${cookie}`]) {
      const res = await json(e.rutas, destino, {}, { cookie: ambigua });
      await error(res, 401, camino === 'cerrar' ? 'cierre-no-confirmado' : 'sesion-invalida');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGEN);
      assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
    }
  }
  for (const cuerpo of ['{"pase":"a","pase":"b"}', '{"pase":"a","extra":1}', '{"pase":']) {
    await error(await json(e.rutas, '/ingreso/cerrar', cuerpo, { cookie, crudo: true }), 400, 'cierre-no-confirmado');
  }
  assert.deepEqual(e.llamadas.renovar, []);
  assert.deepEqual(e.llamadas.cerrar, []);
  assert.deepEqual([...e.sesiones], ['secreto-entrada']);
  await error(await json(e.rutas, '/ingreso/renovar', {}, { cookie: RENOVACION + '=inexistente' }), 401, 'sesion-invalida');
  const res = await json(e.rutas, '/ingreso/renovar', {}, { cookie });
  await respuesta(res, 200, { pase: 'pase-nuevo', vence: 901 });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGEN);
  assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.deepEqual(res.headers.getSetCookie(), [RENOVACION + '=secreto-nuevo' + atributosRenovacion]);
  await error(await json(e.rutas, '/ingreso/renovar', {}, { cookie }), 401, 'sesion-invalida');
  assert.deepEqual([...e.sesiones], ['secreto-nuevo']);
  const cerrar = await json(e.rutas, '/ingreso/cerrar', {}, { cookie: RENOVACION + '=secreto-nuevo' });
  await respuesta(cerrar, 200, { estado: 'cerrado', familia: 'familia-cerrada' });
  assert.equal(cerrar.headers.get('Access-Control-Allow-Origin'), ORIGEN);
  assert.deepEqual(cerrar.headers.getSetCookie(), []);
  assert.deepEqual(e.llamadas.renovar, ['inexistente', 'secreto-entrada', 'secreto-entrada']);
  assert.deepEqual(e.llamadas.cerrar, ['secreto-nuevo']);
  assert.equal(e.sesiones.size, 0);
});

test('preflight solo permite orígenes, métodos y cabeceras previstos; no lee ni emite cookies', async () => {
  const e = entorno();
  const opciones = (ruta, origen, metodo, cabeceras) => e.rutas(new Request(HOST + '/ingreso/' + ruta, {
    method: 'OPTIONS', headers: { Origin: origen, 'Access-Control-Request-Method': metodo, 'Access-Control-Request-Headers': cabeceras },
  }));
  for (const ruta of ['nonce', 'ventana', 'renovar', 'cerrar', 'quien-soy']) {
    const esPase = ruta === 'quien-soy';
    const res = await opciones(ruta, ORIGEN, esPase ? 'GET' : 'POST', esPase ? 'Authorization' : 'X-Suti-Ingreso, Content-Type');
    await respuesta(res, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGEN);
    assert.equal(res.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(res.headers.get('Access-Control-Allow-Methods'), esPase ? 'GET' : 'POST');
    assert.equal(res.headers.get('Access-Control-Allow-Headers'), esPase ? 'Authorization' : 'Content-Type, X-Suti-Ingreso');
    assert.equal(res.headers.get('Vary'), 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
    assert.deepEqual(res.headers.getSetCookie(), []);
  }
  for (const [origen, metodo, cabeceras, motivo] of [
    [GOOGLE, 'POST', 'X-Suti-Ingreso', 'origen-no-permitido'],
    [ORIGEN, 'DELETE', 'X-Suti-Ingreso', 'preflight-invalido'],
    [ORIGEN, 'POST', 'X-Otra', 'preflight-invalido'],
    [ORIGEN, 'POST', 'Content-Type,,X-Suti-Ingreso', 'preflight-invalido'],
  ]) {
    const res = await opciones('renovar', origen, metodo, cabeceras);
    await error(res, 403, motivo);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(res.headers.get('Access-Control-Allow-Methods'), null);
  }
  const redir = await opciones('redireccion', ORIGEN, 'POST', 'Content-Type');
  await error(redir, 405, 'metodo-no-permitido');
  assert.equal(redir.headers.get('Allow'), 'POST');
  assert.ok(Object.values(e.llamadas).every((lista) => lista.length === 0));
});

test('no acepta JSON ambiguo, tipos parecidos ni cuerpos demasiado grandes, incluso sin Content-Length', async () => {
  const e = entorno();
  for (const [cuerpo, tipo, status, motivo] of [
    ['{"credential":"a","credential":"b"}', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":"a","\\u0063redential":"b"}', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":1}', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":""}', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":"a","extra":1}', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":', 'application/json', 400, 'pedido-invalido'],
    ['{"credential":"a"}', 'application/json-extra', 415, 'tipo-no-admitido'],
    ['{"credential":"a"}', 'application/json; charset=latin1', 415, 'tipo-no-admitido'],
    [JSON.stringify({ credential: 'é'.repeat(8_200) }), 'application/json', 413, 'cuerpo-demasiado-grande'],
  ]) await error(await json(e.rutas, '/ingreso/ventana', cuerpo, { crudo: true, extra: { 'Content-Type': tipo } }), status, motivo);
  await error(await json(e.rutas, '/ingreso/nonce', { modo: 'otro' }), 400, 'pedido-invalido');
  await error(await json(e.rutas, '/ingreso/nonce', '{"modo":"ventana","modo":"redireccion"}', { crudo: true }), 400, 'pedido-invalido');
  await error(await json(e.rutas, '/ingreso/nonce', { modo: 'ventana' }, { extra: { 'Content-Length': '16385' } }), 413, 'cuerpo-demasiado-grande');
  const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(8_192)); c.enqueue(new Uint8Array(8_193)); c.close(); } });
  await error(await e.rutas(new Request(HOST + '/ingreso/redireccion', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: stream, duplex: 'half',
  })), 413, 'cuerpo-demasiado-grande');
  assert.deepEqual(e.llamadas.google, []);
  assert.equal(e.sesiones.size, 0);
});

test('prefijo configurable, JWKS raíz y alias, y quién soy solo con Bearer válido', async () => {
  const e = entorno({ prefijo: '/v1/acceso' });
  await desafio(e.rutas, 'ventana', '/v1/acceso');
  const get = (camino, headers) => e.rutas(new Request(HOST + camino, { headers }));
  await respuesta(await get('/.well-known/jwks.json'), 200, publico);
  await respuesta(await get('/v1/acceso/.well-known/jwks.json'), 200, publico);
  await error(await get('/ingreso/.well-known/jwks.json'), 404, 'ruta-no-encontrada');
  const noPost = await get('/v1/acceso/nonce', { Origin: ORIGEN });
  await error(noPost, 405, 'metodo-no-permitido');
  assert.equal(noPost.headers.get('Allow'), 'POST, OPTIONS');
  for (const headers of [{}, { Authorization: 'Basic pase-entrada' }, { Authorization: 'Bearer uno, Bearer dos' }, { Cookie: `${RENOVACION}=secreto-entrada` }]) {
    await error(await get('/v1/acceso/quien-soy', headers), 401, 'sesion-invalida');
  }
  assert.deepEqual(e.llamadas.verificar, []);
  await error(await get('/v1/acceso/quien-soy', { Authorization: 'Bearer rechazo-privado' }), 401, 'sesion-invalida');
  const actual = await get('/v1/acceso/quien-soy', { Origin: ORIGEN, Authorization: 'bEaReR pase-entrada' });
  await respuesta(actual, 200, { usuario: 'persona', vence: 900, via: 'google', extra: { red: 'prueba' } });
  assert.equal(actual.headers.get('Access-Control-Allow-Origin'), ORIGEN);
  assert.deepEqual(actual.headers.getSetCookie(), []);
  assert.deepEqual(e.llamadas.verificar, ['rechazo-privado', 'pase-entrada']);
  assert.throws(() => crearRutas({ ...e.opciones, origenes: ['*'] }), TypeError);
  for (const paginaRedireccion of ['//otro.example', '/\\otro.example', 'https://otro.example', '/bienvenida?destino=x', '/bienvenida#x']) {
    assert.throws(() => crearRutas({ ...e.opciones, paginaRedireccion }), TypeError);
  }
});

test('S24/S25: solo los comprobantes inválidos cuentan; pasan 150 ingresos válidos del mismo wifi', async () => {
  const e = entorno({ claveConexion: (pedido) => conexiones.get(pedido) ?? 'wifi' });
  const conexiones = new WeakMap();
  const otraConexion = (pedido) => { conexiones.set(pedido, 'otro-wifi'); return e.rutas(pedido); };
  const d = await desafio(e.rutas);
  for (let i = 0; i < 10; i++) {
    const res = await ventana(e.rutas, 'falso-privado', d.cookie);
    await error(res, 401, 'comprobante-invalido');
    assert.equal(res.headers.get('Retry-After'), null);
  }
  // El cliente no puede elegir otra clave cambiando cabeceras reenviadas.
  const limitado = await ventana(e.rutas, 'falso-privado', d.cookie, { 'X-Forwarded-For': 'inventado', 'CF-Connecting-IP': 'inventado' });
  await error(limitado, 429, 'comprobante-invalido');
  assert.equal(limitado.headers.get('Retry-After'), '60');
  assert.equal(limitado.headers.get('Access-Control-Expose-Headers'), 'Retry-After');
  await error(await ventana(otraConexion, 'falso-privado', d.cookie), 401, 'comprobante-invalido');
  const caido = await ventana(e.rutas, 'falla', d.cookie);
  await error(caido, 503, 'google-no-disponible');
  assert.equal(caido.headers.get('Retry-After'), null);
  assert.deepEqual(e.llamadas.entrar, []);
  assert.equal(e.sesiones.size, 0);
  await entrada(await ventana(e.rutas, e.firmar(d.nonce, 'persona-0'), d.cookie), d);
  const aunLimitado = await ventana(e.rutas, 'falso-privado', d.cookie);
  await error(aunLimitado, 429, 'comprobante-invalido');
  assert.equal(aunLimitado.headers.get('Retry-After'), '60');
  for (let i = 1; i < 150; i++) {
    e.avanzar(2_000);
    const n = await desafio(e.rutas);
    await entrada(await ventana(e.rutas, e.firmar(n.nonce, `persona-${i}`), n.cookie), n);
  }
  await error(await ventana(e.rutas, 'falso-privado', d.cookie), 401, 'comprobante-invalido');
  assert.equal(e.llamadas.google.length, 165);
  assert.equal(new Set(e.llamadas.entrar.map(({ sub }) => sub)).size, 150);
});

test('las claves largas tienen Retry-After y no comparten contador con una clave corta igual a su resumen', async () => {
  const larga = 'L'.repeat(257);
  const resumen = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(larga)))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  let conexion = larga.slice(0, 256);
  const e = entorno({ claveConexion: () => conexion });
  const d = await desafio(e.rutas);
  async function rechazar(estado, espera) {
    const res = await ventana(e.rutas, 'falso', d.cookie);
    await error(res, estado, 'comprobante-invalido');
    assert.equal(res.headers.get('Retry-After'), espera);
    assert.equal(res.headers.get('Access-Control-Expose-Headers'), espera === null ? null : 'Retry-After');
  }
  for (let i = 0; i < 10; i++) await rechazar(401, null);
  await rechazar(429, '60');
  conexion = larga;
  for (let i = 0; i < 10; i++) await rechazar(401, null);
  e.avanzar(1_001);
  await rechazar(429, '59');
  for (const corta of [resumen, `sha256:${resumen}`, 'L'.repeat(256) + 'X']) {
    conexion = corta;
    await rechazar(401, null);
  }
  conexion = larga;
  await entrada(await ventana(e.rutas, e.firmar(d.nonce), d.cookie), d);
  await rechazar(429, '59');
  e.avanzar(58_999);
  await rechazar(401, null);
});

test('una caída de Google o de la verificación no gasta el desafío ni añade un rechazo a la conexión', async () => {
  const e = entorno();
  const d = await desafio(e.rutas);
  for (let i = 0; i < 11; i++) {
    for (const [cred, motivo] of [['falla', 'google-no-disponible'], ['verificacion-falla', 'verificacion-no-disponible']]) {
      const res = await ventana(e.rutas, cred, d.cookie);
      await error(res, 503, motivo);
      assert.equal(res.headers.get('Retry-After'), null);
    }
  }
  await error(await ventana(e.rutas, 'falso', d.cookie), 401, 'comprobante-invalido');
  assert.equal(e.sesiones.size, 0);
  await entrada(await ventana(e.rutas, e.firmar(d.nonce), d.cookie), d);
});

test('la caída del almacén de nonces al consumir se trata como verificación no disponible', async () => {
  const memoria = crearAlmacenNoncesMemoria();
  let disponible = false;
  const e = entorno({ almacenNonces: {
    ...memoria,
    async consumir(...args) {
      if (!disponible) throw new Error('detalle privado del almacén');
      return memoria.consumir(...args);
    },
  } });
  const d = await desafio(e.rutas);
  const comprobante = e.firmar(d.nonce);
  for (let i = 0; i < 11; i++) {
    const res = await ventana(e.rutas, comprobante, d.cookie);
    await error(res, 503, 'verificacion-no-disponible');
    assert.equal(res.headers.get('Retry-After'), null);
  }
  assert.deepEqual(e.llamadas.entrar, []);
  assert.equal(e.sesiones.size, 0);
  await error(await ventana(e.rutas, 'falso', d.cookie), 401, 'comprobante-invalido');
  disponible = true;
  await entrada(await ventana(e.rutas, comprobante, d.cookie), d);
});
