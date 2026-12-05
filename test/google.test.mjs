import assert from 'node:assert/strict';
import test from 'node:test';
import { crearAlmacenMemoria } from '../dist/almacen.js';
import { crearVerificadorGoogle } from '../dist/google.js';
import { crearServidorIngreso } from '../dist/servidor.js';
import { codificarParte, crearGoogleFalso } from './falso-google.mjs';

const instante = 1_800_000_000_000;
const google = await crearGoogleFalso({ ahora: () => instante });
const correcto = { ok: true, persona: { sub: 'persona-google', correoVerificado: false } };
const rechazo = (motivo) => ({ ok: false, motivo });

function entorno() {
  let tiempo = instante;
  let responder = () => google.respuestaLlaves();
  let pedidos = 0;
  const nonces = new Set(['nonce-prueba']);
  const consumos = [];
  const validar = crearVerificadorGoogle({
    cliente: google.cliente,
    ahora: () => tiempo,
    fetch: async (url, opciones) => {
      assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
      pedidos++;
      return responder(opciones, pedidos);
    },
    consumirNonce: (nonce) => {
      consumos.push(nonce);
      return nonces.delete(nonce);
    },
  });
  return {
    validar, nonces, consumos,
    get pedidos() { return pedidos; },
    adelantar: (ms) => { tiempo += ms; },
    responderCon: (fn) => { responder = fn; },
  };
}

test('acepta los dos emisores y solo expone el correo verificado, sin sustituir sub', async () => {
  const e = entorno();
  const datos = { email: 'correo@example.test' };
  const primero = await google.comprobante({ cuerpo: { ...datos, email_verified: true } });
  const segundo = await google.comprobante({ cuerpo: {
    ...datos, iss: 'accounts.google.com', nonce: 'otro', email_verified: 'true',
  } });
  const sinCorreo = await google.comprobante({ cuerpo: { nonce: 'sin-correo', email_verified: true } });
  e.nonces.add('otro').add('sin-correo');
  assert.deepEqual(await e.validar(primero), { ok: true, persona: {
    ...correcto.persona, correoVerificado: true, correo: 'correo@example.test',
  } });
  assert.deepEqual(await e.validar(segundo), correcto);
  assert.deepEqual(await e.validar(sinCorreo), { ok: true, persona: { ...correcto.persona, correoVerificado: true } });
  assert.deepEqual(e.consumos, ['nonce-prueba', 'otro', 'sin-correo']);
  assert.equal(e.nonces.size, 0);
  assert.equal(e.pedidos, 1);
});

const casos = [
  ['otro cliente', 'destinatario-invalido', { cuerpo: { aud: 'otro' } }, 0],
  ['otro emisor', 'emisor-invalido', { cuerpo: { iss: 'https://otro.example' } }, 0],
  ['otra firma', 'firma-invalida', { firmarCon: 'ajena' }, 1],
  ['llave desconocida', 'llave-desconocida', { cabecera: { kid: 'desconocida' } }, 1],
  ['algoritmo cambiado', 'algoritmo-invalido', { cabecera: { alg: 'HS256' } }, 0],
  ['cuerpo cambiado', 'firma-invalida', ([h, , f]) =>
    `${h}.${codificarParte({ iss: 'accounts.google.com', aud: google.cliente,
      exp: instante / 1000 + 3600, sub: 'otra-persona', nonce: 'nonce-prueba' })}.${f}`, 1],
  ['sin firma', 'comprobante-invalido', ([h, p]) => `${h}.${p}.`, 0],
  ['firma de tamaño incorrecto', 'firma-invalida', ([h, p]) => `${h}.${p}.AA`, 1],
  ['vencido, justo al terminar el margen', 'vencimiento-invalido',
    { cuerpo: { exp: instante / 1000 - 30 } }, 0],
  ['sin vencimiento numérico', 'vencimiento-invalido', { cuerpo: { exp: '1800000100' } }, 0],
  ['sin sub aunque traiga correo verificado', 'sujeto-invalido',
    { cuerpo: { sub: undefined, email: 'correo@example.test', email_verified: true } }, 0],
  ['sin nonce', 'nonce-invalido', { cuerpo: { nonce: undefined } }, 0],
  ['nonce equivocado', 'nonce-invalido', { cuerpo: { nonce: 'otro' } }, 1, ['otro']],
  ['nonce vencido según el almacén', 'nonce-invalido',
    { cuerpo: { nonce: 'vencido' } }, 1, ['vencido']],
  ['sin identificador de llave', 'comprobante-invalido', { cabecera: { kid: null } }, 0],
  ['comprobante demasiado grande', 'comprobante-invalido', () => 'a'.repeat(16 * 1024 + 1), 0],
];

