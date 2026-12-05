import assert from 'node:assert/strict';
import test from 'node:test';
import * as ingreso from '@suti/ingreso';
import * as servidor from '@suti/ingreso/servidor';
import { crearIngreso } from '@suti/ingreso/navegador';

test('S53: raíz y subruta de servidor ofrecen las mismas funciones públicas sin rutas a dist', () => {
  // Comparación estructural: misma forma de exports, sin exigir identidad del módulo.
  assert.deepEqual(Object.keys(ingreso).sort(), Object.keys(servidor).sort());
  for (const api of [ingreso, servidor]) {
    for (const nombre of ['crearServidorIngreso', 'crearVerificadorGoogle', 'crearRutas', 'crearSesiones',
      'crearAlmacenMemoria', 'crearAlmacenNoncesMemoria', 'crearAlmacenSQLite', 'crearVerificadorPases',
      'claveConexionCloudflare', 'crearClaveConexionXForwardedFor']) assert.equal(typeof api[nombre], 'function', nombre);
  }
  assert.equal(typeof crearIngreso, 'function');
});

test('S54: montar el servidor y consultar JWKS no programa la depuración del almacén', async (t) => {
  const depurar = t.mock.fn(() => assert.fail('el anfitrión programa depurar'));
  const setInterval = t.mock.method(globalThis, 'setInterval', () => assert.fail('intervalo de fondo'));
  const setTimeout = t.mock.method(globalThis, 'setTimeout', () => assert.fail('alarma de fondo'));
  const { publicKey: publica, privateKey: privada } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const { atender } = servidor.crearServidorIngreso({
    origenes: ['https://evento.example'], paginaRedireccion: '/', claveConexion: false,
    google: { cliente: 'falso' }, sesion: {
      almacen: { ...servidor.crearAlmacenMemoria(), depurar }, firma: { kid: 'prueba', publica, privada },
      claveSub: new Uint8Array(32), claveRenovacion: new Uint8Array(32),
    },
  });
  const respuesta = await atender(new Request('https://evento.example/.well-known/jwks.json'));
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).keys[0].kid, 'prueba');
  assert.deepEqual([depurar, setInterval, setTimeout].map((fn) => fn.mock.callCount()), [0, 0, 0]);
});
