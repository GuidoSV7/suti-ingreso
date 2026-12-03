import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crearAlmacenSQLite } from '../dist/sqlite.js';
import { crearSesiones } from '../dist/sesion.js';
import { crearRutas } from '../dist/rutas.js';

async function preparar(t) {
  let sqlite;
  try { sqlite = await import('node:sqlite'); }
  catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    t.skip('node:sqlite no está disponible; en Node 20 se inyecta un driver compatible');
    return null;
  }
  const directorio = mkdtempSync(join(tmpdir(), 'suti-sqlite-'));
  const ruta = join(directorio, 'sesiones.sqlite');
  const conexiones = new Set();
  t.after(() => {
    for (const conexion of conexiones) conexion.close();
    rmSync(directorio, { recursive: true });
  });
  return {
    abrir({ bigint = false } = {}) {
      const conexion = new sqlite.DatabaseSync(ruta);
      conexiones.add(conexion);
      const db = bigint ? {
        exec: (sql) => conexion.exec(sql),
        prepare(sql) {
          const consulta = conexion.prepare(sql);
          consulta.setReadBigInts(true);
          return consulta;
        },
      } : conexion;
      return { almacen: crearAlmacenSQLite(db), cerrar: () => { conexion.close(); conexiones.delete(conexion); } };
    },
  };
}

test('dos conexiones comparten unicidad, rotación, revocación y disposición por borrado', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { almacen: almacenA, cerrar } = sqlite.abrir();
  const { almacen: almacenB } = sqlite.abrir();
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  let ahora = 1_800_000_000_000;
  const clave = () => crypto.getRandomValues(new Uint8Array(32));
  const config = { claveSub: clave(), claveRenovacion: clave(), reloj: () => ahora, firma: { kid: 'sqlite', privada, publica } };
  const a = crearSesiones({ ...config, almacen: almacenA });
  const b = crearSesiones({ ...config, almacen: almacenB });
  const [primera, segunda] = await Promise.all([a.entrar({ sub: 'uno' }), b.entrar({ sub: 'uno' })]);
  const id = (await a.verificar(primera.pase)).usuario;
  assert.equal((await b.verificar(segunda.pase)).usuario, id);
  const [giros, repetido] = await Promise.all([a.renovar(primera.secreto), b.renovar(primera.secreto)]);
  assert.ok(giros);
  assert.deepEqual(giros, repetido);
  cerrar();
  const c = crearSesiones({ ...config, almacen: sqlite.abrir().almacen });
  ahora += 10_000;
  assert.equal(await c.renovar(primera.secreto), null);
  assert.equal(await b.renovar(giros.secreto), null);
  const rotada = await b.renovar(segunda.secreto);
  assert.ok(rotada);
  const [concurrente] = await Promise.all([c.renovar(rotada.secreto), b.cerrar(segunda.secreto)]);
  if (concurrente) assert.equal(await c.renovar(concurrente.secreto), null);
  assert.equal(await c.renovar(rotada.secreto), null);
  const tercera = await c.entrar({ sub: 'uno' });
  await b.borrarPersona(id);
  assert.equal(await c.renovar(tercera.secreto), null);
  assert.notEqual((await b.verificar((await c.entrar({ sub: 'uno' })).pase)).usuario, id);
});

test('S52 SQLite: otra conexión descifra y ve las actualizaciones y el borrado por usuario', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { publicKey: publica, privateKey: privada } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const config = { reloj: () => 1_800_000_000_000, firma: { kid: 'correo', publica, privada },
    claveSub: new Uint8Array(32).fill(1), claveRenovacion: new Uint8Array(32).fill(2), claveCorreo: new Uint8Array(32).fill(3) };
  const a = crearSesiones({ ...config, almacen: sqlite.abrir().almacen });
  const b = crearSesiones({ ...config, almacen: sqlite.abrir({ bigint: true }).almacen });
  const entrada = await a.entrar({ sub: 'uno' });
  const { usuario } = await a.verificar(entrada.pase);
  assert.equal(await b.correoDe(usuario), null);
  for (const correo of ['uno@example.test', 'otra@example.test']) {
    await a.entrar({ sub: 'uno', correo });
    assert.equal(await b.correoDe(usuario), correo);
  }
  const renovada = await b.renovar(entrada.secreto);
  assert.ok(!Object.hasOwn(JSON.parse(Buffer.from(renovada.pase.split('.')[1], 'base64url')), 'extra'));
  await b.borrarPersona(usuario);
  assert.equal(await a.correoDe(usuario), null);
  assert.equal(await a.renovar(renovada.secreto), null);
});