for (const [nombre, motivo, variante, pedidos, consumos = []] of casos) {
  test(`rechaza ${nombre} sin gastar el nonce válido`, async () => {
    const e = entorno();
    const token = typeof variante === 'function'
      ? variante((await google.comprobante()).split('.')) : await google.comprobante(variante);
    assert.deepEqual(await e.validar(token), rechazo(motivo));
    assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
    assert.deepEqual(e.consumos, consumos);
    assert.equal(e.pedidos, pedidos);
  });
}

test('admite el margen de reloj hasta justo antes de los 30 segundos', async () => {
  const e = entorno();
  e.adelantar(999);
  const token = await google.comprobante({ cuerpo: { exp: instante / 1000 - 29 } });
  assert.deepEqual(await e.validar(token), correcto);
  assert.deepEqual(e.consumos, ['nonce-prueba']);
  assert.equal(e.nonces.size, 0);
});

test('solo uno de dos comprobantes simultáneos puede consumir el mismo nonce', async () => {
  const e = entorno();
  const token = await google.comprobante();
  let liberar;
  e.responderCon(() => new Promise((resolve) => { liberar = resolve; }));
  const resultados = Promise.all([e.validar(token), e.validar(token)]);
  assert.equal(e.pedidos, 1);
  liberar(google.respuestaLlaves());
  const ambos = await resultados;
  assert.equal(ambos.filter((resultado) => resultado.ok).length, 1);
  assert.deepEqual(ambos.find((resultado) => resultado.ok), correcto);
  assert.deepEqual(ambos.find((resultado) => !resultado.ok), rechazo('nonce-invalido'));
  assert.deepEqual(e.consumos, ['nonce-prueba', 'nonce-prueba']);
  assert.equal(e.nonces.size, 0);
  assert.equal(e.pedidos, 1);
});

test('liga el nonce al consumidor indicado por el pedido, sin usar el predeterminado', async () => {
  const e = entorno();
  const token = await google.comprobante();
  const almacen = new Set(['nonce-prueba']);
  const ligados = [];
  assert.deepEqual(await e.validar(token, { consumirNonce: async (n) => {
    ligados.push(n);
    return almacen.delete(n);
  } }), correcto);
  assert.deepEqual(await e.validar(token, { consumirNonce: () => false }), rechazo('nonce-invalido'));
  assert.deepEqual(ligados, ['nonce-prueba']);
  assert.equal(almacen.size, 0);
  assert.deepEqual(e.consumos, []);
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
});

test('no lanza ni filtra errores del consumidor del nonce', async () => {
  const e = entorno();
  const token = await google.comprobante();
  const intentos = [];
  assert.deepEqual(await e.validar(token, { consumirNonce: async (nonce) => {
    intentos.push(nonce);
    throw new Error('detalle privado');
  } }), rechazo('verificacion-no-disponible'));
  assert.deepEqual(intentos, ['nonce-prueba']);
  assert.deepEqual(e.consumos, []);
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
});

test('calcula la vigencia de Cache-Control descontando Age', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ cacheControl: 'public, Max-Age="60"', edad: 20 }));
  const token = await google.comprobante();
  const usar = async () => { e.nonces.add('nonce-prueba'); assert.deepEqual(await e.validar(token), correcto); };
  await usar();
  e.adelantar(39_999);
  await usar();
  assert.equal(e.pedidos, 1);
  e.adelantar(1);
  await usar();
  assert.equal(e.pedidos, 2);
});

for (const [caso, cacheControl] of [['sin Cache-Control', null], ['sin max-age', 'public']]) {
  test(`S2: reutiliza las llaves durante 60 segundos ${caso}`, async () => {
    const e = entorno();
    e.responderCon(() => google.respuestaLlaves({ cacheControl }));
    async function ingresar(nonce, pedidos) {
      e.nonces.add(nonce);
      const token = await google.comprobante({ cuerpo: { nonce } });
      assert.deepEqual(await e.validar(token), correcto);
      assert.equal(e.pedidos, pedidos);
    }
    await ingresar('primero', 1);
    e.adelantar(59_999);
    await ingresar('antes', 1);
    e.adelantar(1);
    await ingresar('limite', 2);
    assert.deepEqual(e.consumos, ['primero', 'antes', 'limite']);
  });
}

