// Prueba Compose y las comprobaciones de imagen del ejemplo.
//
// Qué instala necesita: Docker Engine con el plugin de Compose integrado,
// invocado como `docker compose` (una sola palabra), como lo traen Docker
// Desktop y los paquetes oficiales de Docker. El binario aparte
// `docker-compose` de la versión 1 no sirve: la prueba corre
// `docker --config /var/empty --host unix:///var/run/docker.sock compose ...`.
// El socket tiene que estar en `/var/run/docker.sock`.
//
// Arranque explícito contra `CMD` del Dockerfile:
// - La prueba de Compose (`SUTI_PRUEBA_COMPOSE=1` para activarla) no construye
//   ni ejecuta la imagen; solo valida la declaración con `docker compose config`
//   y el arranque con estrés de la variable.
// - La prueba de la imagen tampoco usa el contenedor: levanta el servidor
//   del ejemplo llamando al binario explícitamente de Node (`node
//   ejemplo/servidor.mjs`) en el anfitrión, no dentro del contenedor. Así
//   que ninguna de las dos prueba el arranque con `CMD` del Dockerfile
//   (`["node", "ejemplo/servidor.mjs"]`): ese queda para una corrida manual
//   del compose.
// - Ninguna de las dos se corre por defecto: la de Compose se activa con
//   `SUTI_PRUEBA_COMPOSE=1`; la de la imagen pide que `node --test` la
//   invoque con `-` como `argv[1]` (la prueba salta su condición si eso
//   no se cumple).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const origen = 'https://ingreso.example';
const cliente = 'prueba-contenedor.apps.googleusercontent.com';
const configuracion = { GOOGLE_CLIENT_ID: cliente, SUTI_ORIGEN: origen };

function compose(entorno) {
  const resultado = spawnSync('docker', [
    '--config', '/var/empty', '--host', 'unix:///var/run/docker.sock', 'compose',
    '--env-file', '/dev/null', '-f', 'ejemplo/compose.yaml', 'config', '--format', 'json',
  ], { env: { PATH: process.env.PATH, ...entorno }, encoding: 'utf8', timeout: 10_000 });
  assert.ifError(resultado.error);
  return resultado;
}

test('Compose requiere configuración, usa la red del host y no publica puertos', {
  skip: process.env.SUTI_PRUEBA_COMPOSE !== '1',
}, () => {
  const resultado = compose(configuracion);
  assert.equal(resultado.status, 0, resultado.stderr);
  assert.equal(resultado.stderr, '');
  const { services: { ingreso } } = JSON.parse(resultado.stdout);
  assert.equal(ingreso.network_mode, 'host');
  assert.equal(ingreso.read_only, true);
  assert.deepEqual(ingreso.cap_drop, ['ALL']);
  assert.deepEqual(ingreso.security_opt, ['no-new-privileges:true']);
  assert.equal(ingreso.init, true);
  assert.equal(ingreso.pull_policy, 'never');
  assert.equal(ingreso.build.dockerfile, 'ejemplo/Dockerfile');
  assert.equal(ingreso.ports, undefined);
  assert.equal(ingreso.volumes, undefined);
  assert.equal(ingreso.secrets, undefined);
  // Compose representa con null una variable a resolver que no se inyecta si está ausente.
  assert.deepEqual(ingreso.environment, {
    ...configuracion, SUTI_DETRAS_DE_PROXY: '1', SUTI_PUERTO: '8080', SUTI_MODO: null,
  });

  for (const variable of Object.keys(configuracion)) {
    const { [variable]: omitida, ...entorno } = configuracion;
    const rechazado = compose(entorno);
    assert.equal(rechazado.status, 1);
    assert.equal(rechazado.stdout, '');
    assert.match(rechazado.stderr, new RegExp(`Configurá ${variable}`));
  }
  const otroModo = compose({ ...configuracion, SUTI_MODO: 'redireccion', SUTI_PUERTO: '8081' });
  assert.equal(otroModo.status, 0, otroModo.stderr);
  assert.equal(otroModo.stderr, '');
  assert.deepEqual(JSON.parse(otroModo.stdout).services.ingreso.environment, {
    ...ingreso.environment, SUTI_MODO: 'redireccion', SUTI_PUERTO: '8081',
  });
});

test('la imagen arranca sin privilegios y sirve página, llaves y desafío por HTTP en loopback', {
  skip: process.argv[1] !== '-', timeout: 10_000,
}, async (t) => {
  assert.ok(process.getuid() > 0);
  assert.deepEqual((await readdir('.')).sort(), ['dist', 'ejemplo', 'package.json']);
  assert.deepEqual((await readdir('ejemplo')).sort(), ['http.mjs', 'index.html', 'pagina.mjs', 'servidor.mjs']);
  const entorno = { ...configuracion, SUTI_DETRAS_DE_PROXY: '1' };
  const { status, stdout, stderr, error } = spawnSync(process.execPath, ['ejemplo/servidor.mjs'], {
    env: { SUTI_DETRAS_DE_PROXY: '1' }, encoding: 'utf8', timeout: 2_000,
  });
  assert.ifError(error);
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, 'Configurá GOOGLE_CLIENT_ID con el ID del cliente web de Google.\n');

  const proceso = spawn(process.execPath, ['ejemplo/servidor.mjs'], { env: entorno });
  const cerrado = once(proceso, 'close');
  const abortar = () => proceso.kill('SIGTERM');
  t.signal.addEventListener('abort', abortar, { once: true });
  t.after(async () => { abortar(); await cerrado; });
  proceso.stderr.setEncoding('utf8');
  let errores = '';
  proceso.stderr.on('data', (texto) => { errores += texto; });
  const lineas = createInterface({ input: proceso.stdout });
  const [inicio] = await Promise.race([
    once(lineas, 'line'), cerrado.then(() => assert.fail(`Falló el arranque: ${errores}`)),
  ]);
  assert.equal(inicio, `Ejemplo disponible en ${origen}`);
  const pedir = (ruta, opciones) => fetch(`http://127.0.0.1:8080${ruta}`, opciones);
  const pagina = await pedir('/');
  assert.equal(pagina.status, 200);
  assert.match(await pagina.text(), /src="\/pagina\.mjs"/);
  const modulo = await pedir('/modulos/ingreso-navegador.js');
  assert.equal(modulo.status, 200);
  assert.match(await modulo.text(), /export function crearIngreso/);
  const jwks = await pedir('/.well-known/jwks.json');
  assert.equal(jwks.status, 200);
  const { keys } = await jwks.json();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].crv, 'Ed25519');
  assert.ok(!Object.hasOwn(keys[0], 'd'));
  const desafio = await pedir('/ingreso/nonce', {
    method: 'POST', headers: {
      Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1', 'X-Forwarded-For': '203.0.113.10',
    },
    body: '{"modo":"ventana"}',
  });
  assert.equal(desafio.status, 200);
  assert.equal(desafio.headers.get('Access-Control-Allow-Origin'), origen);
  assert.match(desafio.headers.getSetCookie()[0], /; HttpOnly; Secure; SameSite=Strict$/);
  assert.match((await desafio.json()).nonce, /^[\w-]+$/);
  assert.equal(errores, '');
});