test('R3-001: con lecturas BigInt se respeta la gracia y renovar tras cerrar devuelve null', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { almacen } = sqlite.abrir({ bigint: true });
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const clave = () => crypto.getRandomValues(new Uint8Array(32));
  const sesiones = crearSesiones({ almacen, claveSub: clave(), claveRenovacion: clave(),
    reloj: () => 1_800_000_000_000, firma: { kid: 'bigint', privada, publica } });
  const inicial = await sesiones.entrar({ sub: 'persona' });
  const girada = await sesiones.renovar(inicial.secreto);
  assert.ok(girada);
  await sesiones.cerrar(girada.secreto);
  assert.equal(await sesiones.renovar(girada.secreto), null);
  const otra = await sesiones.entrar({ sub: 'persona' });
  const nueva = await sesiones.renovar(otra.secreto);
  assert.ok(nueva);
  assert.deepEqual(await sesiones.renovar(otra.secreto), nueva);
});

test('SQLite confirma desde dos conexiones solo la familia conocida, del usuario y dentro de ambos plazos', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { almacen } = sqlite.abrir({ bigint: true });
  const { almacen: otra } = sqlite.abrir();
  const reloj = () => 1_800_000_000_000;
  const vence = reloj() + 1;
  almacen.guardarPersona({ usuario: 'u', huellaSub: 's' });
  almacen.crearFamilia({ familia: 'f', usuario: 'u', extra: '{}', vence }, 'h');
  almacen.crearFamilia({ familia: 'v', usuario: 'u', extra: '{}', vence: reloj() }, 'caducada');
  const cierre = { familia: 'f', usuario: 'u', hasta: vence };
  assert.equal(otra.confirmarCierre({ ...cierre, familia: 'desconocida' }, reloj), null);
  assert.equal(otra.confirmarCierre({ ...cierre, familia: 'v' }, reloj), null);
  assert.equal(otra.confirmarCierre({ huella: 'caducada' }, reloj), null);
  assert.equal(otra.confirmarCierre({ ...cierre, usuario: 'ajeno' }, reloj), null);
  assert.equal(otra.confirmarCierre({ ...cierre, hasta: reloj() }, reloj), null);
  assert.equal(almacen.rotar('h', 'nueva', reloj, 'k').familia, 'f');
  assert.equal(almacen.confirmarCierre(cierre, reloj), 'f');
  assert.equal(otra.confirmarCierre({ huella: 'h' }, reloj), 'f');
  assert.equal(otra.rotar('nueva', 'siguiente', reloj, 'k'), null);
  otra.borrarPersona('u');
  assert.equal(almacen.confirmarCierre(cierre, reloj), null);
});

