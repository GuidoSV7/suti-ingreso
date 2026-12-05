import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crearIngreso } from '../dist/navegador.js';
import { crearAlmacenMemoria, crearServidorIngreso } from '../dist/servidor.js';
import { crearGoogleFalso } from './falso-google.mjs';

const inicio = 1_800_000_000_000;
const respuesta = (dato, status = 200, headers) => Response.json(dato, { status, headers });
const pase = (texto, ms = inicio + 120_000) => respuesta({ pase: texto, vence: ms / 1000 });
const invalida = () => respuesta({ motivo: 'sesion-invalida' }, 401);
const familiaA = Buffer.alloc(16, 1).toString('base64url');
const familiaB = Buffer.alloc(16, 2).toString('base64url');
// La firma se verifica en el servidor; este fixture solo reproduce la forma del pase.
const paseDe = (jti, familia = familiaA, usuario) => ['eyJhbGciOiJFZERTQSJ9',
  Buffer.from(JSON.stringify({ jti, familia, ...(usuario !== undefined && { sub: usuario }) })).toString('base64url'),
  'firma'].join('.');
// Pase fiel a la forma congelada (S51): el cuerpo lleva sub, la familia, iat y
// exp, con exp = iat + la vigencia de 15 minutos que declara el servidor.
const vigenciaPase = 900;
const paseFiel = (jti, emitido, { sub = 'cuenta', familia = familiaA } = {}) => {
  const cuerpo = { jti, sub, familia, iat: emitido, exp: emitido + vigenciaPase };
  return {
    pase: ['eyJhbGciOiJFZERTQSJ9', Buffer.from(JSON.stringify(cuerpo)).toString('base64url'), 'firma'].join('.'),
    vence: cuerpo.exp,
  };
};
const cerrado = (familia = familiaA) => respuesta({ estado: 'cerrado', familia });
const errorCierre = { message: 'No se pudo cerrar la sesión.' };
function diferida() {
  let resolve;
  const promise = new Promise((resolver) => { resolve = resolver; });
  return { promise, resolve };
}
const vaciar = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

function entorno(t, { agente = 'Chrome Android', coordinar = false, porDefecto } = {}) {
  let ahora = inicio;
  let secuencia = 0;
  let marca = 0;
  const alarmas = new Map();
  const pedidos = [];
  const guiones = [];
  const configuraciones = [];
  const botones = [];
  const canales = new Set();
  const ocupados = new Set();
  const correo = [];
  const clientes = [];
  const ventana = { location: { href: 'https://app.example/cuenta' } };
  const gis = {
    initialize: (config) => configuraciones.push(config),
    renderButton: (nodo, config) => botones.push({ nodo, config }),
    prompt: () => assert.fail('No se debe invocar One Tap'),
  };
  class Canal {
    constructor(nombre) { this.nombre = nombre; canales.add(this); }
    postMessage(dato) {
      for (const otro of canales) {
        if (otro !== this && otro.nombre === this.nombre) correo.push({ otro, dato, enviar: () => otro.onmessage?.({ data: structuredClone(dato) }) });
      }
    }
    close() { canales.delete(this); this.onmessage = null; }
  }
  const locks = {
    async request(nombre, opciones, tarea) {
      assert.equal(opciones.ifAvailable, true);
      assert.equal(opciones.signal, undefined, 'Web Locks no combina ifAvailable y signal');
      if (ocupados.has(nombre)) return tarea(null);
      ocupados.add(nombre);
      try { return await tarea({ name: nombre }); }
      finally { ocupados.delete(nombre); }
    },
  };
  for (const [llave, valor] of Object.entries({
    window: ventana,
    navigator: { userAgent: agente, ...(coordinar && { locks }) },
    BroadcastChannel: coordinar ? Canal : undefined,
    performance: { timeOrigin: inicio, now: () => ahora - inicio + ++marca / 1000 },
    document: {
      createElement: (tag) => ({ tag, remove() {} }),
      head: { append: (nodo) => guiones.push(nodo) },
    },
    setTimeout: (fn, ms) => { alarmas.set(++secuencia, { fn, hora: ahora + ms }); return secuencia; },
    clearTimeout: (id) => alarmas.delete(id),
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, llave);
    Object.defineProperty(globalThis, llave, { configurable: true, value: valor, writable: true });
    t.after(() => original ? Object.defineProperty(globalThis, llave, original) : delete globalThis[llave]);
  }
  t.mock.method(Date, 'now', () => ahora);
  const respuestas = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    pedidos.push({ url: String(url), init, cuerpo: JSON.parse(init.body) });
    const siguiente = respuestas.shift();
    if (!siguiente && porDefecto) return porDefecto(pedidos.at(-1));
    if (!siguiente) throw new Error('Pedido inesperado');
    return siguiente();
  });
  t.after(() => clientes.forEach((cliente) => cliente.disponer()));
  return {
    ventana, pedidos, guiones, configuraciones, botones, alarmas, canales,
    cliente: (opciones = {}) => {
      const cliente = crearIngreso({ clienteGoogle: 'cliente.apps.googleusercontent.com', ...opciones });
      clientes.push(cliente);
      return cliente;
    },
    poner: (...nuevas) => respuestas.push(...nuevas.map((dato) => typeof dato === 'function' ? dato : () => dato)),
    entregar: async (filtro = () => true) => {
      for (let i; (i = correo.findIndex(filtro)) !== -1;) correo.splice(i, 1)[0].enviar();
      await vaciar();
    },
    descartarCorreo: () => { correo.length = 0; },
    cargarGoogle: () => { ventana.google = { accounts: { id: gis } }; guiones.at(-1).onload(); },
    avanzar: async (ms) => {
      const destino = ahora + ms;
      for (;;) {
        const siguiente = [...alarmas].filter(([, alarma]) => alarma.hora <= destino).sort((a, b) => a[1].hora - b[1].hora)[0];
        if (!siguiente) break;
        const [id, { fn, hora }] = siguiente;
        alarmas.delete(id);
        ahora = hora;
        fn();
        await vaciar();
      }
      ahora = destino;
      await vaciar();
    },
  };
}

function comprobarPedido(pedido, url, cuerpo) {
  assert.equal(pedido.url, url);
  assert.equal(pedido.init.method, 'POST');
  assert.equal(pedido.init.credentials, 'include');
  assert.equal(pedido.init.cache, 'no-store');
  assert.equal(pedido.init.redirect, 'error');
  const headers = new Headers(pedido.init.headers);
  assert.equal(headers.get('X-Suti-Ingreso'), '1');
  assert.equal(headers.get('Content-Type'), 'application/json');
  assert.equal(headers.get('Authorization'), null);
  assert.deepEqual(pedido.cuerpo, cuerpo);
}

const nodo = () => ({ textContent: '', replaceChildren() {} });

function observarCierre(promesa) {
  const resultado = { estado: 'pendiente' };
  void promesa.then(() => { resultado.estado = 'confirmado'; }, (error) => { resultado.estado = error.message; });
  return resultado;
}

async function cerrarConfirmado(cliente) {
  const resultado = observarCierre(cliente.cerrar());
  await vaciar();
  assert.equal(resultado.estado, 'confirmado');
}

test('carga GIS bajo demanda y el botón oficial de ventana envía solo el comprobante en JSON', async (t) => {
  const e = entorno(t);
  const cliente = e.cliente();
  const entrar = [];
  cliente.alEntrar((valor) => entrar.push(valor));
  assert.equal(cliente.obtenerPase(), null);
  assert.deepEqual(e.guiones, []);
  assert.deepEqual(e.pedidos, []);
  const contenedor = nodo();
  e.poner(respuesta({ nonce: 'desafío' }), pase('pase-propio'));
  const mostrando = cliente.mostrarBoton(contenedor);
  await vaciar();
  assert.equal(e.guiones.length, 1);
  assert.equal(e.guiones[0].src, 'https://accounts.google.com/gsi/client');
  e.cargarGoogle();
  await mostrando;
  comprobarPedido(e.pedidos[0], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.equal(e.botones[0].nodo, contenedor);
  const google = e.configuraciones[0];
  assert.equal(google.client_id, 'cliente.apps.googleusercontent.com');
  assert.equal(google.ux_mode, 'popup');
  assert.equal(google.nonce, 'desafío');
  assert.equal(google.auto_select, false);
  assert.equal(google.login_uri, undefined);
  await google.callback({ credential: 'comprobante-de-google' });
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential: 'comprobante-de-google' });
  assert.equal(cliente.obtenerPase(), 'pase-propio');
  assert.deepEqual(entrar, ['pase-propio']);
});

for (const [ms, vigente] of [[299_999, true], [300_000, false]]) {
  test(`desafío de ventana a los cinco minutos: ${ms} ms`, async (t) => {
    const e = entorno(t);
    const cliente = e.cliente();
    e.poner(respuesta({ nonce: 'desafío' }), pase('pase-nuevo', inicio + 1_500_000));
    const mostrando = cliente.mostrarBoton(nodo());
    await vaciar();
    e.cargarGoogle();
    await mostrando;
    await e.avanzar(ms);
    await e.configuraciones[0].callback({ credential: 'comprobante' });
    assert.equal(e.pedidos.length, vigente ? 2 : 1);
    if (vigente) comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential: 'comprobante' });
    assert.equal(cliente.obtenerPase(), vigente ? 'pase-nuevo' : null);
  });
}