test('no-cache explícito sigue exigiendo revalidar', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ cacheControl: 'no-cache' }));
  assert.deepEqual(await e.validar(await google.comprobante()), correcto);
  e.nonces.add('otro');
  assert.deepEqual(await e.validar(await google.comprobante({ cuerpo: { nonce: 'otro' } })), correcto);
  assert.equal(e.pedidos, 2);
});

test('trata no-store como max-age=60 con Age y vence en el límite', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ cacheControl: 'public, max-age=600, no-store', edad: 10 }));
  const token = await google.comprobante();
  assert.deepEqual(await e.validar(token), correcto);
  e.nonces.add('nonce-prueba');
  e.adelantar(49_999);
  assert.deepEqual(await e.validar(token), correcto);
  assert.equal(e.pedidos, 1);
  e.nonces.add('nonce-prueba');
  e.adelantar(1);
  assert.deepEqual(await e.validar(token), correcto);
  assert.equal(e.pedidos, 2);
});

test('refresca ante rotación y frena las llaves desconocidas sin frenar comprobantes buenos', async () => {
  const e = entorno();
  const token = await google.comprobante();
  const rotado = await google.comprobante({ cabecera: { kid: 'rotada' }, firmarCon: 'rotada' });
  const falsos = await Promise.all(['falso-a', 'falso-b', 'falso-c', 'falso-d'].map((kid) =>
    google.comprobante({ cabecera: { kid } })));
  assert.deepEqual(await e.validar(token), correcto);
  e.responderCon(() => google.respuestaLlaves({ kids: ['rotada'] }));
  e.nonces.add('nonce-prueba');
  assert.deepEqual(await e.validar(rotado), correcto);
  e.nonces.add('nonce-prueba');
  for (const falso of [token, ...falsos.slice(0, 3), token, ...falsos.slice(0, 3)]) {
    assert.deepEqual(await e.validar(falso), rechazo('llave-desconocida'));
  }
  assert.deepEqual(await e.validar(falsos[3]), rechazo('google-no-disponible'));
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
  assert.deepEqual(await e.validar(rotado), correcto);
  assert.equal(e.pedidos, 6);
  assert.deepEqual(e.consumos, Array(3).fill('nonce-prueba'));
  e.adelantar(30_000);
  let liberar;
  e.responderCon(() => new Promise((resolve) => { liberar = resolve; }));
  const pendiente = e.validar(falsos[0]);
  e.nonces.add('nonce-prueba');
  assert.deepEqual(await e.validar(rotado), correcto);
  liberar(google.respuestaLlaves({ kids: ['rotada'] }));
  assert.deepEqual(await pendiente, rechazo('llave-desconocida'));
  assert.equal(e.pedidos, 7);
  assert.deepEqual(e.consumos, Array(4).fill('nonce-prueba'));
  assert.equal(e.nonces.size, 0);
});

for (const demora of [0, 1_000]) {
  test(`un kid inexistente no impide verificar una llave recién publicada (${demora} ms)`, async () => {
    const e = entorno();
    e.responderCon(() => google.respuestaLlaves({ cacheControl: 'max-age=1' }));
    assert.deepEqual(await e.validar(await google.comprobante()), correcto);
    const falso = await google.comprobante({ cabecera: { kid: 'ausente' } });
    assert.deepEqual(await e.validar(falso), rechazo('llave-desconocida'));
    assert.equal(e.pedidos, 2);
    e.adelantar(demora);
    e.responderCon(() => google.respuestaLlaves({ kids: ['rotada'] }));
    const rotado = await google.comprobante({ cabecera: { kid: 'rotada' }, firmarCon: 'rotada' });
    e.nonces.add('nonce-prueba');
    assert.deepEqual(await e.validar(rotado), correcto);
    assert.equal(e.pedidos, 3);
    assert.equal(e.nonces.size, 0);
  });
}

