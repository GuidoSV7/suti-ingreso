import assert from 'node:assert/strict';
import test from 'node:test';
import { crearAlmacenMemoria } from '../dist/almacen.js';
import { crearVerificadorPases } from '../dist/pase.js';
import { crearSesiones } from '../dist/sesion.js';

async function firma(kid) {
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  return { kid, privada, publica };
}

function config(firma, reloj) {
  return {
    firma, reloj, almacen: crearAlmacenMemoria(),
    claveSub: crypto.getRandomValues(new Uint8Array(32)),
    claveRenovacion: crypto.getRandomValues(new Uint8Array(32)),
    extra: () => ({ red: 'prueba', capacidades: ['leer'] }),
  };
}

const partes = (pase) => pase.split('.');
const leer = (parte) => JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));
const codificar = (valor) => Buffer.from(JSON.stringify(valor)).toString('base64url');

test('pase Ed25519: claims, forma de verificación offline y vencimiento exacto de 15 minutos', async () => {
  const inicio = 1_800_000_000_000;
  let ahora = inicio;
  const sesiones = crearSesiones(config(await firma('actual'), () => ahora));
  const { pase, vence } = await sesiones.entrar({ sub: 'de-google' });
  const [encabezado, cuerpo, firmaJwt] = partes(pase);
  assert.deepEqual(leer(encabezado), { alg: 'EdDSA', typ: 'JWT', kid: 'actual' });
  const claims = leer(cuerpo);
  assert.equal(vence, inicio / 1000 + 900);
  assert.deepEqual(claims, {
    sub: claims.sub, via: 'google', iat: inicio / 1000, exp: vence,
    familia: claims.familia, extra: { red: 'prueba', capacidades: ['leer'] },
  });
  assert.match(claims.sub, /^[\w-]{22}$/);
  assert.match(claims.familia, /^[\w-]{22}$/);
  assert.notEqual(claims.sub, 'de-google');
  const jwks = await sesiones.jwks();
  assert.deepEqual(jwks, { keys: [{ kty: 'OKP', crv: 'Ed25519', kid: 'actual', alg: 'EdDSA', use: 'sig', x: jwks.keys[0].x }] });
  assert.match(jwks.keys[0].x, /^[\w-]{43}$/);
  const verificar = await crearVerificadorPases(jwks, () => ahora);
  const esperado = { ok: true, usuario: claims.sub, vence, via: 'google', extra: claims.extra };
  assert.deepEqual(await verificar(pase), esperado);
  assert.deepEqual(await sesiones.verificar(pase), esperado);
  assert.deepEqual(await verificar(`${encabezado}.${codificar({ ...claims, sub: 'impostor' })}.${firmaJwt}`), { ok: false, motivo: 'firma' });
  assert.deepEqual(await verificar(`${codificar({ alg: 'none', typ: 'JWT', kid: 'actual' })}.${cuerpo}.${firmaJwt}`), { ok: false, motivo: 'algoritmo' });
  assert.deepEqual(await verificar(`${codificar({ alg: 'EdDSA', typ: 'JWT', kid: 'ajena' })}.${cuerpo}.${firmaJwt}`), { ok: false, motivo: 'llave' });
  assert.deepEqual(await verificar(`${encabezado}.${cuerpo}.`), { ok: false, motivo: 'formato' });
  ahora = vence * 1000 - 1;
  assert.deepEqual(await verificar(pase), esperado);
  ahora++;
  assert.deepEqual(await verificar(pase), { ok: false, motivo: 'vencido' });
});

test('S51: omite extra sin valor en el JWT inicial, recuperado y renovado, pero conserva un objeto vacío explícito', async () => {
  const inicio = 1_800_000_000_000;
  let ahora = inicio + 123;
  const base = config(await firma('sin-extra'), () => ahora);
  const intento = Buffer.alloc(16, 1).toString('base64url');
  const sesiones = crearSesiones({ ...base, extra: undefined });
  const entrada = await sesiones.entrar({ sub: 'de-google' }, intento);
  const [header, cuerpo, firmaJwt] = partes(entrada.pase);
  assert.equal(partes(entrada.pase).length, 3);
  assert.equal(Buffer.from(firmaJwt, 'base64url').length, 64);
  assert.deepEqual(leer(header), { alg: 'EdDSA', kid: 'sin-extra', typ: 'JWT' });
  const { sub, familia } = leer(cuerpo);
  const iat = inicio / 1000;
  assert.deepEqual(leer(cuerpo), { sub, via: 'google', iat, exp: iat + 900, familia });
  const verificar = await crearVerificadorPases(await sesiones.jwks(), () => ahora);
  assert.deepEqual(await verificar(entrada.pase), { ok: true, usuario: sub, vence: iat + 900, via: 'google', extra: {} });
  ahora += 1000;
  assert.deepEqual(await sesiones.recuperar(entrada.secreto, intento, entrada.vinculoIntento), { pase: entrada.pase, vence: iat + 900 });
  const giro = await sesiones.renovar(entrada.secreto);
  assert.deepEqual(leer(partes(giro.pase)[1]), { sub, via: 'google', iat: iat + 1, exp: iat + 901, familia });
  const vacio = await crearSesiones({ ...base, extra: () => ({}) }).entrar({ sub: 'de-google' });
  assert.deepEqual(leer(partes(vacio.pase)[1]).extra, {});
  const sinValor = await crearSesiones({ ...base, extra: async () => undefined }).entrar({ sub: 'de-google' });
  assert.ok(!Object.hasOwn(leer(partes(sinValor.pase)[1]), 'extra'));
});

