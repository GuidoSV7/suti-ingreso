import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crearAlmacenMemoria } from '../dist/almacen.js';
import { crearAlmacenSQLite } from '../dist/sqlite.js';
import { crearSesiones } from '../dist/sesion.js';

// T26 (issue #17): puerta de borrado por correo para Suti cuentas.
// La persona sin sesión no es error (usuario: null); se comprueba con
// la sesión y el correo cifrado reales; sesiones, correos y familias quedan borrados
// en cascada; el log no lleva datos personales.

const clave = () => crypto.getRandomValues(new Uint8Array(32));
const reloj = () => 1_800_000_000_000;

async function nuevaFirma(kid) {
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  return { kid, privada, publica };
}

async function preparar(almacen) {
  const claves = { claveSub: clave(), claveRenovacion: clave(), claveCorreo: clave() };
  const sesion = crearSesiones({ almacen, firma: await nuevaFirma('borrado'), ...claves, reloj });
  return { sesion, claves, almacen };
}

async function usuario(sesion, pase) {
  const resultado = await sesion.verificar(pase);
  assert.equal(resultado.ok, true);
  return resultado.usuario;
}

async function escucharSilencio(t, operacion) {
  const capturadas = ['log', 'info', 'warn', 'error', 'debug'].map((nombre) => t.mock.method(console, nombre, () => {}));
  const resultado = await operacion();
  assert.deepEqual(capturadas.map((llamada) => llamada.mock.callCount()), [0, 0, 0, 0, 0]);
  return resultado;
}

test('T26: busca el usuario por el correo ingresado y borrarPersona limpia sesión, familia y correo en cascada', async (t) => {
  const { sesion, almacen } = await preparar(crearAlmacenMemoria());
  const [una, otra, ajena] = await Promise.all([
    sesion.entrar({ sub: 'una', correo: 'una@example.test' }),
    sesion.entrar({ sub: 'otra', correo: 'otra@example.test' }),
    sesion.entrar({ sub: 'ajena' }),
  ]);
  const idUna = await usuario(sesion, una.pase);
  // Para Suti cuentas: solo el correo de su registro; la librería descifra el correo guardado.
  assert.equal(await escucharSilencio(t, () => sesion.buscarPersonaPorCorreo('una@example.test')), idUna);
  assert.equal(await sesion.buscarPersonaPorCorreo('otra@example.test'), await usuario(sesion, otra.pase));
  // La comparación es exacta: otra forma de escrito no encuentra.
  assert.equal(await sesion.buscarPersonaPorCorreo('UNA@example.test'), null);
  // Sin correo guardado o sin coincidencia: usuario null, sin error.
  assert.equal(await sesion.buscarPersonaPorCorreo('inexistente@example.invalid'), null);
  // Con la sesión real vigente la renovación pasa; tras el borrado, nada queda en cascada.
  const renovada = await sesion.renovar(una.secreto);
  assert.ok(renovada);
  await escucharSilencio(t, () => sesion.borrarPersona(idUna));
  assert.equal(await sesion.renovar(una.secreto), null);
  assert.equal(await sesion.renovar(renovada.secreto), null);
  assert.equal(await sesion.correoDe(idUna), null);
  assert.equal(await almacen.leerCorreo(idUna), null);
  assert.ok((await almacen.listarCorreos()).every((correo) => correo.usuario !== idUna));
  // La persona ajena no recibe el borrado de otra.
  assert.equal(await sesion.buscarPersonaPorCorreo('otra@example.test'), await usuario(sesion, otra.pase));
  assert.ok(await sesion.renovar(otra.secreto));
  // Si vuelve a entrar, es una persona nueva con otro identificador (S13).
  const deNuevo = await sesion.entrar({ sub: 'una', correo: 'una@example.test' });
  assert.notEqual(await usuario(sesion, deNuevo.pase), idUna);
});

test('T26: la puerta solo existe con claveCorreo y con un almacén que implemente listarCorreos', async () => {
  const { sesion } = await preparar(crearAlmacenMemoria());
  assert.equal(typeof sesion.buscarPersonaPorCorreo, 'function');
  // Sin clave, no se guarda correo y no hay búsqueda.
  assert.equal('buscarPersonaPorCorreo' in crearSesiones({
    almacen: crearAlmacenMemoria(), firma: await nuevaFirma('sin-correo'), claveSub: clave(), claveRenovacion: clave(), reloj,
  }), false);
  // Alta con clave y almacén sin el barrido: la puerta no existe y no se exige al arrancar.
  const sinBarrido = { ...crearAlmacenMemoria(), listarCorreos: undefined, leerCorreo: () => ({ huellaSub: 'x', correoCifrado: 'v1.x.x' }) };
  const conHueco = crearSesiones({
    almacen: sinBarrido, firma: await nuevaFirma('sin-barrido'), claveSub: clave(), claveRenovacion: clave(), claveCorreo: clave(), reloj,
  });
  assert.equal('buscarPersonaPorCorreo' in conHueco, false);
});