test('no-store: un kid distinto y recién publicado fuerza un refresco', async () => {
  const e = entorno();
  let kids = ['principal'];
  e.responderCon(() => google.respuestaLlaves({ kids, cacheControl: 'no-store' }));
  const token = await google.comprobante({ cabecera: { kid: 'rotada' }, firmarCon: 'rotada' });
  const ausente = await google.comprobante({ cabecera: { kid: 'ausente' } });
  assert.deepEqual(await e.validar(ausente), rechazo('llave-desconocida'));
  assert.equal(e.pedidos, 1);
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
  kids = ['rotada'];
  assert.deepEqual(await e.validar(token), correcto);
  assert.equal(e.pedidos, 2);
  assert.deepEqual(e.consumos, ['nonce-prueba']);
});

test('REG-002: encontrar la llave no gasta el cupo de ausencias', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ cacheControl: 'no-cache' }));
  const token = await google.comprobante();
  for (let i = 0; i < 6; i++) {
    e.nonces.add('nonce-prueba');
    assert.deepEqual(await e.validar(token), correcto);
  }
  const ausente = await google.comprobante({ cabecera: { kid: 'ausente' } });
  assert.deepEqual(await e.validar(ausente), rechazo('llave-desconocida'));
  assert.equal(e.pedidos, 7);
  assert.deepEqual(e.consumos, Array(6).fill('nonce-prueba'));
});

test('no-store: A, A, B, C no impiden entrar y la descarga inicial no cuenta', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ cacheControl: 'no-store' }));
  const [a, b, c, d, f, g] = await Promise.all(['a', 'b', 'c', 'd', 'f', 'g'].map((kid) =>
    google.comprobante({ cabecera: { kid } })));
  for (const [token, pedidos] of [[a, 1], [a, 1], [b, 2], [c, 3], [d, 4], [f, 5]]) {
    assert.deepEqual(await e.validar(token), rechazo('llave-desconocida'));
    assert.equal(e.pedidos, pedidos);
  }
  assert.deepEqual(await e.validar(g), rechazo('google-no-disponible'));
  assert.deepEqual(await e.validar(await google.comprobante()), correcto);
  assert.equal(e.pedidos, 5);
  e.adelantar(5_000);
  assert.deepEqual(await e.validar(g), rechazo('llave-desconocida'));
  assert.equal(e.pedidos, 6);
  assert.deepEqual(e.consumos, ['nonce-prueba']);
});

test('R4-001: no-store, A, A, B y C, y después un ingreso válido sin otra descarga', async () => {
  const e = entorno();
  e.responderCon(() => google.respuestaLlaves({ kids: ['principal'], cacheControl: 'no-store' }));
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((kid) =>
    google.comprobante({ cabecera: { kid } })));
  for (const [token, pedidos] of [[a, 1], [a, 1], [b, 2], [c, 3]]) {
    assert.deepEqual(await e.validar(token), rechazo('llave-desconocida'));
    assert.equal(e.pedidos, pedidos);
  }
  assert.deepEqual(e.consumos, []);
  assert.deepEqual(await e.validar(await google.comprobante()), correcto);
  assert.equal(e.pedidos, 3);
  assert.deepEqual(e.consumos, ['nonce-prueba']);
});

test('R3-001: dos llaves ausentes en la misma descarga gastan un solo lugar del cupo', async () => {
  const e = entorno();
  assert.deepEqual(await e.validar(await google.comprobante()), correcto);
  const [a, b, c, d, f, g] = await Promise.all(['a', 'b', 'c', 'd', 'f', 'g'].map((kid) =>
    google.comprobante({ cabecera: { kid } })));
  let liberar;
  e.responderCon(() => new Promise((resolve) => { liberar = resolve; }));
  const ambas = Promise.all([e.validar(a), e.validar(b)]);
  assert.equal(e.pedidos, 2);
  liberar(google.respuestaLlaves());
  assert.deepEqual(await ambas, Array(2).fill(rechazo('llave-desconocida')));
  assert.equal(e.pedidos, 2);
  e.responderCon(() => google.respuestaLlaves());
  for (const [i, token] of [c, d, f].entries()) {
    assert.deepEqual(await e.validar(token), rechazo('llave-desconocida'));
    assert.equal(e.pedidos, 3 + i);
  }
  assert.deepEqual(await e.validar(g), rechazo('google-no-disponible'));
  assert.equal(e.pedidos, 5);
  assert.deepEqual(e.consumos, ['nonce-prueba']);
});

