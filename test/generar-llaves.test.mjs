import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const ejecutarNpm = promisify(execFile);
const uso = 'Uso: npm run generar-llaves -- <archivo>\n';
const yaExiste = 'El archivo de llaves ya existe; no se modificó.\n';
const noSePudoCrear = 'No se pudo crear el archivo de llaves.\n';

async function preparar(t) {
  const temporal = await mkdtemp(join(tmpdir(), 'suti-llaves-'));
  t.after(() => rm(temporal, { recursive: true, force: true }));
  const directorio = join(temporal, 'salida');
  await mkdir(directorio);
  const archivo = join(directorio, 'llaves.json');

  async function ejecutar(argumentos, { mascara = 0o022, limiteBytes } = {}) {
    const comando = ['npm', 'run', '--silent', 'generar-llaves', '--', ...argumentos];
    if (limiteBytes !== undefined) comando.unshift('prlimit', `--fsize=${limiteBytes}:${limiteBytes}`, '--');
    const [binario, ...parametros] = comando;
    const anterior = process.umask(mascara);
    let ejecucion;
    try {
      ejecucion = ejecutarNpm(binario, parametros, {
        cwd: new URL('..', import.meta.url),
        env: { ...process.env, npm_config_cache: join(temporal, 'npm'), npm_config_logs_max: '0', npm_config_update_notifier: 'false' },
      });
    } finally {
      process.umask(anterior);
    }
    try {
      const { stdout, stderr } = await ejecucion;
      return { codigo: 0, stdout, stderr };
    } catch ({ code, stdout, stderr }) {
      return { codigo: code, stdout, stderr };
    }
  }

  return { archivo, directorio, ejecutar };
}

function comprobarRechazo({ codigo, stdout, stderr }, mensaje) {
  assert.equal(codigo, 1);
  assert.ok(stdout === '', 'un rechazo no escribe en stdout');
  assert.ok(stderr === mensaje, 'el rechazo escribe solo el mensaje esperado en stderr');
}

async function comprobarGeneracion({ codigo, stdout, stderr }, archivo) {
  assert.equal(codigo, 0);
  assert.ok(stderr === '', 'la generación no escribe en stderr');
  assert.equal((await stat(archivo)).mode & 0o777, 0o600);

  const llaves = JSON.parse(await readFile(archivo, 'utf8'));
  assert.deepEqual(Object.keys(llaves).sort(), ['claveCorreo', 'claveRenovacion', 'claveSub', 'firma']);
  const { kid, publica, privada } = llaves.firma;
  assert.match(kid, /^[A-Za-z0-9_-]{1,128}$/);
  assert.deepEqual(Object.keys(publica).sort(), ['crv', 'kty', 'x']);
  assert.deepEqual([publica.kty, publica.crv], ['OKP', 'Ed25519']);
  const llavePrivada = createPrivateKey({ key: privada, format: 'jwk' });
  const llavePublica = createPublicKey({ key: publica, format: 'jwk' });
  const mensaje = Buffer.from('firma de prueba');
  assert.ok(verify(null, mensaje, llavePublica, sign(null, mensaje, llavePrivada)));

  const claves = [llaves.claveSub, llaves.claveRenovacion, llaves.claveCorreo];
  for (const clave of claves) {
    assert.ok(typeof clave === 'string' && /^[A-Za-z0-9_-]{43}$/.test(clave));
    const bytes = Buffer.from(clave, 'base64url');
    assert.equal(bytes.length, 32);
    assert.ok(bytes.toString('base64url') === clave);
  }
  assert.equal(new Set(claves).size, claves.length);
  assert.ok(stdout === `${JSON.stringify({ kid, publica })}\n`, 'stdout contiene solo el kid y la JWK pública');
}

test('generar-llaves crea llaves utilizables con modo 0600 aun con una máscara permisiva', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  await comprobarGeneracion(await ejecutar([archivo], { mascara: 0o000 }), archivo);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
});

test('generar-llaves exige exactamente un archivo no vacío', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  for (const argumentos of [[], [''], [archivo, 'otro.json']]) {
    comprobarRechazo(await ejecutar(argumentos), uso);
    assert.deepEqual(await readdir(directorio), []);
  }
});

test('generar-llaves no cambia el contenido ni el modo de un archivo existente', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  await writeFile(archivo, 'contenido previo\n', { mode: 0o640 });
  const anterior = await stat(archivo);
  comprobarRechazo(await ejecutar([archivo]), yaExiste);
  assert.equal(await readFile(archivo, 'utf8'), 'contenido previo\n');
  const posterior = await stat(archivo);
  assert.equal(posterior.mode, anterior.mode);
  assert.equal(posterior.ino, anterior.ino);
  assert.equal(posterior.mtimeMs, anterior.mtimeMs);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
});

test('generar-llaves no sigue un enlace simbólico cuyo destino no existe', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  const destino = join(directorio, 'destino.json');
  await symlink(destino, archivo);
  comprobarRechazo(await ejecutar([archivo]), yaExiste);
  assert.equal(await readlink(archivo), destino);
  await assert.rejects(access(destino), { code: 'ENOENT' });
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
});

test('generar-llaves informa un error de escritura sin crear el directorio faltante', async (t) => {
  const { directorio, ejecutar } = await preparar(t);
  comprobarRechazo(await ejecutar([join(directorio, 'falta', 'llaves.json')]), noSePudoCrear);
  assert.deepEqual(await readdir(directorio), []);
});

test('generar-llaves no deja un destino parcial ni temporales y permite reintentar', async (t) => {
  if (process.platform !== 'linux') return t.skip('requiere prlimit de Linux');
  const limite = spawnSync('prlimit', ['--version'], { stdio: 'ignore' });
  if (limite.error?.code === 'ENOENT') return t.skip('requiere prlimit de Linux');
  assert.equal(limite.status, 0);

  const { archivo, directorio, ejecutar } = await preparar(t);
  comprobarRechazo(await ejecutar([archivo], { limiteBytes: 128 }), noSePudoCrear);
  assert.deepEqual(await readdir(directorio), [], 'no debe quedar un archivo parcial ni un temporal');

  await comprobarGeneracion(await ejecutar([archivo]), archivo);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
});

test('generar-llaves permite un solo ganador si dos procesos eligen el mismo archivo', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  const opciones = { mascara: 0o777 };
  const resultados = await Promise.all([ejecutar([archivo], opciones), ejecutar([archivo], opciones)]);
  const [ganador, rechazo] = resultados.sort((a, b) => a.codigo - b.codigo);
  comprobarRechazo(rechazo, yaExiste);
  await comprobarGeneracion(ganador, archivo);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
});