test('iPhone usa formulario de Google al servidor, y se puede forzar cada modo', async (t) => {
  const e = entorno(t, { agente: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari' });
  const a = e.cliente({ prefijo: 'https://api.example/acceso/' });
  e.poner(respuesta({ nonce: 'uno' }), respuesta({ nonce: 'dos' }));
  const mostrando = a.mostrarBoton(nodo());
  await vaciar();
  e.cargarGoogle();
  await mostrando;
  comprobarPedido(e.pedidos[0], 'https://api.example/acceso/nonce', { modo: 'redireccion' });
  assert.deepEqual(e.configuraciones[0], {
    client_id: 'cliente.apps.googleusercontent.com', nonce: 'uno', auto_select: false,
    ux_mode: 'redirect', login_uri: 'https://api.example/acceso/redireccion',
  });
  assert.equal(e.pedidos.length, 1);
  await e.cliente({ modo: 'ventana' }).mostrarBoton(nodo());
  assert.equal(e.configuraciones[1].ux_mode, 'popup');
  assert.equal(e.guiones.length, 1);
});

test('se puede forzar redirección fuera de iPhone', async (t) => {
  const e = entorno(t);
  e.poner(respuesta({ nonce: 'desafío' }));
  const mostrando = e.cliente({ modo: 'redireccion' }).mostrarBoton(nodo());
  await vaciar();
  e.cargarGoogle();
  await mostrando;
  assert.deepEqual(e.pedidos[0].cuerpo, { modo: 'redireccion' });
  assert.equal(e.configuraciones[0].ux_mode, 'redirect');
});

for (const [app, agente] of Object.entries({
  Instagram: 'Mozilla/5.0 Instagram 320.0',
  Facebook: 'Mozilla/5.0 [FBAN/FBIOS;FBAV/498.0;]',
  TikTok: 'Mozilla/5.0 BytedanceWebview/19.8 musical_ly_19.8',
})) {
  test(`pide usar el navegador del teléfono dentro de ${app}`, async (t) => {
    const e = entorno(t, { agente });
    const contenedor = nodo();
    await assert.rejects(e.cliente({ modo: 'ventana' }).mostrarBoton(contenedor), { message: 'Abrí el enlace en el navegador del teléfono.' });
    assert.equal(contenedor.textContent, 'Abrí el enlace en el navegador del teléfono.');
    assert.deepEqual(e.guiones, []);
    assert.deepEqual(e.pedidos, []);
  });
}

test('arranca por cookie sin GIS, renueva antes de vencer y avisa solo las transiciones', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const eventos = [];
  const quitar = a.alEntrar((valor) => eventos.push(['entró', valor]));
  a.alSalir(() => eventos.push(['salió']));
  e.poner(pase('primero'), pase('nuevo', inicio + 180_000), invalida());
  assert.equal(await a.iniciar(), 'primero');
  comprobarPedido(e.pedidos[0], 'https://app.example/ingreso/renovar', {});
  assert.deepEqual(e.guiones, []);
  await e.avanzar(59_999);
  assert.equal(e.pedidos.length, 1);
  await e.avanzar(1);
  assert.equal(a.obtenerPase(), 'nuevo');
  assert.deepEqual(eventos, [['entró', 'primero']]);
  quitar();
  await e.avanzar(60_000);
  assert.equal(a.obtenerPase(), null);
  assert.deepEqual(eventos, [['entró', 'primero'], ['salió']]);
  assert.equal(e.alarmas.size, 0);
});

test('conserva la sesión ante 429, 503, un 401 distinto y un corte; el pase vencido no se entrega', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const eventos = [];
  a.alEntrar((valor) => eventos.push(valor));
  a.alSalir(() => eventos.push('salió'));
  e.poner(
    pase('vigente'), respuesta({}, 429, { 'Retry-After': '30' }),
    respuesta({}, 503, { 'Retry-After': new Date(inicio + 130_000).toUTCString() }),
    respuesta({ motivo: 'otro' }, 401), () => { throw new TypeError('sin red'); },
    pase('recuperado', inicio + 240_000),
  );
  await a.iniciar();
  await e.avanzar(60_000);
  assert.equal(e.pedidos.length, 2);
  assert.equal(a.obtenerPase(), 'vigente');
  await e.avanzar(29_999);
  assert.equal(e.pedidos.length, 2);
  await e.avanzar(1);
  assert.equal(e.pedidos.length, 3);
  await e.avanzar(30_000);
  assert.equal(a.obtenerPase(), null);
  assert.equal(e.pedidos.length, 3);
  assert.deepEqual(eventos, ['vigente']);
  await e.avanzar(10_000);
  assert.equal(e.pedidos.length, 4);
  await e.avanzar(30_000);
  assert.equal(e.pedidos.length, 6);
  assert.equal(a.obtenerPase(), 'recuperado');
  assert.deepEqual(eventos, ['vigente']);
  a.disponer();
  assert.equal(a.obtenerPase(), null);
  assert.equal(e.alarmas.size, 0);
});

test('no repite renovaciones manuales durante Retry-After ni rota dos veces entre pestañas', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente({ prefijo: '/ingreso/' });
  const inicioA = diferida();
  e.poner(() => inicioA.promise, respuesta({}, 429, { 'Retry-After': '10' }), pase('dos', inicio + 200_000));
  const renovaciones = [a.iniciar(), b.iniciar()];
  await vaciar();
  await e.avanzar(100);
  assert.equal(e.pedidos.length, 1);
  inicioA.resolve(pase('uno', inicio + 120_100));
  await vaciar();
  assert.equal(e.pedidos.length, 1, 'soltar el lock no debe adelantar el segundo POST');
  await e.entregar();
  assert.deepEqual(await Promise.all(renovaciones), ['uno', 'uno']);
  assert.equal(e.pedidos.length, 1);
  await e.avanzar(60_100);
  await e.entregar();
  assert.equal(e.pedidos.length, 2);
  assert.deepEqual(await Promise.all([a.iniciar(), b.iniciar()]), ['uno', 'uno']);
  await e.avanzar(9_999);
  assert.equal(e.pedidos.length, 2);
  await e.avanzar(101);
  await e.entregar();
  assert.equal(e.pedidos.length, 3);
  assert.equal(a.obtenerPase(), 'dos');
  assert.equal(b.obtenerPase(), 'dos');
  a.disponer();
  b.disponer();
  assert.equal(e.canales.size, 0);
  assert.equal(e.alarmas.size, 0);
});

test('cerrar espera el giro en vuelo, conserva la sesión y reintenta con el mismo pase', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const eventos = [];
  a.alEntrar((valor) => eventos.push(valor));
  a.alSalir(() => eventos.push('salió'));
  const pendiente = diferida();
  const antes = paseDe('antes');
  e.poner(pase(antes), () => pendiente.promise, respuesta({ motivo: 'cierre-no-confirmado' }, 503, { 'Retry-After': '7' }), cerrado());
  await a.iniciar();
  await e.avanzar(60_000);
  const cierre = observarCierre(a.cerrar());
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  pendiente.resolve(pase(paseDe('giro'), inicio + 180_000));
  await vaciar();
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/cerrar', { pase: antes });
  assert.equal(a.obtenerPase(), antes);
  assert.deepEqual(eventos, [antes]);
  await e.avanzar(6_999);
  assert.equal(e.pedidos.length, 3);
  await e.avanzar(1);
  assert.equal(cierre.estado, 'confirmado');
  assert.equal(e.pedidos.length, 4);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/cerrar', { pase: antes });
  assert.equal(a.obtenerPase(), null);
  assert.deepEqual(eventos, [antes, 'salió']);
  await e.avanzar(600_000);
  assert.equal(e.pedidos.length, 4);
});

test('cerrar espera también un ingreso en ventana ya enviado y descarta su pase tardío', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const entraron = [];
  a.alEntrar((valor) => entraron.push(valor));
  const pendiente = diferida();
  e.poner(respuesta({ nonce: 'desafío' }), () => pendiente.promise, cerrado(), respuesta({ nonce: 'nuevo' }));
  const mostrando = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await mostrando;
  const callback = e.configuraciones[0].callback;
  const ingreso = callback({ credential: 'comprobante' });
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  const cierre = observarCierre(a.cerrar());
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  pendiente.resolve(pase(paseDe('pase-anterior-al-cierre')));
  await ingreso;
  await vaciar();
  assert.equal(cierre.estado, 'confirmado');
  await callback({ credential: 'comprobante-tardío' });
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/cerrar', {});
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.equal(e.pedidos.length, 4);
  assert.equal(e.configuraciones.at(-1).nonce, 'nuevo');
  assert.deepEqual(entraron, []);
  assert.equal(a.obtenerPase(), null);
});

test('si falta coordinación, dos pestañas pueden renovar por la gracia del servidor', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const b = e.cliente();
  e.poner(pase('mismo'), pase('mismo'));
  assert.deepEqual(await Promise.all([a.iniciar(), b.iniciar()]), ['mismo', 'mismo']);
  assert.equal(e.pedidos.length, 2);
});

test('un cierre se propaga entre pestañas y los resultados anteriores no reabren la sesión', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente();
  const c = e.cliente({ prefijo: '/otra' });
  const uno = paseDe('uno');
  const giro = paseDe('giro');
  e.poner(pase(uno, inicio + 120_100), pase('independiente', inicio + 300_000), pase(giro, inicio + 180_000), cerrado());
  const eventos = [];
  b.alEntrar((valor) => eventos.push(valor));
  b.alSalir(() => eventos.push('salió'));
  const arrancandoA = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  await arrancandoA;
  const arrancandoC = c.iniciar();
  await vaciar();
  await e.avanzar(100);
  await arrancandoC;
  await e.entregar();
  assert.equal(b.obtenerPase(), uno);
  await e.avanzar(60_000);
  assert.equal(a.obtenerPase(), giro);
  assert.equal(b.obtenerPase(), uno);
  await cerrarConfirmado(b);
  await e.entregar();
  assert.equal(a.obtenerPase(), null);
  assert.equal(b.obtenerPase(), null);
  assert.equal(c.obtenerPase(), 'independiente');
  assert.deepEqual(eventos, [uno, 'salió']);
});

