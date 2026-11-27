import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adaptarNode } from '../ejemplo/http.mjs';

test('el puente conserva el cuerpo, el origen configurado y las cookies separadas', async (t) => {
  const servidor = createServer(adaptarNode('https://ingreso.example', async (req, conexion) => {
    assert.equal(req.url, 'https://ingreso.example/ingreso/ventana?modo=demo');
    assert.equal(req.headers.get('origin'), 'https://ingreso.example');
    assert.equal(req.method, 'POST');
    assert.equal(await req.text(), '{"credential":"prueba"}');
    assert.equal(conexion, '127.0.0.1');
    const headers = new Headers();
    headers.append('Set-Cookie', 'una=1; Path=/');
    headers.append('Set-Cookie', 'otra=2; Path=/');
    return new Response(null, { status: 303, headers });
  }));
  servidor.listen(0, '127.0.0.1');
  t.after(() => servidor.close());
  await once(servidor, 'listening');
  const respuesta = await fetch(`http://127.0.0.1:${servidor.address().port}/ingreso/ventana?modo=demo`, {
    method: 'POST', headers: { Origin: 'https://ingreso.example' }, body: '{"credential":"prueba"}',
  });
  assert.equal(respuesta.status, 303);
  assert.deepEqual(respuesta.headers.getSetCookie(), ['una=1; Path=/', 'otra=2; Path=/']);
  assert.equal(await respuesta.text(), '');
});

test('el puente no acepta una URL que reemplace el origen público', async () => {
  const adaptar = adaptarNode('https://ingreso.example', () => assert.fail('no debe despachar'));
  const cabeceras = new Map();
  const salida = { setHeader: (clave, valor) => cabeceras.set(clave, valor), end() {} };
  await adaptar({ url: '//otro.example/ingreso/renovar' }, salida);
  assert.equal(salida.statusCode, 400);
  assert.equal(cabeceras.get('Cache-Control'), 'no-store');
});