test('T26 SQLite: otra conexión busca por correo y el borrado baja en cascada entre conexiones', async (t) => {
  let sqlite;
  try { sqlite = await import('node:sqlite'); }
  catch (error) {
    if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
    t.skip('node:sqlite no está disponible; en Node 20 se inyecta un driver compatible');
    return;
  }
  const directorio = mkdtempSync(join(tmpdir(), 'suti-borrado-'));
  const ruta = join(directorio, 'sesiones.sqlite');
  const conexiones = new Set();
  t.after(() => {
    for (const conexion of conexiones) conexion.close();
    rmSync(directorio, { recursive: true });
  });
  const abrir = () => {
    const conexion = new sqlite.DatabaseSync(ruta);
    conexiones.add(conexion);
    return { almacen: crearAlmacenSQLite(conexion), conexion };
  };
  const claves = { claveSub: clave(), claveRenovacion: clave(), claveCorreo: clave() };
  const sesion = crearSesiones({ almacen: abrir().almacen, firma: await nuevaFirma('borrado'), ...claves, reloj });
  const entrada = await sesion.entrar({ sub: 'borrado', correo: 'borrada@example.test' });
  const id = await usuario(sesion, entrada.pase);
  // Otra conexión (la de cuentas) busca con el correo de su registro y borra.
  const { almacen: almacenCuentas } = abrir();
  const cuentas = crearSesiones({ almacen: almacenCuentas, firma: await nuevaFirma('borrado'), ...claves, reloj });
  assert.equal(await cuentas.buscarPersonaPorCorreo('nada@example.invalid'), null);
  assert.equal(await cuentas.buscarPersonaPorCorreo('borrada@example.test'), id);
  await escucharSilencio(t, () => cuentas.borrarPersona(id));
  // Desde la primera conexión se ve la cascada del borrado de la otra.
  assert.equal(await sesion.correoDe(id), null);
  assert.equal(await sesion.renovar(entrada.secreto), null);
  assert.deepEqual(await almacenCuentas.listarCorreos(), []);
});

test('T26: el correo guardado es un cifrado real y con otra clave no hay coincidencia', async (t) => {
  const { sesion, claves, almacen } = await preparar(crearAlmacenMemoria());
  const entrada = await sesion.entrar({ sub: 'unicode', correo: 'añorada@example.test' });
  const id = await usuario(sesion, entrada.pase);
  const [guardado] = await almacen.listarCorreos();
  // El correo en el almacén es un cifrado v1 ligado a la huella: ni el plano ni la clave van al llamador.
  assert.equal(guardado.usuario, id);
  assert.match(guardado.correoCifrado, /^v1\./);
  assert.notEqual(guardado.correoCifrado, 'añorada@example.test');
  const aes = await crypto.subtle.importKey('raw', claves.claveCorreo, 'AES-GCM', false, ['decrypt']);
  const parametros = (iv) => ({
    name: 'AES-GCM', iv: Buffer.from(iv, 'base64url'),
    additionalData: new TextEncoder().encode(`suti:correo:v1\0${guardado.huellaSub}`),
  });
  const [version, iv, cuerpo] = guardado.correoCifrado.split('.');
  assert.equal(version, 'v1');
  assert.equal(new TextDecoder().decode(await crypto.subtle.decrypt(parametros(iv), aes, Buffer.from(cuerpo, 'base64url'))), 'añorada@example.test');
  await assert.rejects(crypto.subtle.decrypt({ ...parametros(iv), additionalData: new Uint8Array() }, aes, Buffer.from(cuerpo, 'base64url')));
  // Con otra clave no hay manera de descifrar y la persona queda intacta.
  const otraClave = crearSesiones({ almacen, firma: await nuevaFirma('unicode'), claveSub: claves.claveSub, claveRenovacion: clave(), claveCorreo: clave(), reloj });
  assert.equal(await escucharSilencio(t, () => otraClave.buscarPersonaPorCorreo('añorada@example.test')), null);
  assert.ok(await sesion.renovar(entrada.secreto));
});