for (const perdido of [false, true]) {
  test(`una pestaña recupera el resultado con el lock libre y el aviso ${perdido ? 'perdido' : 'en cola'}`, async (t) => {
    const e = entorno(t, { coordinar: true });
    const a = e.cliente();
    const b = e.cliente();
    const eventos = [];
    b.alEntrar((valor) => eventos.push(valor));
    e.poner(pase('compartido'), pase('segunda-rotación'));
    const primera = a.iniciar();
    await vaciar();
    await e.avanzar(100);
    assert.equal(await primera, 'compartido');
    assert.equal(b.obtenerPase(), null);
    if (perdido) e.descartarCorreo();
    const segunda = b.iniciar();
    await vaciar();
    assert.equal(e.pedidos.length, 1);
    await e.entregar();
    assert.equal(await segunda, 'compartido');
    assert.equal(b.obtenerPase(), 'compartido');
    assert.deepEqual(eventos, ['compartido']);
    assert.equal(e.pedidos.length, 1);
  });
}

test('si no llega un resultado reciente al arrancar, el cliente consulta al servidor al vencer la espera', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  e.poner(pase('de-antes'), pase('de-la-cookie-actual'));
  const primero = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await primero, 'de-antes');
  await e.avanzar(1001);
  const b = e.cliente();
  const segundo = b.iniciar();
  await vaciar();
  await e.entregar();
  await e.avanzar(99);
  assert.equal(e.pedidos.length, 1);
  assert.equal(b.obtenerPase(), null);
  await e.avanzar(1);
  assert.equal(await segundo, 'de-la-cookie-actual');
  assert.equal(e.pedidos.length, 2);
});

test('un cierre remoto confirmado prevalece sobre el 403 tardío de un cierre local en reintento', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente();
  const rechazoTardio = diferida();
  const eventos = [];
  a.alSalir(() => eventos.push('salió'));
  const activo = paseDe('activo');
  e.poner(pase(activo), respuesta({}, 503, { 'Retry-After': '7' }), cerrado(), () => rechazoTardio.promise);
  const iniciando = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await iniciando, activo);
  await e.entregar();
  assert.equal(b.obtenerPase(), activo);
  const cierreLocal = a.cerrar().then(() => 'confirmado', () => 'rechazado');
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  assert.deepEqual(eventos, []);
  assert.equal(a.obtenerPase(), activo);
  await cerrarConfirmado(b);
  assert.equal(b.obtenerPase(), null);
  await e.avanzar(7_000);
  assert.equal(e.pedidos.length, 4);
  await e.entregar();
  assert.equal(a.obtenerPase(), null);
  assert.deepEqual(eventos, ['salió']);
  rechazoTardio.resolve(respuesta({ motivo: 'origen-no-permitido' }, 403));
  assert.equal(await cierreLocal, 'confirmado');
  assert.equal(a.obtenerPase(), null);
  assert.deepEqual(eventos, ['salió']);
  assert.equal(e.alarmas.size, 0);
});

test('disponer cancela el trabajo y no aplica una respuesta tardía', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const inicioA = diferida();
  e.poner(() => inicioA.promise);
  a.alEntrar(() => assert.fail('Cliente dispuesto'));
  const esperando = a.iniciar();
  await vaciar();
  a.disponer();
  assert.equal(e.pedidos[0].init.signal.aborted, true);
  inicioA.resolve(pase('tarde'));
  assert.equal(await esperando, null);
  assert.equal(a.obtenerPase(), null);
  assert.equal(e.alarmas.size, 0);
});

test('un nuevo tab respeta Retry-After vigente de otro tab aun después del primer segundo', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  e.poner(respuesta({}, 429, { 'Retry-After': '10' }), pase('nuevo'));
  const primera = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await primera, null);
  await e.avanzar(1500);
  const segunda = e.cliente().iniciar();
  await vaciar();
  await e.entregar();
  await e.avanzar(100);
  assert.deepEqual(e.pedidos.map((p) => p.url), ['https://app.example/ingreso/renovar']);
  assert.equal(await segunda, null);
});

test('un error de renovación más reciente no oculta un cierre confirmado en otra pestaña', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente();
  let salidas = 0;
  a.alSalir(() => { salidas++; });
  const activo = paseDe('activo');
  e.poner(pase(activo), cerrado(), respuesta({}, 503, { 'Retry-After': '7' }));
  const primera = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await primera, activo);
  await e.entregar();
  await e.avanzar(59_899);
  await cerrarConfirmado(b);
  assert.equal(b.obtenerPase(), null);
  await e.avanzar(200);
  assert.deepEqual(e.pedidos.map((p) => new URL(p.url).pathname), ['/ingreso/renovar', '/ingreso/cerrar', '/ingreso/renovar']);
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), salidas], [null, 1]);
});

test('un ingreso enviado se aplica una sola vez aunque se remonte el botón', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const pendiente = diferida();
  const valor = paseDe('ventana');
  const entradas = [];
  a.alEntrar((pase) => entradas.push(pase));
  e.poner(respuesta({ nonce: 'uno' }), () => pendiente.promise, respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const { callback } = e.configuraciones[0];
  const ingreso = callback({ credential: 'comprobante' });
  await vaciar();
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential: 'comprobante' });
  const nuevoNodo = nodo();
  await a.mostrarBoton(nuevoNodo);
  nuevoNodo.textContent = 'botón nuevo';
  pendiente.resolve(pase(valor));
  await ingreso;
  await callback({ credential: 'comprobante-tardío' });
  assert.equal(a.obtenerPase(), valor);
  assert.deepEqual(entradas, [valor]);
  assert.equal(nuevoNodo.textContent, 'botón nuevo');
  assert.equal(e.pedidos.length, 3);
});

test('un ingreso en ventana acepta un cuerpo entregado a los seis segundos', async (t) => {
  const e = entorno(t);
  const a = e.cliente(), cuerpo = diferida(), valor = paseDe('lento');
  const entradas = [];
  a.alEntrar((p) => entradas.push(p));
  e.poner(respuesta({ nonce: 'uno' }), { status: 200, ok: true, json: () => cuerpo.promise });
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  await e.avanzar(6_000);
  assert.equal(e.pedidos[1].init.signal.aborted, false);
  cuerpo.resolve(await pase(valor).json());
  await ingreso;
  assert.deepEqual([a.obtenerPase(), entradas, e.pedidos.length], [valor, [valor], 2]);
});

test('un ingreso con respuesta cortada recupera la cookie sin reenviar el comprobante', async (t) => {
  const e = entorno(t);
  const a = e.cliente(), valor = paseDe('recuperado');
  const entradas = [];
  a.alEntrar((p) => entradas.push(p));
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('Respuesta cortada'); }, pase(valor));
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  assert.equal(e.pedidos.length, 3);
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential: 'comprobante' });
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  await ingreso;
  assert.deepEqual([a.obtenerPase(), entradas], [valor, [valor]]);
});

for (const espera of ['local', 'remota', 'ninguna']) test(`T11 corrección: espera ${espera} y 409 sin efectos`, async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = espera === 'remota' ? e.cliente() : a;
  const anterior = paseDe('anterior'), eventos = [], demora = espera !== 'ninguna';
  e.poner(pase(anterior), ...(demora ? [respuesta({}, 429, { 'Retry-After': '10' })] : []), respuesta({ nonce: 'uno' }),
    () => { throw new TypeError('Respuesta cortada'); }, respuesta({ motivo: 'ingreso-no-confirmado' }, 409), respuesta({ nonce: 'dos' }));
  await iniciarCoordinado(e, b); await e.entregar();
  if (demora) { await e.avanzar(60_050); if (a === b) await e.entregar(); }
  const anuncios = t.mock.method([...e.canales][0], 'postMessage');
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  if (a !== b) { await vaciar(); assert.equal(e.pedidos.length, 4); await e.entregar(({ dato }) => dato.tipo !== 'esperar'); b.disponer(); }
  if (demora) { await e.avanzar(9_999); assert.equal(e.pedidos.length, 4); await e.avanzar(1); }
  await vaciar(); await e.avanzar(100); await ingreso;
  assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length, e.configuraciones.at(-1).nonce], [anterior, [], demora ? 6 : 5, 'dos']);
  assert.ok(anuncios.mock.calls.every(({ arguments: [aviso] }) => aviso.tipo === 'consultar'));
  comprobarPedido(e.pedidos.at(-2), 'https://app.example/ingreso/renovar', { intento: 'uno' });
});

for (const status of [401, 409]) test(`T17: un ${status} del intento no invalida otra sesión`, async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente();
  const otra = paseDe('otra', familiaB), salidas = [];
  for (const c of [a, b]) c.alSalir(() => salidas.push('salió'));
  e.poner(pase(otra), respuesta({ nonce: 'uno' }), () => { throw new TypeError('sin red'); },
    status === 401 ? invalida() : respuesta({ motivo: 'ingreso-no-confirmado' }, 409), respuesta({ nonce: 'dos' }));
  assert.equal(await iniciarCoordinado(e, a), otra);
  await e.entregar();
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100); await ingreso;
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), salidas], [otra, otra, []]);
  assert.deepEqual(e.pedidos.slice(1).map(({ cuerpo }) => cuerpo), [
    { modo: 'ventana' }, { credential: 'comprobante' }, { intento: 'uno' }, { modo: 'ventana' },
  ]);
  assert.equal(e.configuraciones.at(-1).nonce, 'dos');
});

