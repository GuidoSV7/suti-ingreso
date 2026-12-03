import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const ejecutarNpm = promisify(execFile);
const uso = 'Uso: npm run --silent generar-llaves -- <archivo>\n';
const yaExiste = 'El archivo de llaves ya existe; no se modificó.\n';
const noSePudoCrear = 'No se pudo crear el archivo de llaves.\n';

function precargarFallos(fallos) {
  const codigo = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    if (basename(process.argv[1] ?? '') === 'generar-llaves.mjs') {
      for (const [operacion, code] of Object.entries(${JSON.stringify(fallos)})) {
        fs[operacion] = async () => { throw Object.assign(new Error('fallo de prueba'), { code }); };
      }
      syncBuiltinESMExports();
    }
  `;
  return `--import=data:text/javascript,${encodeURIComponent(codigo)}`;
}

async function preparar(t) {
  const temporal = await mkdtemp(join(tmpdir(), 'suti-llaves-'));
  t.after(() => rm(temporal, { recursive: true, force: true }));
  const directorio = join(temporal, 'salida');
  await mkdir(directorio);
  const archivo = join(directorio, 'llaves.json');

  async function ejecutar(argumentos, { mascara = 0o022, limiteBytes, fallos } = {}) {
    const comando = ['npm', 'run', '--silent', 'generar-llaves', '--', ...argumentos];
    if (limiteBytes !== undefined) comando.unshift('prlimit', `--fsize=${limiteBytes}:${limiteBytes}`, '--');
    const [binario, ...parametros] = comando;
    const env = { ...process.env, npm_config_cache: join(temporal, 'npm'), npm_config_logs_max: '0', npm_config_update_notifier: 'false' };
    if (fallos) env.NODE_OPTIONS = [env.NODE_OPTIONS, precargarFallos(fallos)].filter(Boolean).join(' ');
    const anterior = process.umask(mascara);
    let ejecucion;
    try {
      ejecucion = ejecutarNpm(binario, parametros, { cwd: new URL('..', import.meta.url), env });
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
  assert.ok(stdout === '', 'un código distinto de cero no escribe en stdout');
  assert.ok(stderr === mensaje, 'stderr contiene solo el mensaje esperado');
}

async function comprobarArchivo(archivo) {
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
  return { kid, publica };
}

async function comprobarGeneracion({ codigo, stdout, stderr }, archivo) {
  assert.equal(codigo, 0);
  assert.ok(stderr === '', 'una generación exitosa no escribe en stderr');
  const salida = await comprobarArchivo(archivo);
  assert.ok(stdout === `${JSON.stringify(salida)}\n`, 'stdout contiene solo el kid y la JWK pública');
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

test('generar-llaves conserva la colisión con un directorio existente aun con barra final', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  await mkdir(archivo, { mode: 0o750 });
  const centinela = join(archivo, 'centinela');
  await writeFile(centinela, 'sin cambios\n');
  const antes = await stat(archivo);
  const resultado = await ejecutar([`${archivo}/`]);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
  assert.deepEqual(await readdir(archivo), ['centinela']);
  assert.equal(await readFile(centinela, 'utf8'), 'sin cambios\n');
  const despues = await stat(archivo);
  assert.equal(despues.ino, antes.ino);
  assert.equal(despues.mode, antes.mode);
  assert.equal(despues.mtimeMs, antes.mtimeMs);
  comprobarRechazo(resultado, yaExiste);
});

test('generar-llaves conserva la colisión con un archivo existente aun con barra final', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  await writeFile(archivo, 'contenido previo\n', { mode: 0o640 });
  const antes = await stat(archivo);
  const resultado = await ejecutar([`${archivo}/`]);
  assert.equal(await readFile(archivo, 'utf8'), 'contenido previo\n');
  const despues = await stat(archivo);
  assert.equal(despues.ino, antes.ino);
  assert.equal(despues.mode, antes.mode);
  assert.equal(despues.mtimeMs, antes.mtimeMs);
  assert.deepEqual(await readdir(directorio), ['llaves.json']);
  comprobarRechazo(resultado, yaExiste);
});

for (const destinoExiste of [false, true]) {
  const tipo = destinoExiste ? 'a un directorio' : 'roto';
  test(`generar-llaves conserva la colisión con un enlace ${tipo} aun con barra final`, async (t) => {
    const { archivo, directorio, ejecutar } = await preparar(t);
    const destino = join(directorio, 'destino');
    if (destinoExiste) await mkdir(destino);
    await symlink(destino, archivo, 'dir');
    const antes = await lstat(archivo);
    const resultado = await ejecutar([`${archivo}/`]);
    assert.equal(await readlink(archivo), destino);
    const despues = await lstat(archivo);
    assert.equal(despues.ino, antes.ino);
    assert.equal(despues.mode, antes.mode);
    assert.equal(despues.mtimeMs, antes.mtimeMs);
    if (destinoExiste) {
      assert.deepEqual(await readdir(destino), []);
      assert.deepEqual((await readdir(directorio)).sort(), ['destino', 'llaves.json']);
    } else {
      await assert.rejects(access(destino), { code: 'ENOENT' });
      assert.deepEqual(await readdir(directorio), ['llaves.json']);
    }
    comprobarRechazo(resultado, yaExiste);
  });
}

async function comprobarTemporal(directorio, destino, contenido) {
  const nombres = await readdir(directorio);
  const temporal = nombres.find(nombre => nombre.startsWith('.suti-llaves-'));
  assert.ok(temporal, 'queda el temporal que no se pudo limpiar');
  assert.deepEqual(nombres.sort(), [temporal, ...destino].sort());
  const ruta = join(directorio, temporal);
  assert.equal((await stat(ruta)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(ruta), contenido);
  return ruta;
}

for (const operacion of ['unlink', 'rmdir']) {
  test(`generar-llaves conserva el archivo publicado y el error fijo si falla ${operacion} del temporal`, async (t) => {
    const { archivo, directorio, ejecutar } = await preparar(t);
    const resultado = await ejecutar([archivo], { fallos: { [operacion]: 'EACCES' } });
    const quedaArchivo = operacion === 'unlink';
    const temporal = await comprobarTemporal(directorio, ['llaves.json'], quedaArchivo ? ['llaves.json'] : []);
    const destino = await stat(archivo);
    assert.equal(destino.nlink, quedaArchivo ? 2 : 1);
    if (quedaArchivo) {
      const enlace = await stat(join(temporal, 'llaves.json'));
      assert.equal(enlace.mode & 0o777, 0o600);
      assert.equal(enlace.ino, destino.ino);
    }
    await comprobarArchivo(archivo);
    comprobarRechazo(resultado, noSePudoCrear);
  });
}

test('generar-llaves conserva el rechazo por destino existente aunque falle la limpieza', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  await writeFile(archivo, 'contenido previo\n', { mode: 0o640 });
  const antes = await stat(archivo);
  const resultado = await ejecutar([archivo], { fallos: { unlink: 'EACCES' } });
  assert.equal(await readFile(archivo, 'utf8'), 'contenido previo\n');
  const despues = await stat(archivo);
  assert.equal(despues.mode, antes.mode);
  assert.equal(despues.ino, antes.ino);
  assert.equal(despues.mtimeMs, antes.mtimeMs);
  const temporal = await comprobarTemporal(directorio, ['llaves.json'], ['llaves.json']);
  assert.equal((await stat(join(temporal, 'llaves.json'))).mode & 0o777, 0o600);
  comprobarRechazo(resultado, yaExiste);
});

test('generar-llaves no confunde un fallo de publicación con una colisión al limpiar', async (t) => {
  const { archivo, directorio, ejecutar } = await preparar(t);
  const resultado = await ejecutar([archivo], { fallos: { link: 'EACCES', rmdir: 'EEXIST' } });
  await comprobarTemporal(directorio, [], []);
  comprobarRechazo(resultado, noSePudoCrear);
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
