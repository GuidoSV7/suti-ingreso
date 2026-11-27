import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crearIngreso } from '../dist/navegador.js';

const inicio = 1_800_000_000_000;
const respuesta = (dato, status = 200, headers) => Response.json(dato, { status, headers });
const pase = (texto, ms = inicio + 120_000) => respuesta({ pase: texto, vence: ms / 1000 });
const invalida = () => respuesta({ motivo: 'sesion-invalida' }, 401);
const cerrado = () => new Response(null, { status: 204 });
function diferida() {
  let resolve;
  const promise = new Promise((resolver) => { resolve = resolver; });
  return { promise, resolve };
}
const vaciar = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

function entorno(t, { agente = 'Chrome Android', coordinar = false } = {}) {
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
        if (otro !== this && otro.nombre === this.nombre) correo.push(() => otro.onmessage?.({ data: structuredClone(dato) }));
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
    entregar: async () => { while (correo.length) correo.shift()(); await vaciar(); },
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
  assert.deepEqual(pedido.cuerpo, cuerpo);
}

const nodo = () => ({ textContent: '', replaceChildren() {} });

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

test('cerrar espera los pedidos en vuelo, no reaplica sus pases y conserva la sesión hasta el 204', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const eventos = [];
  a.alEntrar((valor) => eventos.push(valor));
  a.alSalir(() => eventos.push('salió'));
  const pendiente = diferida();
  e.poner(pase('antes'), () => pendiente.promise, respuesta({}, 503, { 'Retry-After': '7' }), cerrado());
  await a.iniciar();
  await e.avanzar(60_000);
  const cerrar = a.cerrar();
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  pendiente.resolve(pase('viejo', inicio + 180_000));
  await vaciar();
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/cerrar', {});
  assert.equal(a.obtenerPase(), 'antes');
  assert.deepEqual(eventos, ['antes']);
  await e.avanzar(6_999);
  assert.equal(e.pedidos.length, 3);
  await e.avanzar(1);
  await cerrar;
  assert.equal(e.pedidos.length, 4);
  assert.equal(a.obtenerPase(), null);
  assert.deepEqual(eventos, ['antes', 'salió']);
  await e.avanzar(600_000);
  assert.equal(e.pedidos.length, 4);
});

test('cerrar espera también un ingreso en ventana ya enviado y descarta su pase tardío', async (t) => {
  const e = entorno(t);
  const a = e.cliente();
  const entraron = [];
  a.alEntrar((valor) => entraron.push(valor));
  const pendiente = diferida();
  e.poner(respuesta({ nonce: 'desafío' }), () => pendiente.promise, cerrado());
  const mostrando = a.mostrarBoton(nodo());
  e.cargarGoogle();
  await mostrando;
  const callback = e.configuraciones[0].callback;
  const ingreso = callback({ credential: 'comprobante' });
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  const cierre = a.cerrar();
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  pendiente.resolve(pase('pase-anterior-al-cierre'));
  await Promise.all([ingreso, cierre]);
  await callback({ credential: 'comprobante-tardío' });
  comprobarPedido(e.pedidos[2], 'https://app.example/ingreso/cerrar', {});
  assert.equal(e.pedidos.length, 3);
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
  e.poner(pase('uno', inicio + 120_100), pase('independiente', inicio + 300_000), pase('tardío', inicio + 180_000), cerrado());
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
  assert.equal(b.obtenerPase(), 'uno');
  await e.avanzar(60_000);
  assert.equal(a.obtenerPase(), 'tardío');
  assert.equal(b.obtenerPase(), 'uno');
  await b.cerrar();
  await e.entregar();
  assert.equal(a.obtenerPase(), null);
  assert.equal(b.obtenerPase(), null);
  assert.equal(c.obtenerPase(), 'independiente');
  assert.deepEqual(eventos, ['uno', 'salió']);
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
  e.poner(pase('activo'), respuesta({}, 503, { 'Retry-After': '7' }), cerrado(), () => rechazoTardio.promise);
  const iniciando = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await iniciando, 'activo');
  await e.entregar();
  assert.equal(b.obtenerPase(), 'activo');
  const cierreLocal = a.cerrar().then(() => 'confirmado', () => 'rechazado');
  await vaciar();
  assert.equal(e.pedidos.length, 2);
  assert.deepEqual(eventos, []);
  assert.equal(a.obtenerPase(), 'activo');
  await b.cerrar();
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
  e.poner(pase('activo'), cerrado(), respuesta({}, 503, { 'Retry-After': '7' }));
  const primera = a.iniciar();
  await vaciar();
  await e.avanzar(100);
  assert.equal(await primera, 'activo');
  await e.entregar();
  await e.avanzar(59_899);
  await b.cerrar();
  assert.equal(b.obtenerPase(), null);
  await e.avanzar(200);
  assert.deepEqual(e.pedidos.map((p) => new URL(p.url).pathname), ['/ingreso/renovar', '/ingreso/cerrar', '/ingreso/renovar']);
  await e.entregar();
  assert.deepEqual([a.obtenerPase(), salidas], [null, 1]);
});