test('T17: iniciar en paralelo espera su propia consulta a la cookie, no la respuesta del intento', async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente();
  const intento = diferida(), ordinaria = diferida(), entradas = [];
  const viejo = paseDe('viejo'), recuperado = paseDe('recuperado', familiaB), actual = paseDe('actual', familiaB);
  a.alEntrar((p) => entradas.push(p));
  e.poner(pase(viejo), respuesta({ nonce: 'uno' }), () => { throw new TypeError('sin red'); },
    () => intento.promise, () => ordinaria.promise);
  assert.equal(await iniciarCoordinado(e, b), viejo); // Se demora su aviso a A.
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  let resultado;
  const inicioManual = a.iniciar().then((valor) => { resultado = valor; });
  await e.entregar(({ dato }) => dato.tipo === 'renovado');
  assert.deepEqual([a.obtenerPase(), entradas, resultado, e.pedidos.length], [null, [], undefined, 4]);
  intento.resolve(pase(recuperado)); await ingreso;
  await e.avanzar(100);
  assert.equal(resultado, undefined);
  assert.equal(e.pedidos.length, 5);
  comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/renovar', {});
  ordinaria.resolve(pase(actual)); await inicioManual;
  assert.deepEqual([resultado, a.obtenerPase(), entradas], [actual, actual, [recuperado]]);
});

test('T17: el sondeo acota el cuerpo y reintenta el mismo nonce sin ocupar la cola ni el candado', async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente();
  const cuerpo = diferida(), entradas = [], valor = paseDe('recuperado', familiaB);
  a.alEntrar((p) => entradas.push(p));
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('sin red'); },
    { status: 200, ok: true, json: () => cuerpo.promise }, invalida(), cerrado(),
    respuesta({}, 503, { 'Retry-After': '3' }),
    respuesta({}, 429, { 'Retry-After': new Date(inicio + 14_000).toUTCString() }),
    () => { throw new TypeError('sin red'); }, pase(valor));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const { callback } = e.configuraciones[0], ingreso = callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  await e.avanzar(4_999);
  assert.equal(e.pedidos[2].init.signal.aborted, false);
  assert.equal(e.pedidos.length, 3);
  await e.avanzar(1);
  assert.equal(e.pedidos[2].init.signal.aborted, true);
  assert.deepEqual([e.pedidos.length, e.botones.length, entradas], [3, 1, []]);
  assert.equal(await iniciarCoordinado(e, a), null);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', {});
  await cerrarConfirmado(b);
  comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/cerrar', {});
  // Hasta cada límite no se hace un POST, aunque el lock ya esté libre.
  for (const [espera, cantidad] of [[900, 5], [3_000, 6], [4_700, 7], [8_000, 8]]) {
    await e.avanzar(espera - 1);
    assert.equal(e.pedidos.length, cantidad);
    await e.avanzar(101); // El turno incluye hasta 100 ms de consulta a las otras pestañas.
    assert.equal(e.pedidos.length, cantidad + 1);
    comprobarPedido(e.pedidos.at(-1), 'https://app.example/ingreso/renovar', { intento: 'uno' });
  }
  await ingreso;
  cuerpo.resolve(await pase(paseDe('tarde')).json()); await vaciar();
  await callback({ credential: 'comprobante' });
  assert.deepEqual([a.obtenerPase(), entradas, e.pedidos.length, e.botones.length], [valor, [valor], 9, 1]);
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential: 'comprobante' });
});

for (const fin of ['cierre local', 'cierre remoto', 'disponer']) test(`T17: ${fin} cancela la espera del sondeo`, async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente();
  const anterior = paseDe('anterior'), eventos = [];
  e.poner(pase(anterior), respuesta({ nonce: 'uno' }), () => { throw new TypeError('sin red'); },
    respuesta({}, 503, { 'Retry-After': '10' }), cerrado(), respuesta({ nonce: 'dos' }));
  assert.equal(await iniciarCoordinado(e, a), anterior);
  await e.entregar();
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const { callback } = e.configuraciones[0];
  let termino = false;
  const ingreso = callback({ credential: 'comprobante' }).then(() => { termino = true; });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  assert.deepEqual([termino, a.obtenerPase(), eventos, e.pedidos.length], [false, anterior, [], 4]);
  if (fin === 'disponer') a.disponer();
  else {
    await cerrarConfirmado(fin === 'cierre local' ? a : b);
    comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/cerrar', { pase: anterior });
    await e.entregar();
  }
  await vaciar();
  assert.equal(termino, true, 'cancela sin esperar el Retry-After');
  await ingreso;
  await callback({ credential: 'no se debe enviar' });
  await e.avanzar(10_000);
  assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length, e.alarmas.size],
    fin === 'disponer' ? [null, [], 4, 1] : [null, ['salió'], 6, 0]);
  if (fin !== 'disponer') assert.equal(e.configuraciones.at(-1).nonce, 'dos');
});

test('T11 corrección: 429 de ventana demora incluso el remontaje explícito sin sondear ni reenviar', async (t) => {
  const e = entorno(t), a = e.cliente(), contenedor = nodo();
  e.poner(respuesta({ nonce: 'uno' }), respuesta({}, 429, { 'Retry-After': '10' }), respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(contenedor); e.cargarGoogle(); await montaje;
  const { callback } = e.configuraciones[0], ingreso = callback({ credential: 'comprobante' });
  await vaciar();
  const remontaje = a.mostrarBoton(contenedor); void remontaje.catch(() => {});
  await e.avanzar(9_999);
  assert.deepEqual([e.pedidos.length, e.botones.length, a.obtenerPase()], [2, 1, null]);
  await e.avanzar(1);
  await Promise.all([ingreso, remontaje, callback({ credential: 'comprobante' })]);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.deepEqual([e.pedidos.length, e.configuraciones.at(-1).nonce], [3, 'dos']);
});

for (const recuperaB of [false, true]) {
  test(`un cierre confirmado demorado de A se aplica durante la recuperación del popup (${recuperaB ? 'con B' : 'sin B'})`, async (t) => {
    const e = entorno(t, { coordinar: true });
    const a = e.cliente(), otra = e.cliente();
    const pendiente = diferida(), anterior = paseDe('a'), nuevo = paseDe('b', familiaB);
    const eventos = [];
    a.alSalir(() => eventos.push('salió'));
    e.poner(pase(anterior), cerrado(), respuesta({ nonce: 'uno' }),
      () => { throw new TypeError('Respuesta cortada'); }, () => pendiente.promise,
      respuesta({ nonce: 'dos' }), respuesta({ nonce: 'tres' }));
    assert.equal(await iniciarCoordinado(e, a), anterior);
    await e.entregar();
    a.alEntrar((p) => eventos.push(p));
    await otra.cerrar();
    const montaje = a.mostrarBoton(nodo());
    e.cargarGoogle();
    await montaje;
    const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
    await vaciar(); await e.avanzar(100);
    assert.equal(e.pedidos.length, 5);
    comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/renovar', { intento: 'uno' });
    await a.mostrarBoton(nodo());
    const callbackDemorado = e.configuraciones[1].callback;
    await e.entregar(({ dato }) => dato.tipo === 'cerrado');
    assert.equal(a.obtenerPase(), null);
    assert.deepEqual(eventos, ['salió']);
    await callbackDemorado({ credential: 'no se debe enviar' });
    pendiente.resolve(recuperaB ? pase(nuevo) : invalida());
    await ingreso;
    await e.entregar();
    assert.equal(a.obtenerPase(), recuperaB ? nuevo : null);
    assert.deepEqual(eventos, recuperaB ? ['salió', nuevo] : ['salió']);
    assert.equal(e.pedidos.length, 7);
    comprobarPedido(e.pedidos[6], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
    assert.equal(e.configuraciones.at(-1).nonce, 'tres');
  });
}

test('el ingreso vence a los treinta segundos y sin cookie pide un desafío nuevo', async (t) => {
  const e = entorno(t);
  const a = e.cliente(), cuerpo = diferida();
  const entradas = [];
  a.alEntrar((p) => entradas.push(p));
  e.poner(respuesta({ nonce: 'uno' }), { status: 200, ok: true, json: () => cuerpo.promise },
    respuesta({ motivo: 'sesion-invalida' }, 401), respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  await e.avanzar(29_999);
  assert.equal(e.pedidos[1].init.signal.aborted, false);
  assert.equal(e.pedidos.length, 2);
  await e.avanzar(1);
  await ingreso;
  assert.equal(e.pedidos[1].init.signal.aborted, true);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.equal(e.configuraciones.at(-1).nonce, 'dos');
  cuerpo.resolve(await pase(paseDe('atrasado')).json());
  await vaciar();
  assert.deepEqual([a.obtenerPase(), entradas, e.pedidos.length], [null, [], 4]);
});

test('T28: un reloj del cliente adelantado más de la vigencia del pase no impide ingresar', async (t) => {
  // El reloj local está adelantado 16 minutos respecto del servidor: la
  // emisión (iat) y el vencimiento de un pase recién respondido quedan en el
  // pasado del reloj local. Compararlos con Date.now() a secas hace que la
  // respuesta de /ventana se lea como pase vencido, el ingreso queda como
  // «reintentar» y el sondeo de recuperación tampoco confirme nunca.
  const adelanto = 16 * 60_000;
  const primer = paseFiel('reloj-uno', (inicio - adelanto) / 1000);
  const giro = paseFiel('reloj-dos', (inicio + 840_000 - adelanto) / 1000);
  const e = entorno(t, { porDefecto: ({ url, cuerpo }) => !cuerpo.intento && url.endsWith('/renovar')
    ? respuesta(giro) : respuesta({}, 503, { 'Retry-After': '3' }) });
  const a = e.cliente();
  const entradas = [];
  a.alEntrar((p) => entradas.push(p));
  e.poner(respuesta({ nonce: 'desafío' }), respuesta(primer));
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  void e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  assert.equal(a.obtenerPase(), primer.pase, 'un pase recién respondido se leyó vencido por el reloj local adelantado');
  assert.deepEqual(entradas, [primer.pase]);
  // La vida restante se cuenta desde el vencimiento reanclado: renovar a
  // media vida (15 minutos menos 60 segundos) sin pedidos antes.
  await e.avanzar(839_999);
  assert.equal(e.pedidos.length, 2);
  await e.avanzar(1);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', {});
  assert.equal(a.obtenerPase(), giro.pase);
  assert.deepEqual(entradas, [primer.pase]);
  a.disponer();
});

for (const fase of ['fetch', 'cuerpo']) {
  test(`el plazo de renovación abarca ${fase} y libera el lock y el cierre local en cola`, async (t) => {
    const e = entorno(t, { coordinar: true });
    const a = e.cliente();
    const vigente = paseDe('antes');
    const pendiente = diferida();
    const eventos = [];
    a.alEntrar((pase) => eventos.push(pase));
    a.alSalir(() => eventos.push('salió'));
    e.poner(pase(vigente), () => fase === 'fetch' ? pendiente.promise
      : { ok: true, status: 200, json: () => pendiente.promise }, cerrado());
    const iniciar = a.iniciar();
    await vaciar();
    await e.avanzar(100);
    assert.equal(await iniciar, vigente);
    await e.avanzar(60_050); // Mitad de la vigencia restante más 100 ms de consulta.
    assert.equal(e.pedidos.length, 2);
    const cierre = observarCierre(a.cerrar());
    await e.avanzar(4_999);
    assert.equal(a.obtenerPase(), vigente);
    assert.equal(e.pedidos.length, 2);
    await e.avanzar(1);
    assert.equal(e.pedidos[1].init.signal.aborted, true);
    assert.equal(e.pedidos.length, 3);
    comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/cerrar', { pase: vigente });
    assert.equal(cierre.estado, 'confirmado');
    const tarde = pase(paseDe('resultado-tardío'), inicio + 200_000);
    pendiente.resolve(fase === 'fetch' ? tarde : await tarde.json());
    await vaciar();
    assert.equal(a.obtenerPase(), null);
    assert.deepEqual(eventos, [vigente, 'salió']);
    assert.equal(e.alarmas.size, 0);
  });
}

test('un cuerpo de renovación colgado conserva la sesión y deja recuperar el giro incierto', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const anterior = paseDe('anterior');
  const girado = paseDe('ya-girado');
  const eventos = [];
  a.alEntrar((pase) => eventos.push(pase));
  a.alSalir(() => eventos.push('salió'));
  e.poner(pase(anterior), { status: 200, ok: true, json: () => new Promise(() => {}) }, pase(girado, inicio + 200_000));
  assert.equal(await a.iniciar(), anterior);
  await e.avanzar(65_999);
  assert.equal(e.pedidos.length, 2);
  assert.equal(a.obtenerPase(), anterior);
  await e.avanzar(1);
  assert.equal(e.pedidos.length, 3);
  assert.equal(e.pedidos[1].init.signal.aborted, true);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', {});
  assert.equal(a.obtenerPase(), girado);
  assert.deepEqual(eventos, [anterior]);
});

test('A reintenta con su pase tras el ingreso de B por redirección y la confirmación tardía no toca B', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const paseA = paseDe('original');
  const paseB = paseDe('redirección', familiaB);
  const tarde = diferida();
  const eventos = [];
  a.alSalir(() => eventos.push('salió'));
  e.poner(pase(paseA), respuesta({ motivo: 'cierre-no-confirmado' }, 503, { 'Retry-After': '7' }), pase(paseB), () => tarde.promise);
  const iniciar = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await iniciar, paseA);
  const cierre = observarCierre(a.cerrar());
  await vaciar();
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/cerrar', { pase: paseA });
  await e.avanzar(1_001);
  const b = e.cliente();
  const vuelta = b.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await vuelta, paseB);
  await e.avanzar(5_899);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/cerrar', { pase: paseA });
  await e.entregar();
  assert.equal(a.obtenerPase(), paseB);
  tarde.resolve(cerrado());
  await vaciar();
  assert.equal(cierre.estado, 'confirmado');
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), eventos], [paseB, paseB, []]);
  assert.equal(e.pedidos.length, 4);
});

