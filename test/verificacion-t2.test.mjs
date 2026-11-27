import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crearSesiones } from '../dist/sesion.js';
import { crearAlmacenSQLite } from '../dist/sqlite.js';

const inicio = 1_800_000_000_000;
const plazo = 30 * 86_400_000;

// Otro proceso conserva el bloqueo hasta que el driver del proceso de prueba lo comprueba.
const escritor = `
  import { existsSync, writeFileSync } from 'node:fs';
  import { DatabaseSync } from 'node:sqlite';
  const [ruta, soltar, relojAvanzado] = process.argv.slice(1);
  const db = new DatabaseSync(ruta);
  db.exec('BEGIN IMMEDIATE');
  const espera = setInterval(() => {
    if (!existsSync(soltar)) return;
    clearInterval(espera);
    writeFileSync(relojAvanzado, '');
    db.exec('COMMIT');
    db.close();
    process.disconnect();
  }, 5);
  process.send('bloqueado');
`;

async function preparar(t) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); }
  catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    t.skip('node:sqlite no está disponible');
    return null;
  }
  const directorio = mkdtempSync(join(tmpdir(), 'suti-reloj-sqlite-'));
  const ruta = join(directorio, 'sesiones.sqlite');
  const soltar = join(directorio, 'soltar');
  const relojAvanzado = join(directorio, 'reloj-avanzado');
  const db = new DatabaseSync(ruta);
  let hijo;
  let salida;
  t.after(async () => {
    if (hijo && hijo.exitCode === null && hijo.signalCode === null) hijo.kill();
    await salida;
    db.close();
    rmSync(directorio, { recursive: true });
  });
  let comprobar = false;
  let antes = inicio;
  let despues = inicio;
  const almacen = crearAlmacenSQLite({
    exec(sql) {
      if (comprobar && sql === 'BEGIN IMMEDIATE') {
        comprobar = false;
        db.exec('PRAGMA busy_timeout = 0');
        assert.throws(() => db.exec(sql), /database is locked/);
        db.exec('PRAGMA busy_timeout = 5000');
        writeFileSync(soltar, '');
      }
      return db.exec(sql);
    },
    prepare: db.prepare.bind(db),
  });
  const clave = () => crypto.getRandomValues(new Uint8Array(32));
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const sesiones = crearSesiones({
    almacen, claveSub: clave(), claveRenovacion: clave(), firma: { kid: 'prueba', privada, publica },
    reloj: () => existsSync(relojAvanzado) ? despues : antes,
  });
  return {
    almacen, sesiones,
    async contender(limite) {
      antes = limite - 1;
      despues = limite;
      hijo = spawn(process.execPath, ['--input-type=module', '--eval', escritor, ruta, soltar, relojAvanzado], {
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      salida = once(hijo, 'exit');
      const [mensaje] = await Promise.race([once(hijo, 'message'), salida]);
      assert.equal(mensaje, 'bloqueado');
      comprobar = true;
    },
    async comprobarEscritor() { assert.deepEqual(await salida, [0, null]); },
  };
}

test('una renovación en espera de otro proceso no gira al alcanzar los 30 días', { timeout: 15_000 }, async (t) => {
  const entorno = await preparar(t);
  if (!entorno) return;
  const { almacen, sesiones } = entorno;
  const inicial = await sesiones.entrar({ sub: 'vence' });
  await entorno.contender(inicio + plazo);
  assert.equal(await sesiones.renovar(inicial.secreto), null);
  await entorno.comprobarEscritor();
  assert.equal(almacen.depurar(inicio + plazo), 1, 'el plazo original no se extendió');
  assert.equal(await sesiones.renovar(inicial.secreto), null);
});

test('un reintento en espera de otro proceso revoca al alcanzar los 10 segundos de gracia', { timeout: 15_000 }, async (t) => {
  const entorno = await preparar(t);
  if (!entorno) return;
  const { sesiones } = entorno;
  const inicial = await sesiones.entrar({ sub: 'reintento' });
  const siguiente = await sesiones.renovar(inicial.secreto);
  assert.ok(siguiente);
  assert.deepEqual(await sesiones.renovar(inicial.secreto), siguiente);
  await entorno.contender(inicio + 10_000);
  assert.equal(await sesiones.renovar(inicial.secreto), null);
  await entorno.comprobarEscritor();
  assert.equal(await sesiones.renovar(siguiente.secreto), null);
});
