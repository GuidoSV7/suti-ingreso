import assert from 'node:assert/strict';
import test from 'node:test';
import * as servidor from '../dist/servidor.js';

function pedido(cabeceras) {
  return new Request('https://api.example/ingreso/nonce', { headers: cabeceras });
}

test('Cloudflare: usa solo CF-Connecting-IP cuando contiene una única IP válida', () => {
  const resolver = servidor.claveConexionCloudflare;
  assert.equal(resolver(pedido({ 'CF-Connecting-IP': '192.0.2.1', 'X-Forwarded-For': '192.0.2.2' })), '192.0.2.1');
  assert.equal(resolver(pedido({ 'CF-Connecting-IP': '2001:0DB8:0:0::1' })), '2001:db8::1');
  assert.equal(resolver(pedido({ 'X-Forwarded-For': '192.0.2.2' })), undefined);
  for (const valor of ['', '192.0.2.1, 192.0.2.1', '192.0.2.1:443', '192.0.2.256', '127.1', '0x7f.0.0.1',
    'cliente.example', '[2001:db8::1]', 'fe80::1%eth0', '2001:::1']) {
    assert.equal(resolver(pedido({ 'CF-Connecting-IP': valor })), undefined, valor);
  }
});

test('X-Forwarded-For: cuenta desde la derecha y no se fía del prefijo del cliente', () => {
  const uno = servidor.crearClaveConexionXForwardedFor(1);
  const dos = servidor.crearClaveConexionXForwardedFor(2);
  const cabeceras = { 'X-Forwarded-For': 'no confiable, 2001:0DB8::1, 192.0.2.9' };
  assert.equal(uno(pedido(cabeceras)), '192.0.2.9');
  assert.equal(dos(pedido(cabeceras)), '2001:db8::1');
  assert.equal(dos(pedido({ 'X-Forwarded-For': '192.0.2.1, 192.0.2.9' })), '192.0.2.1');
  assert.equal(dos(pedido({ 'CF-Connecting-IP': '192.0.2.1' })), undefined);
  for (const valor of ['', '192.0.2.9', '192.0.2.1,', ',192.0.2.9', '192.0.2.1, desconocido',
    '192.0.2.1:443, 192.0.2.9', '192.0.2.1, 192.0.2.9,']) {
    assert.equal(dos(pedido({ 'X-Forwarded-For': valor })), undefined, valor);
  }
});

test('los resolvedores aceptan espacios HTTP, pero no NBSP en una dirección', () => {
  const dos = servidor.crearClaveConexionXForwardedFor(2);
  assert.equal(dos(pedido({
    'X-Forwarded-For': 'prefijo no confiable,\t192.0.2.4\t, 192.0.2.9',
  })), '192.0.2.4');
  assert.equal(dos(pedido({
    'X-Forwarded-For': '192.0.2.4\u00a0, 192.0.2.9',
  })), undefined);
  assert.equal(servidor.claveConexionCloudflare(pedido({
    'CF-Connecting-IP': '192.0.2.4\u00a0',
  })), undefined);
});

test('X-Forwarded-For: exige un número entero positivo y seguro de proxies', () => {
  for (const saltos of [undefined, 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '1']) {
    assert.throws(() => servidor.crearClaveConexionXForwardedFor(saltos), {
      name: 'RangeError', message: 'La cantidad de proxies de confianza debe ser un entero positivo seguro',
    });
  }
});