test('T29: adoptar la cuenta de otra pestaña avisa la salida y la entrada', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente(), b = e.cliente();
  const una = paseDe('una', familiaA, 'usuario-a');
  const otra = paseDe('otra', familiaB, 'usuario-b');
  const eventos = [];
  a.alEntrar((p) => eventos.push(['entró', p]));
  a.alSalir(() => eventos.push('salió'));
  e.poner(pase(una, inicio + 200_000), respuesta({ nonce: 'b' }), pase(otra, inicio + 200_000));
  await iniciarCoordinado(e, a);
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), eventos], [una, una, [['entró', una]]]);
  // Otro usuario ingresa en la pestaña B: la familia cambia y el pase que
  // comparte el canal pertenece a otra cuenta.
  const montaje = b.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const ingresoB = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  await e.entregar();
  await ingresoB;
  // A adopta la sesión de B: terminó una sesión y empezó otra, y la pestaña
  // lo anuncia; sin aviso seguiría enviando el pase de otra cuenta.
  assert.deepEqual([[a.obtenerPase(), b.obtenerPase()], eventos],
    [[otra, otra], [['entró', una], 'salió', ['entró', otra]]]);
});

for (const [caso, respuestaCierre] of [
  ['sin familia', () => respuesta({ estado: 'cerrado' })],
  ['otra familia', () => cerrado(familiaB)],
  ['estado distinto', () => respuesta({ estado: 'cierre-no-confirmado', familia: familiaA })],
  ['204 viejo', () => new Response(null, { status: 204 })],
  ['401 inválido', invalida],
  ['firma rechazada', () => respuesta({ motivo: 'cierre-no-confirmado' }, 401)],
]) {
  test(`una respuesta de cierre ${caso} no borra ni publica el pase`, async (t) => {
    const e = entorno(t, { coordinar: true });
    const a = e.cliente();
    const b = e.cliente();
    const paseA = paseDe('original');
    const eventos = [];
    for (const c of [a, b]) c.alSalir(() => eventos.push('salió'));
    e.poner(pase(paseA), respuestaCierre);
    const iniciar = a.iniciar();
    await vaciar();
    await e.avanzar(100);
    assert.equal(await iniciar, paseA);
    await e.entregar();
    let error;
    void a.cerrar().catch((e) => { error = e; });
    await vaciar();
    assert.equal(error?.message, errorCierre.message);
    comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/cerrar', { pase: paseA });
    await e.entregar();
    assert.deepEqual([a.obtenerPase(), b.obtenerPase(), eventos, e.pedidos.length], [paseA, paseA, [], 2]);
  });
}

for (const [caso, fallo] of [
  ['503', () => respuesta({ motivo: 'cierre-no-confirmado' }, 503, { 'Retry-After': '2' })],
  ['corte de red', () => { throw new TypeError('sin red'); }],
]) {
  test(`el cierre por cookie no reintenta ante ${caso}: podría revocar otra familia`, async (t) => {
    const e = entorno(t);
    const a = e.cliente();
    const salidas = [];
    a.alSalir(() => salidas.push('salió'));
    e.poner(fallo, cerrado(familiaB));
    let error;
    void a.cerrar().catch((e) => { error = e; });
    await e.avanzar(2_000);
    comprobarPedido(e.pedidos[0], 'https://app.example/ingreso/cerrar', {});
    assert.deepEqual([e.pedidos.length, a.obtenerPase(), salidas], [1, null, []]);
    assert.equal(error?.message, errorCierre.message);
  });
}

test('un aviso inválido demorado no confirma el cierre de un pase local vencido', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente();
  const valor = paseDe('vencido');
  const tarde = diferida();
  const eventos = [];
  a.alSalir(() => eventos.push('salió'));
  e.poner(pase(valor, inicio + 2_000), respuesta({}, 503, { 'Retry-After': '7' }), invalida(), () => tarde.promise);
  const iniciar = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await iniciar, valor);
  await e.entregar();
  await e.avanzar(1_900); // La invalidación de B sigue en cola.
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), e.pedidos.length], [null, null, 3]);
  let error;
  let confirmado = false;
  void a.cerrar().then(() => { confirmado = true; }, (e) => { error = e; });
  await vaciar();
  await e.entregar();
  assert.deepEqual([confirmado, error, eventos], [false, undefined, []]);
  tarde.resolve(respuesta({ motivo: 'cierre-no-confirmado' }, 401));
  await vaciar();
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/cerrar', { pase: valor });
  assert.deepEqual([confirmado, error?.message, eventos, e.pedidos.length], [false, errorCierre.message, [], 4]);
});

test('iniciar consulta la cookie tras invalidación e ignora un aviso anterior a la revalidación', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente();
  const b = e.cliente();
  const antiguo = paseDe('viejo');
  const nuevo = paseDe('vuelta', familiaB);
  const eventos = [];
  b.alEntrar((pase) => eventos.push(pase));
  b.alSalir(() => eventos.push('salió'));
  e.poner(pase(antiguo), invalida(), invalida(), pase(nuevo, inicio + 200_000));
  const inicioA = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await inicioA, antiguo);
  await e.entregar();
  await e.avanzar(60_050);
  await e.entregar();
  assert.equal(b.obtenerPase(), null);
  const avisoAnterior = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await avisoAnterior, null);
  await e.avanzar(1);
  const vuelta = b.iniciar();
  await e.entregar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await vuelta, nuevo);
  await e.entregar();
  assert.deepEqual([b.obtenerPase(), eventos, e.pedidos.length], [nuevo, [antiguo, 'salió', nuevo], 4]);
});