test('S51: ni el verificador ni la opción extra admiten valores JSON que no sean objetos', async () => {
  const reloj = () => 1_800_000_000_000;
  const llave = await firma('validar-extra');
  const base = config(llave, reloj);
  const sesiones = crearSesiones(base);
  const entrada = await sesiones.entrar({ sub: 'de-google' });
  const [cabecera, cuerpo] = partes(entrada.pase);
  for (const extra of [null, [], 'texto', 1, false]) {
    const sinFirma = `${cabecera}.${codificar({ ...leer(cuerpo), extra })}`;
    const firmaJwt = await crypto.subtle.sign('Ed25519', llave.privada, new TextEncoder().encode(sinFirma));
    assert.deepEqual(await sesiones.verificar(`${sinFirma}.${Buffer.from(firmaJwt).toString('base64url')}`),
      { ok: false, motivo: 'contenido' });
    const noAdmite = crearSesiones({ ...base, extra: () => extra });
    await assert.rejects(noAdmite.entrar({ sub: 'de-google' }), { name: 'TypeError', message: 'extra debe ser un objeto JSON' });
  }
});

test('R4-001: tolera 30 segundos de desfase de emisión sin mover el vencimiento', async () => {
  const cambioDeSegundo = 1_800_000_000_000;
  const sesiones = crearSesiones(config(await firma('reloj'), () => cambioDeSegundo + 50));
  let ahora = cambioDeSegundo - 50;
  const verificar = await crearVerificadorPases(await sesiones.jwks(), () => ahora);
  const { pase, vence } = await sesiones.entrar({ sub: 'persona' });
  const esperado = await sesiones.verificar(pase);
  assert.equal(esperado.ok, true);
  assert.deepEqual(await verificar(pase), esperado);
  ahora = cambioDeSegundo - 30_000;
  assert.deepEqual(await verificar(pase), esperado);
  ahora--;
  assert.deepEqual(await verificar(pase), { ok: false, motivo: 'contenido' });
  ahora = vence * 1000 - 1;
  assert.deepEqual(await verificar(pase), esperado);
  ahora++;
  assert.deepEqual(await verificar(pase), { ok: false, motivo: 'vencido' });
});

test('la rotación publica llaves viejas y nuevas, y rechaza configuraciones inválidas', async () => {
  const reloj = () => 1_800_000_000_000;
  const anterior = await firma('anterior');
  const activa = await firma('activa');
  const vieja = crearSesiones(config(anterior, reloj));
  const nueva = crearSesiones({ ...config(activa, reloj), anteriores: [{ kid: anterior.kid, publica: anterior.publica }] });
  const jwks = await nueva.jwks();
  assert.deepEqual(jwks.keys.map(({ kid }) => kid), ['activa', 'anterior']);
  const verificar = await crearVerificadorPases(jwks, reloj);
  assert.equal((await verificar((await vieja.entrar({ sub: 'a' })).pase)).ok, true);
  assert.equal((await verificar((await nueva.entrar({ sub: 'a' })).pase)).ok, true);
  assert.deepEqual(await vieja.verificar((await nueva.entrar({ sub: 'a' })).pase), { ok: false, motivo: 'llave' });
  await assert.rejects(async () => crearSesiones({ ...config(activa, reloj), anteriores: [activa] }).jwks(), /kid repetido/);
  await assert.rejects(async () => crearSesiones(config({ ...activa, publica: anterior.publica }, reloj)).jwks(), /no coinciden/);
  await assert.rejects(async () => crearSesiones(config({ ...activa, privada: activa.publica }, reloj)).jwks(), /privada Ed25519/);
  await assert.rejects(crearVerificadorPases({ keys: [jwks.keys[0], jwks.keys[0]] }, reloj), /kid repetido/);
  await assert.rejects(crearVerificadorPases({ keys: [{ ...jwks.keys[0], crv: 'X25519' }] }, reloj), /JWK Ed25519/);
});