test('R4-002: acota la espera del almacén de nonces a tres segundos y no admite una respuesta tardía', async (t) => {
  const e = entorno();
  const token = await google.comprobante();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let iniciado;
  const inicioConsumo = new Promise((resolve) => { iniciado = resolve; });
  let resolverConsumo;
  const intentos = [];
  const validacion = e.validar(token, { consumirNonce(nonce) {
    intentos.push(nonce);
    iniciado();
    return new Promise((resolve) => { resolverConsumo = resolve; });
  } });
  const pendiente = Symbol('pendiente');
  const observar = () => Promise.race([validacion, new Promise((resolve) => setImmediate(() => resolve(pendiente)))]);
  await inicioConsumo;
  t.mock.timers.tick(2_999);
  assert.equal(await observar(), pendiente);
  t.mock.timers.tick(1);
  assert.deepEqual(await observar(), rechazo('verificacion-no-disponible'));
  resolverConsumo(true);
  assert.deepEqual(await validacion, rechazo('verificacion-no-disponible'));
  assert.deepEqual(intentos, ['nonce-prueba']);
  assert.deepEqual(e.consumos, []);
});

test('en una caída conserva las llaves vencidas por hasta seis horas, no indefinidamente', async () => {
  const e = entorno();
  const seisHoras = 6 * 3600_000;
  const token = await google.comprobante({ cuerpo: { exp: instante / 1000 + 7 * 3600 } });
  const desconocido = await google.comprobante({ cabecera: { kid: 'desconocida' } });
  assert.deepEqual(await e.validar(token), correcto);
  e.responderCon(() => { throw new Error('corte de red'); });
  e.nonces.add('nonce-prueba');
  e.adelantar(60_000);
  assert.deepEqual(await e.validar(token), correcto);
  assert.deepEqual(await e.validar(desconocido), rechazo('google-no-disponible'));
  assert.equal(e.pedidos, 2);
  e.nonces.add('nonce-prueba');
  e.adelantar(seisHoras - 1);
  assert.deepEqual(await e.validar(token), correcto);
  e.nonces.add('nonce-prueba');
  e.adelantar(1);
  assert.deepEqual(await e.validar(token), rechazo('google-no-disponible'));
  assert.equal(e.pedidos, 3);
  assert.deepEqual(e.consumos, Array(3).fill('nonce-prueba'));
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
});

test('limita el tamaño de la colección aunque no se anuncie Content-Length', async () => {
  const e = entorno();
  const llaves = await google.respuestaLlaves().json();
  e.responderCon(() => new Response(JSON.stringify({ ...llaves, relleno: 'x'.repeat(64 * 1024) })));
  assert.deepEqual(await e.validar(await google.comprobante()), rechazo('google-no-disponible'));
  assert.deepEqual(e.consumos, []);
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
  assert.equal(e.pedidos, 1);
});

test('T21: el arranque no descarga nada hasta que un comprobante necesita las llaves', async () => {
  const e = entorno();
  // Crear el verificador y empezar a servir no descarga: las llaves se piden solo cuando alguien las necesita.
  assert.equal(e.pedidos, 0);
  // Ninguna clase de rechazo temprano dispara una descarga ociosa.
  for (const [motivo, variante] of [
    ['comprobante-invalido', { cabecera: { kid: null } }],
    ['algoritmo-invalido', { cabecera: { alg: 'HS256' } }],
    ['emisor-invalido', { cuerpo: { iss: 'https://otro.example' } }],
    ['destinatario-invalido', { cuerpo: { aud: 'otro' } }],
    ['vencimiento-invalido', { cuerpo: { exp: instante / 1000 - 30 } }],
    ['sujeto-invalido', { cuerpo: { sub: undefined } }],
    ['nonce-invalido', { cuerpo: { nonce: undefined } }],
  ]) {
    assert.deepEqual(await e.validar(await google.comprobante(variante)), rechazo(motivo));
  }
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
  assert.equal(e.pedidos, 0);
  // El primer comprobante válido hace una sola descarga y la ventana de caché evita las demás.
  assert.deepEqual(await e.validar(await google.comprobante()), correcto);
  assert.equal(e.pedidos, 1);
  e.nonces.add('otro');
  assert.deepEqual(await e.validar(await google.comprobante({ cuerpo: { nonce: 'otro' } })), correcto);
  // Dos ingresos concurrentes dentro de la ventana de caché tampoco agregan descargas.
  e.nonces.add('tercero').add('cuarto');
  const pares = Promise.all([
    e.validar(await google.comprobante({ cuerpo: { nonce: 'tercero' } })),
    e.validar(await google.comprobante({ cuerpo: { nonce: 'cuarto' } })),
  ]);
  assert.deepEqual(await pares, [correcto, correcto]);
  assert.equal(e.pedidos, 1);
  assert.deepEqual(e.consumos, ['nonce-prueba', 'otro', 'tercero', 'cuarto']);
});