async function iniciarCoordinado(e, cliente) {
  const p = cliente.iniciar();
  await vaciar();
  await e.avanzar(100);
  return p;
}

test('la confirmación de C de A completa el cierre local de A aunque la pestaña que reintenta ya tenga a B', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente(), c = e.cliente();
  const viejo = paseDe('a'), nuevo = paseDe('b', familiaB);
  const salidas = [];
  a.alSalir(() => salidas.push('salió'));
  e.poner(pase(viejo), respuesta({}, 503, { 'Retry-After': '7' }), pase(nuevo), cerrado(), respuesta({}, 403));
  assert.equal(await iniciarCoordinado(e, a), viejo);
  await e.entregar();
  const cierre = observarCierre(a.cerrar());
  await vaciar();
  await e.avanzar(1_001);
  const b = e.cliente();
  assert.equal(await iniciarCoordinado(e, b), nuevo);
  assert.equal(c.obtenerPase(), viejo, 'C aún no recibió el giro de B');
  const cierreC = observarCierre(c.cerrar());
  await vaciar();
  assert.equal(cierreC.estado, 'confirmado');
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), salidas], [nuevo, nuevo, []]);
  assert.equal(cierre.estado, 'confirmado');
  await e.avanzar(5_899);
  assert.equal(e.pedidos.length, 4);
});

test('una tercera pestaña no acepta un pase anterior a un cierre confirmado que ya recibió', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente(), b = e.cliente(), c = e.cliente();
  const canalC = [...e.canales][2];
  const viejo = paseDe('a'), nuevo = paseDe('b', familiaB);
  const entradas = [];
  c.alEntrar((pase) => entradas.push(pase));
  e.poner(pase(viejo), cerrado());
  assert.equal(await iniciarCoordinado(e, a), viejo);
  await e.entregar(({ otro }) => otro !== canalC);
  assert.equal(b.obtenerPase(), viejo);
  const cierre = observarCierre(b.cerrar());
  await vaciar();
  assert.equal(cierre.estado, 'confirmado');
  // Fuentes distintas: C procesa primero el cierre de B, luego la renovación previa de A.
  await e.entregar(({ otro, dato }) => otro === canalC && dato.tipo === 'cerrado');
  await e.entregar();
  assert.deepEqual([c.obtenerPase(), entradas, e.pedidos.length], [null, [], 2]);
  e.poner(pase(nuevo));
  assert.equal(await iniciarCoordinado(e, e.cliente()), nuevo);
  await e.entregar();
  assert.deepEqual([c.obtenerPase(), entradas, e.pedidos.length], [nuevo, [nuevo], 3]);
});

test('un cierre confirmado en otra pestaña cancela el callback de un popup que aún no envió el ingreso', async (t) => {
  const e = entorno(t, { coordinar: true });
  const a = e.cliente(), otra = e.cliente();
  const entradas = [];
  const viejo = paseDe('a');
  e.poner(pase(viejo), respuesta({ nonce: 'uno' }), cerrado(), respuesta({ nonce: 'dos' }));
  assert.equal(await iniciarCoordinado(e, a), viejo);
  await e.entregar();
  a.alEntrar((p) => entradas.push(p));
  const montaje = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await montaje;
  const anterior = e.configuraciones[0].callback;
  await otra.cerrar();
  await e.entregar();
  await vaciar();
  let resuelto = false;
  void anterior({ credential: 'comprobante atrasado' }).then(() => { resuelto = true; });
  await vaciar();
  assert.deepEqual([a.obtenerPase(), entradas, e.pedidos.length, resuelto], [null, [], 4, true]);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.equal(e.configuraciones.at(-1).nonce, 'dos');
});

for (const [familia, aplica] of [[familiaB, true], [familiaA, false]]) {
  test(`el aviso atrasado de cierre de A solo descarta un ingreso remitido de la misma familia (${aplica ? 'B' : 'A'})`, async (t) => {
    const e = entorno(t, { coordinar: true });
    const a = e.cliente(), c = e.cliente();
    const viejo = paseDe('a'), nuevo = paseDe('nuevo', familia);
    const pendiente = diferida();
    e.poner(pase(viejo), cerrado(), respuesta({ nonce: 'uno' }), () => pendiente.promise,
      respuesta({ nonce: 'dos' }), respuesta({ nonce: 'tres' }));
    assert.equal(await iniciarCoordinado(e, a), viejo);
    await e.entregar();
    const entradas = [];
    a.alEntrar((pase) => entradas.push(pase));
    const cierre = observarCierre(c.cerrar());
    await vaciar();
    assert.equal(e.pedidos.length, 2);
    const montaje = a.mostrarBoton(nodo());
    e.cargarGoogle();
    await montaje;
    const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
    await vaciar();
    comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/ventana', { credential: 'comprobante' });
    await a.mostrarBoton(nodo());
    await e.entregar();
    pendiente.resolve(pase(nuevo));
    await ingreso;
    await e.entregar();
    assert.equal(cierre.estado, 'confirmado');
    assert.deepEqual([a.obtenerPase(), c.obtenerPase(), entradas, e.pedidos.length],
      aplica ? [nuevo, nuevo, [nuevo], 6] : [null, null, [], 6]);
    comprobarPedido(e.pedidos[5], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
    assert.equal(e.configuraciones.at(-1).nonce, 'tres');
  });
}

async function servidorConCookies() {
  const fake = await crearGoogleFalso({ ahora: () => Date.now() });
  const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const origen = 'https://app.example';
  const { atender } = crearServidorIngreso({ origenes: [origen], paginaRedireccion: '/', ahora: () => Date.now(),
    claveConexion: false, google: { cliente: fake.cliente, fetch: fake.fetch }, sesion: {
      almacen: crearAlmacenMemoria(), firma: { kid: 'local', privada: par.privateKey, publica: par.publicKey },
      claveSub: new Uint8Array(32).fill(3), claveRenovacion: new Uint8Array(32).fill(4),
    } });
  const jar = new Map();
  async function post(ruta, datos, otroJar = jar, cookiesAdicionales = '') {
    const form = datos instanceof URLSearchParams;
    const cookie = [...otroJar].map(([k, v]) => `${k}=${v}`).join('; ') + cookiesAdicionales;
    const r = await atender(new Request(`${origen}/ingreso/${ruta}`, { method: 'POST',
      headers: { Origin: origen, Cookie: cookie, ...(!form && { 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1' }) },
      body: form ? datos : JSON.stringify(datos) }));
    for (const linea of r.headers.getSetCookie()) {
      const [k, v] = linea.split(';')[0].split('=');
      if (/Max-Age=0/i.test(linea)) otroJar.delete(k); else otroJar.set(k, v);
    }
    return r;
  }
  async function login(modo, sub, otroJar = jar) {
    const desafio = await post('nonce', { modo }, otroJar);
    assert.equal(desafio.status, 200);
    const { nonce } = await desafio.json();
    const credential = await fake.comprobante({ cuerpo: { nonce, sub } });
    return modo === 'ventana' ? post(modo, { credential }, otroJar) : post(modo,
      new URLSearchParams({ credential, g_csrf_token: 'prueba' }), otroJar, '; g_csrf_token=prueba');
  }
  return { fake, jar, post, login, campo: '__Host-suti-renovacion' };
}

test('sin coordinación: redirección B sobrevive al cierre A, incluso al entregar el cuerpo a destiempo', async (t) => {
  const e = entorno(t);
  const { jar, post, login, campo } = await servidorConCookies();
  assert.equal((await login('ventana', 'a')).status, 200);
  const a = e.cliente();
  e.poner(() => post('renovar', {}));
  const original = await a.iniciar();
  assert.ok(original);
  const cookieA = jar.get(campo);
  const idA = JSON.parse(Buffer.from(original.split('.')[1], 'base64url')).familia;
  const primerCierre = diferida(), segundoCierre = diferida();
  const liberar = diferida();
  e.poner(async () => {
    primerCierre.resolve(await post('cerrar', e.pedidos.at(-1).cuerpo));
    return new Promise(() => {});
  }, async () => {
    segundoCierre.resolve(await post('cerrar', e.pedidos.at(-1).cuerpo));
    return liberar.promise;
  });
  const cierre = observarCierre(a.cerrar());
  const r1 = await primerCierre.promise;
  assert.equal(r1.status, 200);
  assert.equal(await r1.text(), JSON.stringify({ estado: 'cerrado', familia: idA }));
  assert.deepEqual(r1.headers.getSetCookie(), []);
  assert.equal((await login('redireccion', 'b')).status, 303);
  const cookieB = jar.get(campo);
  assert.notEqual(cookieB, cookieA);
  await e.avanzar(6_000);
  const r2 = await segundoCierre.promise;
  assert.equal(r2.status, 200);
  assert.equal(await r2.clone().text(), JSON.stringify({ estado: 'cerrado', familia: idA }));
  assert.deepEqual(r2.headers.getSetCookie(), []);
  assert.deepEqual(e.pedidos.slice(1).map((p) => p.init.body), Array(2).fill(JSON.stringify({ pase: original })));
  assert.equal(jar.get(campo), cookieB);
  liberar.resolve(r2);
  await vaciar();
  assert.equal(cierre.estado, 'confirmado');
  const muerta = await post('renovar', {}, new Map([[campo, cookieA]]));
  assert.equal(muerta.status, 401);
  assert.equal(await muerta.text(), '{"motivo":"sesion-invalida"}');
  assert.deepEqual(muerta.headers.getSetCookie(), []);
  assert.equal(jar.get(campo), cookieB);
  e.poner(() => post('renovar', {}));
  const nuevo = await a.iniciar();
  assert.ok(nuevo);
  assert.notEqual(JSON.parse(Buffer.from(nuevo.split('.')[1], 'base64url')).familia, idA);
});

test('S46/S47: un sondeo reintentado no sustituye un pase más nuevo de la misma familia', async (t) => {
  const e = entorno(t, { coordinar: true, porDefecto: () => respuesta({ nonce: 'dos' }) });
  const a = e.cliente(), b = e.cliente();
  const original = paseDe('original', familiaB), reciente = paseDe('renovado', familiaB);
  const entradas = [];
  a.alEntrar((p) => entradas.push(p));
  // T16 devuelve el pase original incluso si la cookie vigente ya giró.
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('respuesta cortada'); },
    respuesta({}, 503, { 'Retry-After': '4' }));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  await e.avanzar(1_100);
  e.poner(pase(reciente, inicio + 122_000), pase(original));
  const inicioB = b.iniciar(); await vaciar(); await e.avanzar(100);
  assert.equal(await inicioB, reciente);
  await e.entregar(({ dato }) => dato.tipo === 'renovado');
  assert.equal(a.obtenerPase(), reciente);
  await e.avanzar(3_000); await ingreso;
  assert.deepEqual([a.obtenerPase(), b.obtenerPase(), entradas], [reciente, reciente, [reciente]]);
});

test('S48: otro intento de la misma pestaña no adelanta un 429 de /renovar', async (t) => {
  let nonces = 0;
  const e = entorno(t, { porDefecto: ({ url, cuerpo }) => {
    if (url.endsWith('/nonce')) return respuesta({ nonce: `nonce-${++nonces}` });
    if (url.endsWith('/ventana')) throw new TypeError('respuesta cortada');
    if (cuerpo.intento === 'nonce-1') return respuesta({}, 429, { 'Retry-After': '10' });
    return respuesta({ motivo: 'ingreso-no-confirmado' }, 409);
  } });
  const a = e.cliente();
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const primero = e.configuraciones[0].callback({ credential: 'uno' });
  await vaciar();
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'nonce-1' });
  await a.mostrarBoton(nodo());
  const segundo = e.configuraciones.at(-1).callback({ credential: 'dos' });
  await vaciar();
  await e.avanzar(9_999);
  assert.deepEqual(e.pedidos.filter((p) => p.url.endsWith('/renovar')).map(({ cuerpo }) => cuerpo), [{ intento: 'nonce-1' }]);
  a.disponer(); await Promise.all([primero, segundo]);
});

