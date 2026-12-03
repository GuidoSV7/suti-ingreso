import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test } from 'node:test';
import { crearServidorEjemplo } from '../ejemplo/servidor.mjs';

const hora = 3_600_000;

test('S54: volver a escuchar durante el drenaje conserva una sola depuración y la cancela al cerrar', { timeout: 5_000 }, async (t) => {
  const pendientes = new Map();
  const programar = globalThis.setInterval;
  const cancelar = globalThis.clearInterval;
  t.mock.method(globalThis, 'setInterval', (fn, plazo, ...args) => {
    if (plazo !== hora) return programar(fn, plazo, ...args);
    const id = { unref: t.mock.fn(() => id) };
    pendientes.set(id, fn);
    return id;
  });
  t.mock.method(globalThis, 'clearInterval', (id) => {
    if (!pendientes.delete(id)) cancelar(id);
  });
  let instante = 1_800_000_000_000;
  const reloj = t.mock.fn(() => instante);
  const { servidor, escuchar } = await crearServidorEjemplo({ origen: 'https://montaje.example.test', proxy: true,
    clienteGoogle: 'prueba.apps.googleusercontent.com', ahora: reloj });
  t.after(() => { if (servidor.listening) servidor.close(); });
  assert.equal(pendientes.size, 0);
  const primera = await escuchar(0);
  assert.equal(pendientes.size, 1);
  const [alarmaInicial] = pendientes.keys();
  assert.equal(alarmaInicial.unref.mock.callCount(), 1);
  const aceptada = once(servidor, 'connection');
  const cliente = connect(primera.port, '127.0.0.1');
  t.after(() => cliente.destroy());
  const [socket] = await aceptada;
  const socketCerrado = once(socket, 'close');
  servidor.close();
  assert.equal(servidor.listening, false);
  assert.equal(socket.destroyed, false, 'el cierre sigue esperando la conexión anterior');
  const lecturasAntesDelDrenaje = reloj.mock.callCount();
  for (const depurar of pendientes.values()) depurar();
  const lecturasDuranteElDrenaje = reloj.mock.callCount() - lecturasAntesDelDrenaje;

  const segunda = await escuchar(0);
  assert.equal(socket.destroyed, false, 'se reabrió antes de terminar el drenaje');
  assert.equal(pendientes.size, 1, 'reescuchar no duplica la tarea periódica');
  const respuesta = await fetch(`http://127.0.0.1:${segunda.port}/configuracion.json`, { headers: { Connection: 'close' } });
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await respuesta.json(), { clienteGoogle: 'prueba.apps.googleusercontent.com' });
  cliente.destroy();
  await socketCerrado;
  assert.equal(servidor.listening, true);
  assert.equal(pendientes.size, 1, 'terminar el drenaje anterior no cancela la depuración de la escucha vigente');
  const lecturas = reloj.mock.callCount();
  instante += hora;
  for (const depurar of pendientes.values()) depurar();
  assert.equal(reloj.mock.callCount(), lecturas + 1);
  assert.equal(reloj.mock.calls.at(-1).result, instante);
  const ultimoCierre = once(servidor, 'close');
  servidor.close();
  await ultimoCierre;
  assert.equal(pendientes.size, 0, 'ninguna depuración debe sobrevivir al cierre final');
  assert.equal(lecturasDuranteElDrenaje, 0, 'no se depura mientras solo quedan conexiones en drenaje');
});