test('T21: servidor, desafio y primer ingreso: una sola descarga y nada más', async () => {
  const par = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  let descargas = 0;
  const servidor = crearServidorIngreso({
    origenes: ['https://app.example'],
    paginaRedireccion: '/',
    ahora: () => instante,
    claveConexion: false,
    google: {
      cliente: google.cliente,
      fetch: async (url) => {
        assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
        descargas++;
        return google.respuestaLlaves();
      },
    },
    sesion: {
      reloj: () => instante,
      firma: { kid: 'prueba-1', privada: par.privateKey, publica: par.publicKey },
      almacen: crearAlmacenMemoria(),
      extra: () => ({}),
      claveSub: new Uint8Array(32).fill(1),
      claveRenovacion: new Uint8Array(32).fill(2),
    },
  });
  const desafio = await servidor.atender(new Request('https://app.example/ingreso/nonce', {
    method: 'POST',
    headers: { Origin: 'https://app.example', 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1' },
    body: JSON.stringify({ modo: 'ventana' }),
  }));
  assert.equal(desafio.status, 200);
  const { nonce } = await desafio.json();
  const cookieDesafio = desafio.headers.getSetCookie()
    .find((cookie) => cookie.startsWith(`__Host-suti-nonce-${nonce}=`))
    ?.split(';')[0];
  assert.equal(descargas, 0);
  const ingreso = await servidor.atender(new Request('https://app.example/ingreso/ventana', {
    method: 'POST',
    headers: {
      Origin: 'https://app.example', 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1',
      Cookie: cookieDesafio,
    },
    body: JSON.stringify({ credential: await google.comprobante({ cuerpo: { nonce } }) }),
  }));
  assert.equal(ingreso.status, 200);
  // El primer ingreso válido paga una sola descarga y el minuto de caché cubre los ingresos siguientes.
  assert.equal(descargas, 1);
  // Renovar una sesión ya creada no vuelve a cargar llaves.
  const cookieRenovacion = ingreso.headers.getSetCookie()
    .find((cookie) => cookie.startsWith('__Host-suti-renovacion='))
    ?.split(';')[0];
  const renovado = await servidor.atender(new Request('https://app.example/ingreso/renovar', {
    method: 'POST',
    headers: {
      Origin: 'https://app.example', 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1',
      Cookie: cookieRenovacion,
    },
    body: '{}',
  }));
  assert.equal(renovado.status, 200);
  assert.equal(descargas, 1);
});

test('acota la espera compartida por un fetch colgado y permite descargar después', { timeout: 10_000 }, async () => {
  const e = entorno();
  let resolverViejo;
  let signal;
  const token = await google.comprobante();
  e.responderCon((opciones) => {
    signal = opciones.signal;
    return new Promise((resolve) => { resolverViejo = resolve; });
  });
  const resultados = Promise.all([e.validar(token), e.validar(token)]);
  assert.deepEqual(await resultados, Array(2).fill(rechazo('google-no-disponible')));
  assert.equal(signal.aborted, true);
  assert.equal(e.pedidos, 1);
  assert.deepEqual(e.consumos, []);
  assert.deepEqual(e.nonces, new Set(['nonce-prueba']));
  e.adelantar(5_000);
  e.responderCon(() => google.respuestaLlaves());
  assert.deepEqual(await e.validar(token), correcto);
  let confirmarDescarte;
  const descartada = new Promise((resolve) => { confirmarDescarte = resolve; });
  const tardia = new ReadableStream({ cancel: confirmarDescarte });
  resolverViejo(new Response(tardia));
  await descartada;
  e.nonces.add('nonce-prueba');
  assert.deepEqual(await e.validar(token), correcto);
  assert.equal(e.pedidos, 2);
});