test('S46/S47: un ingreso confirmado después del primer envío prevalece sobre su sondeo tardío', async (t) => {
  const e = entorno(t), a = e.cliente(), contenedor = nodo(), eventos = [];
  const antiguo = paseDe('primero'), nuevo = paseDe('segundo', familiaB);
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('respuesta cortada'); },
    respuesta({}, 503, { 'Retry-After': '2' }), respuesta({ nonce: 'dos' }), pase(nuevo), pase(antiguo));
  const montaje = a.mostrarBoton(contenedor); e.cargarGoogle(); await montaje;
  const primero = e.configuraciones[0].callback({ credential: 'primero' });
  await vaciar(); await a.mostrarBoton(contenedor);
  await e.configuraciones.at(-1).callback({ credential: 'segundo' });
  assert.deepEqual([a.obtenerPase(), eventos], [nuevo, [nuevo]]);
  await e.avanzar(1_999);
  assert.equal(e.pedidos.length, 5);
  await e.avanzar(1);
  await primero;
  comprobarPedido(e.pedidos[5], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length, e.botones.length], [nuevo, [nuevo], 6, 2]);
});

test('S46/S47: el aviso tardío de recuperación no degrada el pase de una pestaña que ya renovó', async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente();
  const antiguo = paseDe('original'), reciente = paseDe('renovado'), eventos = [];
  b.alEntrar((p) => eventos.push(p)); b.alSalir(() => eventos.push('salió'));
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('respuesta cortada'); },
    respuesta({}, 503, { 'Retry-After': '2' }), pase(reciente, inicio + 121_000), pase(antiguo));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'primero' });
  await vaciar(); await e.avanzar(100);
  assert.equal(await iniciarCoordinado(e, b), reciente);
  // A no recibe la renovación ordinaria de B antes de confirmar su sondeo.
  await e.avanzar(2_000); await ingreso;
  assert.equal(a.obtenerPase(), antiguo);
  await e.entregar(({ dato }) => dato.tipo === 'ingreso');
  assert.deepEqual([b.obtenerPase(), eventos, e.pedidos.length], [reciente, [reciente], 5]);
});

test('S48: una pestaña nueva consulta y respeta el 429 de /renovar aunque no oyera el aviso', async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente();
  const valor = paseDe('ordinario'), entradas = [];
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('respuesta cortada'); },
    respuesta({}, 429, { 'Retry-After': '10' }));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  const b = e.cliente(); b.alEntrar((p) => entradas.push(p));
  e.poner(pase(valor));
  const inicioB = b.iniciar(); await vaciar(); await e.entregar(); await e.avanzar(100);
  assert.equal(await inicioB, null);
  assert.deepEqual([e.pedidos.length, b.obtenerPase(), entradas], [3, null, []]);
  a.disponer(); await ingreso;
  await e.avanzar(9_899);
  assert.equal(e.pedidos.length, 3);
  await e.avanzar(101);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', {});
  assert.deepEqual([e.pedidos.length, b.obtenerPase(), entradas], [4, valor, [valor]]);
});

const enGracia = () => respuesta({ motivo: 'renovacion-en-gracia' }, 409);

for (const caso of ['sucesora', 'retirada', 'otra familia']) test(`T17 gracia: nueva lectura de la cookie ${caso}`, async (t) => {
  const sondeos = [], eventos = [];
  let original, retirada, sucesora, ajena;
  const e = entorno(t, { porDefecto: async ({ url, cuerpo }) => {
    const ruta = url.split('/').at(-1);
    if (ruta === 'ventana') {
      const entrada = await post(ruta, cuerpo);
      assert.equal(entrada.status, 200);
      original = await entrada.json();
      retirada = jar.get(campo);
      const jarGiro = new Map(jar);
      const giro = await post('renovar', {}, jarGiro);
      assert.equal(giro.status, 200);
      sucesora = jarGiro.get(campo);
      await e.avanzar(9_999);
      throw new TypeError('respuesta de ventana cortada');
    }
    if (ruta === 'renovar') {
      if (sondeos.length >= 2) return respuesta({ motivo: 'ingreso-no-confirmado' }, 409);
      const cookie = jar.get(campo);
      const r = await post(ruta, cuerpo);
      sondeos.push([cookie, r.status, await r.clone().text(), r.headers.getSetCookie()]);
      if (sondeos.length === 1) {
        if (caso !== 'retirada') jar.set(campo, caso === 'sucesora' ? sucesora : ajena);
        await e.avanzar(1); // El segundo pedido se procesa fuera de la gracia.
      }
      return r;
    }
    return post(ruta, cuerpo);
  } });
  const { fake, post, login, jar, campo } = await servidorConCookies();
  if (caso === 'otra familia') {
    const otroJar = new Map();
    assert.equal((await login('redireccion', 'otra', otroJar)).status, 303);
    ajena = otroJar.get(campo);
  }
  const a = e.cliente();
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const { nonce, callback } = e.configuraciones[0];
  const credential = await fake.comprobante({ cuerpo: { nonce, sub: 'original' } });
  await callback({ credential });
  assert.ok(retirada && sucesora && retirada !== sucesora);
  assert.deepEqual(sondeos, [[retirada, 409, '{"motivo":"renovacion-en-gracia"}', []],
    caso === 'sucesora' ? [sucesora, 200, JSON.stringify(original), []]
      : caso === 'retirada' ? [retirada, 401, '{"motivo":"sesion-invalida"}', []]
        : [ajena, 409, '{"motivo":"ingreso-no-confirmado"}', []]]);
  comprobarPedido(e.pedidos[1], 'https://app.example/ingreso/ventana', { credential });
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/renovar', { intento: nonce });
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', { intento: nonce, reconsulta: true });
  // Ni el sondeo ni el remontaje cambian, revocan o reemplazan la cookie vigente.
  const cookieVigente = caso === 'otra familia' ? ajena : caso === 'sucesora' ? sucesora : retirada;
  assert.equal(jar.get(campo), cookieVigente);
  assert.equal((await post('renovar', {}, new Map([...jar, [campo, sucesora]]))).status, 200);
  if (ajena) assert.equal((await post('renovar', {}, new Map(jar))).status, 200);
  await callback({ credential }); await e.avanzar(10_000);
  if (caso === 'sucesora') {
    assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length, e.botones.length], [original.pase, [original.pase], 4, 1]);
  } else {
    comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
    assert.notEqual(e.configuraciones.at(-1).nonce, nonce);
    assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length, e.botones.length], [null, [], 5, 2]);
  }
  assert.equal(e.pedidos[2].init.signal.aborted, false);
  assert.notEqual(e.pedidos[2].init.signal, e.pedidos[3].init.signal);
});