test('S47 SQLite: otra conexión respeta la gracia, el pase original, el vencimiento y el cierre', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const clave = () => crypto.getRandomValues(new Uint8Array(32));
  const origen = 'https://evento.example';
  let ahora = 1_800_000_000_000;
  const reloj = () => ahora;
  const config = { claveSub: clave(), claveRenovacion: clave(), reloj, firma: { kid: 'recuperacion', privada, publica } };
  function cliente(almacen) {
    const atender = crearRutas({
      origenes: [origen], paginaRedireccion: '/', ahora: reloj,
      sesiones: crearSesiones({ ...config, almacen }),
      async validarGoogle(nonce, { consumirNonce }) {
        return await consumirNonce(nonce) ? { ok: true, persona: { sub: 'prueba' } } : { ok: false, motivo: 'nonce' };
      },
    });
    return (ruta, cuerpo, Cookie) => atender(new Request(`${origen}/ingreso/${ruta}`, {
      method: 'POST', headers: { Origin: origen, 'Content-Type': 'application/json', 'X-Suti-Ingreso': '1', ...(Cookie && { Cookie }) },
      body: JSON.stringify(cuerpo),
    }));
  }
  const a = cliente(sqlite.abrir().almacen);
  const b = cliente(sqlite.abrir({ bigint: true }).almacen);
  async function entrar() {
    const reto = await a('nonce', { modo: 'ventana' });
    assert.equal(reto.status, 200);
    const { nonce } = await reto.json();
    const entrada = await a('ventana', { credential: nonce }, reto.headers.getSetCookie()[0].split(';', 1)[0]);
    assert.equal(entrada.status, 200);
    const [renovacion, , vinculo] = entrada.headers.getSetCookie();
    return { intento: nonce, cookies: [renovacion, vinculo].map((p) => p.split(';', 1)[0]).join('; '), ...(await entrada.json()) };
  }
  const vence = await entrar();
  const cerrada = await entrar();
  const fin = ahora + 30 * 86_400_000;
  const giro = await a('renovar', {}, cerrada.cookies);
  assert.equal(giro.status, 200);
  const nueva = giro.headers.getSetCookie()[0].split(';', 1)[0];
  async function noConfirmada({ intento, cookies }, motivo = 'ingreso-no-confirmado') {
    const res = await b('renovar', { intento }, cookies);
    assert.equal(res.status, 409);
    assert.deepEqual(res.headers.getSetCookie(), []);
    assert.equal(await res.text(), JSON.stringify({ motivo }));
  }
  ahora += 9_999;
  await noConfirmada(cerrada, 'renovacion-en-gracia');
  await noConfirmada({ intento: vence.intento, cookies: `${cerrada.cookies.split('; ')[0]}; ${vence.cookies.split('; ')[1]}` });
  const repetida = await b('renovar', {}, cerrada.cookies);
  assert.equal(repetida.status, 200);
  assert.deepEqual(repetida.headers.getSetCookie(), giro.headers.getSetCookie());
  assert.equal(await repetida.text(), await giro.text());
  ahora++;
  const reconsulta = { intento: cerrada.intento, reconsulta: true };
  const retirada = await b('renovar', reconsulta, cerrada.cookies);
  assert.deepEqual([retirada.status, await retirada.text(), retirada.headers.getSetCookie()],
    [401, '{"motivo":"sesion-invalida"}', []]);
  cerrada.cookies = `${nueva}; ${cerrada.cookies.split('; ')[1]}`;
  const recuperada = await b('renovar', reconsulta, cerrada.cookies);
  assert.equal(recuperada.status, 200);
  assert.deepEqual(recuperada.headers.getSetCookie(), []);
  assert.equal(await recuperada.text(), JSON.stringify({ pase: cerrada.pase, vence: cerrada.vence }));
  ahora = vence.vence * 1_000;
  await noConfirmada(vence);
  ahora = fin - 1;
  await noConfirmada(vence);

  const familia = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).familia;
  const cierre = await a('cerrar', {}, cerrada.cookies);
  assert.equal(cierre.status, 200);
  assert.equal(await cierre.text(), JSON.stringify({ estado: 'cerrado', familia: familia(cerrada.pase) }));
  assert.deepEqual(cierre.headers.getSetCookie(), []);
  async function invalida({ intento, cookies }) {
    for (const cuerpo of [{ intento }, {}]) {
      const res = await b('renovar', cuerpo, cookies);
      assert.equal(res.status, 401);
      assert.equal(await res.text(), '{"motivo":"sesion-invalida"}');
      assert.deepEqual(res.headers.getSetCookie(), []);
    }
  }
  await invalida(cerrada);
  ahora = fin;
  await invalida(vence);
});

test('el adaptador impone unicidad y revierte la transacción si el sucesor colisiona; purga solo vencidas', async (t) => {
  const sqlite = await preparar(t);
  if (!sqlite) return;
  const { almacen } = sqlite.abrir();
  const { almacen: otra } = sqlite.abrir();
  const ahora = 1_800_000_000_000;
  const fin = ahora + 30 * 86_400_000;
  assert.equal(almacen.guardarPersona({ usuario: 'u1', huellaSub: 's1' }), 'u1');
  assert.equal(otra.guardarPersona({ usuario: 'u2', huellaSub: 's1' }), 'u1');
  assert.throws(() => otra.guardarPersona({ usuario: 'u1', huellaSub: 's2' }), /UNIQUE/);
  const fila = { usuario: 'u1', extra: '{}', vence: fin };
  assert.equal(otra.crearFamilia({ ...fila, familia: 'noexiste', usuario: 'u2' }, 'h2'), false);
  assert.equal(almacen.crearFamilia({ ...fila, familia: 'f1' }, 'h1'), true);
  assert.throws(() => otra.crearFamilia({ ...fila, familia: 'f2' }, 'h1'), /UNIQUE/);
  assert.equal(otra.crearFamilia({ ...fila, familia: 'f2', vence: fin + 1 }, 'h2'), true);
  assert.throws(() => otra.rotar('h1', 'h2', () => ahora, 'k1'), /UNIQUE/);
  assert.equal(almacen.rotar('h1', 'h3', () => ahora, 'k2').kid, 'k2');
  assert.equal(otra.rotar('h1', 'h3', () => ahora + 1, 'k3').kid, 'k2');
  assert.equal(almacen.depurar(fin), 1);
  assert.equal(otra.rotar('h3', 'h4', () => fin, 'k1'), null);
  assert.equal(otra.rotar('h1', 'h4', () => fin, 'k1'), null);
  assert.equal(otra.rotar('h2', 'h4', () => fin, 'k1').familia, 'f2');
});