test('T17 gracia: la segunda lectura tiene su plazo de cinco segundos y su corte no abre una tercera', async (t) => {
  const e = entorno(t), a = e.cliente(), primero = diferida(), segundo = diferida(), eventos = [];
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('respuesta cortada'); },
    { status: 409, ok: false, json: () => primero.promise },
    { status: 200, ok: true, json: () => segundo.promise }, respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(4_000);
  primero.resolve(await enGracia().json()); await vaciar();
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', { intento: 'uno', reconsulta: true });
  await e.avanzar(4_999);
  assert.deepEqual([e.pedidos[3].init.signal.aborted, e.pedidos.length, a.obtenerPase(), eventos], [false, 4, null, []]);
  await e.avanzar(1);
  assert.equal(e.pedidos[3].init.signal.aborted, true);
  comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  await ingreso;
  segundo.resolve(await pase(paseDe('tarde')).json()); await e.avanzar(10_000);
  assert.deepEqual([e.pedidos.length, e.configuraciones.at(-1).nonce, a.obtenerPase(), eventos], [5, 'dos', null, []]);
});

test('T17 gracia: si hay un enfriamiento conocido al recibir el conflicto no programa otra lectura', async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente(), pendiente = diferida();
  e.poner(respuesta({}, 429, { 'Retry-After': '10' }), respuesta({ nonce: 'uno' }),
    () => { throw new TypeError('respuesta cortada'); }, () => pendiente.promise, respuesta({ nonce: 'dos' }));
  assert.equal(await iniciarCoordinado(e, b), null);
  const montaje = a.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  let termino = false;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' }).then(() => { termino = true; });
  await vaciar(); await e.avanzar(100);
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', { intento: 'uno' });
  await e.entregar(({ dato }) => dato.tipo === 'esperar');
  pendiente.resolve(enGracia()); await vaciar();
  comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.deepEqual([termino, e.pedidos.length, e.configuraciones.at(-1).nonce, a.obtenerPase()], [true, 5, 'dos', null]);
  a.disponer(); b.disponer(); await ingreso;
  await e.avanzar(10_000);
  assert.equal(e.pedidos.length, 5);
});

for (const conocido of [false, true]) test(`T17 corrección S48: iniciar tras invalidación con límite ${conocido ? 'conocido' : 'consultado'}`, async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente(), c = e.cliente();
  const viejo = paseDe('viejo'), nuevo = paseDe('vuelta', familiaB), entradas = [];
  a.alEntrar((p) => entradas.push(p));
  e.poner(invalida(), respuesta({ nonce: 'uno' }), () => { throw new TypeError('sin red'); },
    respuesta({}, 429, { 'Retry-After': '10' }), pase(viejo), pase(nuevo));
  assert.equal(await iniciarCoordinado(e, a), null);
  const montaje = b.mostrarBoton(nodo()); e.cargarGoogle(); await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar(); await e.avanzar(100);
  assert.equal(await iniciarCoordinado(e, c), viejo);
  if (conocido) await e.entregar(({ dato }) => dato.tipo === 'limite-renovar');
  let resultado;
  const vuelta = a.iniciar().then((p) => { resultado = p; });
  await vaciar(); await e.entregar(({ dato }) => dato.tipo === 'consultar' || dato.tipo === 'resultado');
  await e.avanzar(100);
  assert.deepEqual([e.pedidos.length, resultado, a.obtenerPase(), entradas], [5, undefined, null, []]);
  b.disponer(); await ingreso;
  await e.avanzar(9_799);
  assert.equal(e.pedidos.length, 5);
  await e.avanzar(1);
  assert.equal(e.pedidos.length, 5); // Al vencer el plazo se vuelve a consultar a las pestañas.
  await e.avanzar(100);
  comprobarPedido(e.pedidos[5], 'https://app.example/ingreso/renovar', {});
  await vuelta;
  assert.deepEqual([e.pedidos.length, resultado, a.obtenerPase(), entradas], [6, nuevo, nuevo, [nuevo]]);
});

for (const disponer of [false, true]) test(`T17 segundo plazo: iniciar vuelve a consultar al recobrar el candado${disponer ? ' y permite disponer' : ''}`, async (t) => {
  const e = entorno(t, { coordinar: true }), a = e.cliente(), b = e.cliente(), c = e.cliente();
  const [canalA] = e.canales;
  const mensajes = t.mock.method(canalA, 'postMessage');
  const viejo = paseDe('viejo'), nuevo = paseDe('vuelta', familiaB), eventos = [];
  a.alEntrar((p) => eventos.push(p)); a.alSalir(() => eventos.push('salió'));
  e.poner(invalida(), respuesta({}, 429, { 'Retry-After': '2' }), pase(viejo),
    respuesta({}, 429, { 'Retry-After': '3' }), pase(nuevo));
  assert.equal(await iniciarCoordinado(e, a), null);
  assert.equal(await iniciarCoordinado(e, b), null);
  let resultado;
  const vuelta = a.iniciar().then((p) => { resultado = p; });
  await vaciar(); await e.entregar(({ dato }) => dato.tipo === 'consultar' || dato.tipo === 'resultado');
  await e.avanzar(1_800);
  assert.equal(await iniciarCoordinado(e, c), viejo); // C obtiene el candado mientras A espera.
  await e.avanzar(99);
  assert.deepEqual([e.pedidos.length, resultado, a.obtenerPase(), eventos], [3, undefined, null, []]);
  await e.avanzar(101); // En el primer plazo, el temporizador de B toma el candado antes que A.
  comprobarPedido(e.pedidos[3], 'https://app.example/ingreso/renovar', {});
  assert.deepEqual([e.pedidos.length, b.obtenerPase()], [4, null]);
  await e.avanzar(400); // A recupera el candado. No entregamos los avisos espontáneos de B ni de C.
  const { id } = mensajes.mock.calls.at(-1).arguments[0];
  const respuestas = [];
  await e.entregar(({ otro, dato }) => {
    if (dato.tipo === 'consultar') return true;
    if (otro !== canalA || dato.tipo !== 'resultado') return false;
    if (dato.id === id) respuestas.push(dato.aviso.tipo);
    return true;
  });
  await e.avanzar(100);
  assert.deepEqual([e.pedidos.length, resultado, a.obtenerPase(), eventos], [4, undefined, null, []]);
  assert.deepEqual(respuestas.sort(), ['esperar', 'renovado']);
  b.disponer(); // El segundo plazo ya se conoce, sin depender de otro aviso de B.
  if (disponer) a.disponer();
  await e.avanzar(2_499);
  assert.equal(e.pedidos.length, 4);
  await e.avanzar(101); // Segundo vencimiento, más la consulta del nuevo turno.
  if (!disponer) comprobarPedido(e.pedidos[4], 'https://app.example/ingreso/renovar', {});
  await vuelta;
  assert.deepEqual([e.pedidos.length, resultado, a.obtenerPase(), eventos],
    disponer ? [4, null, null, []] : [5, nuevo, nuevo, [nuevo]]);
  assert.deepEqual(e.pedidos.map(({ cuerpo }) => cuerpo), Array(disponer ? 4 : 5).fill({}));
});

test('T32: si el remontaje falla, el contenedor avisa y el botón reintenta solo', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const contenedor = nodo();
  // Sin pase ni cierre: confusiones con una cancelación descartadas.
  const eventos = [];
  a.alSalir(() => eventos.push('salió'));
  a.alEntrar(() => eventos.push('entró'));
  // El desafío monta el botón; el comprobante se pierde en vuelo, el sondeo
  // no confirma y el remontaje dos veces falla antes de montar de nuevo.
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('Respuesta cortada'); },
    respuesta({ motivo: 'ingreso-no-confirmado' }, 409),
    respuesta({ motivo: 'rechazo' }, 403), respuesta({ motivo: 'rechazo' }, 403),
    respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(contenedor);
  e.cargarGoogle();
  await montaje;
  const ingreso = e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  // El remontaje queda reintentando: la promesa del callback termina solo con el
  // botón montado de nuevo o al agotar el resguardo, no antes.
  // Un remontaje que falla no deja la página muda: el motivo queda en el contenedor.
  assert.equal(contenedor.textContent, 'No se pudo preparar el ingreso con Google.');
  assert.deepEqual([a.obtenerPase(), eventos, e.pedidos.length], [null, [], 4]);
  // Y el cliente reintenta solo: el primer reintento falla y el segundo monta.
  await e.avanzar(999);
  assert.deepEqual([contenedor.textContent, e.pedidos.length, e.botones.length],
    ['No se pudo preparar el ingreso con Google.', 4, 1]);
  await e.avanzar(1);
  assert.deepEqual([contenedor.textContent, e.pedidos.length], ['No se pudo preparar el ingreso con Google.', 5]);
  await e.avanzar(1_999);
  assert.equal(e.pedidos.length, 5);
  await e.avanzar(1);
  await ingreso;
  comprobarPedido(e.pedidos.at(-1), 'https://app.example/ingreso/nonce', { modo: 'ventana' });
  assert.deepEqual([e.pedidos.length, e.botones.length, contenedor.textContent], [6, 2, '']);
});

test('el remontaje con éxito deja el botón montado en el contenedor', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const contenedor = nodo();
  // GIS dibuja el botón dentro del contenedor: escribir textContent después lo borra.
  let dibujado = false;
  let texto = '';
  Object.defineProperty(contenedor, 'textContent', {
    configurable: true, get: () => texto, set: (valor) => { texto = valor; dibujado = false; },
  });
  e.botones.push = (...nuevos) => { dibujado = true; return Array.prototype.push.apply(e.botones, nuevos); };
  e.poner(respuesta({ nonce: 'uno' }), () => { throw new TypeError('Respuesta cortada'); },
    respuesta({ motivo: 'ingreso-no-confirmado' }, 409), respuesta({ nonce: 'dos' }));
  const montaje = a.mostrarBoton(contenedor);
  e.cargarGoogle();
  await montaje;
  assert.equal(dibujado, true);
  await e.configuraciones[0].callback({ credential: 'comprobante' });
  await vaciar();
  assert.deepEqual([e.botones.length, texto, dibujado], [2, '', true]);
});
