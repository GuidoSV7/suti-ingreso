import assert from 'node:assert/strict';
import test from 'node:test';
import { crearAlmacenMemoria } from '../dist/almacen.js';
import { crearSesiones } from '../dist/sesion.js';

const plazo = 30 * 86_400_000;
const decodificar = (parte) => JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));
const clave = () => crypto.getRandomValues(new Uint8Array(32));
async function nuevaFirma(kid) {
  const { privateKey: privada, publicKey: publica } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  return { kid, privada, publica };
}

async function preparar() {
  const personas = [];
  const renovaciones = [];
  const memoria = crearAlmacenMemoria();
  const almacen = {
    ...memoria,
    guardarPersona: (persona) => (personas.push(persona), memoria.guardarPersona(persona)),
    crearFamilia: (familia, huella) => (renovaciones.push(huella), memoria.crearFamilia(familia, huella)),
    rotar: (huella, siguiente, reloj, kid) => (renovaciones.push(siguiente), memoria.rotar(huella, siguiente, reloj, kid)),
  };
  let ahora = 1_800_000_000_000;
  const config = { almacen, firma: await nuevaFirma('inicial'), claveSub: clave(), claveRenovacion: clave(), reloj: () => ahora };
  return { config, personas, renovaciones, avanzar: (ms) => { ahora += ms; }, sesion: crearSesiones(config) };
}

async function usuario(sesion, pase) {
  const resultado = await sesion.verificar(pase);
  assert.equal(resultado.ok, true);
  return resultado.usuario;
}

test('misma persona concurrente por sub, no por correo; se delega la unicidad y solo se guardan huellas', async () => {
  const { sesion, config, personas, renovaciones } = await preparar();
  const otraInstancia = crearSesiones(config);
  const [a, b, c] = await Promise.all([
    sesion.entrar({ sub: 'abc', correo: 'uno@example.invalid' }),
    otraInstancia.entrar({ sub: 'abc', correo: 'otro@example.invalid' }),
    sesion.entrar({ sub: 'def', correo: 'uno@example.invalid' }),
  ]);
  assert.equal(await usuario(sesion, a.pase), await usuario(sesion, b.pase));
  assert.notEqual(await usuario(sesion, a.pase), await usuario(sesion, c.pase));
  assert.notEqual(a.secreto, b.secreto);
  for (const respuesta of [a, b, c]) {
    const secreto = Buffer.from(respuesta.secreto, 'base64url');
    assert.equal(secreto.length, 32);
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', secreto)).toString('base64url');
    assert.ok(renovaciones.includes(hash));
    assert.ok(!renovaciones.includes(respuesta.secreto));
  }
  const hmac = await crypto.subtle.importKey('raw', config.claveSub, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const huella = (sub) => crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(`suti:sub:google:v1\0${sub}`));
  const [huellaAbc, huellaDef] = await Promise.all(['abc', 'def'].map(huella));
  assert.equal(personas.filter(({ huellaSub }) => huellaSub === Buffer.from(huellaAbc).toString('base64url')).length, 2);
  assert.equal(personas.filter(({ huellaSub }) => huellaSub === Buffer.from(huellaDef).toString('base64url')).length, 1);
  assert.ok(personas.every((persona) => !('correoCifrado' in persona) && !('sub' in persona) && !('correo' in persona)));
});

test('correo opcional: AES-GCM con nonce distinto y ligado a la identidad', async () => {
  const { config, personas } = await preparar();
  const claveCorreo = clave();
  const correo = 'persona@example.invalid';
  const sesion = crearSesiones({ ...config, claveCorreo });
  await sesion.entrar({ sub: 'identidad', correo });
  await sesion.entrar({ sub: 'identidad', correo });
  await sesion.entrar({ sub: 'identidad' });
  const [a, b, c] = personas;
  assert.notEqual(a.correoCifrado, b.correoCifrado);
  assert.equal(c.correoCifrado, undefined);
  const aes = await crypto.subtle.importKey('raw', claveCorreo, 'AES-GCM', false, ['decrypt']);
  for (const persona of [a, b]) {
    const [version, iv, cifrado] = persona.correoCifrado.split('.');
    assert.equal(version, 'v1');
    const parametros = { name: 'AES-GCM', iv: Buffer.from(iv, 'base64url'), additionalData: new TextEncoder().encode(`suti:correo:v1\0${persona.huellaSub}`) };
    assert.equal(parametros.iv.length, 12);
    assert.equal(new TextDecoder().decode(await crypto.subtle.decrypt(parametros, aes, Buffer.from(cifrado, 'base64url'))), correo);
    await assert.rejects(crypto.subtle.decrypt({ ...parametros, additionalData: new Uint8Array() }, aes, Buffer.from(cifrado, 'base64url')));
  }
});

test('S52: correoDe solo existe con clave y devuelve null sin registro, tras borrar o con clave incorrecta', async () => {
  const { config, sesion } = await preparar();
  const correo = 'persona@example.invalid';
  const claveCorreo = new Uint8Array(32).fill(1);
  const privada = crearSesiones({ ...config, claveCorreo });
  assert.equal('correoDe' in sesion, false);
  const sinCorreo = await sesion.entrar({ sub: 'sin-clave', correo });
  assert.equal(await privada.correoDe(await usuario(sesion, sinCorreo.pase)), null);
  assert.equal(await privada.correoDe('inexistente'), null);
  const entrada = await privada.entrar({ sub: 'con-clave', correo });
  const id = await usuario(privada, entrada.pase);
  assert.equal(await privada.correoDe(id), correo);
  await privada.entrar({ sub: 'con-clave' });
  assert.equal(await privada.correoDe(id), correo);
  const otraClave = crearSesiones({ ...config, claveCorreo: new Uint8Array(32).fill(2) });
  assert.equal(await otraClave.correoDe(id), null);
  await privada.borrarPersona(id);
  assert.equal(await privada.correoDe(id), null);
  assert.equal(await privada.renovar(entrada.secreto), null);
});

test('S52: falla al construir si se pidió correo y el almacén no puede leerlo', async () => {
  const { config } = await preparar();
  const { leerCorreo: _, ...almacen } = config.almacen;
  assert.equal('correoDe' in crearSesiones({ ...config, almacen }), false);
  assert.throws(() => crearSesiones({ ...config, almacen, claveCorreo: clave() }), {
    name: 'TypeError', message: 'El almacén debe implementar leerCorreo cuando se configura claveCorreo',
  });
});

test('gracia exacta de 10 segundos, incluso tras otro giro y cambio de llave; replay revoca solo su familia', async () => {
  const { config, sesion, avanzar, renovaciones } = await preparar();
  const gemela = crearSesiones(config);
  const inicial = await sesion.entrar({ sub: 'persona' });
  const otraFamilia = await sesion.entrar({ sub: 'persona' });
  avanzar(1000);
  const [a, b] = await Promise.all([sesion.renovar(inicial.secreto), gemela.renovar(inicial.secreto)]);
  assert.ok(a);
  assert.deepEqual(a, b);
  assert.notEqual(a.secreto, inicial.secreto);
  assert.equal(a.vence, inicial.vence + 1);
  const viejo = decodificar(inicial.pase.split('.')[1]);
  const nuevo = decodificar(a.pase.split('.')[1]);
  assert.equal(nuevo.sub, viejo.sub);
  assert.equal(nuevo.familia, viejo.familia);
  assert.equal(nuevo.iat, viejo.iat + 1);
  assert.ok(!renovaciones.includes(a.secreto));
  const nueva = crearSesiones({ ...config, firma: await nuevaFirma('nueva'), anteriores: [config.firma] });
  avanzar(5000);
  const c = await nueva.renovar(a.secreto);
  assert.ok(c);
  assert.notEqual(c.secreto, a.secreto);
  assert.deepEqual(await nueva.renovar(inicial.secreto), a);
  avanzar(4999);
  assert.deepEqual(await nueva.renovar(inicial.secreto), a);
  avanzar(1);
  assert.equal(await nueva.renovar(inicial.secreto), null);
  assert.equal(await sesion.renovar(c.secreto), null);
  assert.equal(await sesion.renovar(a.secreto), null);
  assert.ok(await sesion.renovar(otraFamilia.secreto));
});

test('un fallo entre guardar el giro y firmar el pase no pierde la respuesta', async () => {
  const { sesion, avanzar } = await preparar();
  const inicial = await sesion.entrar({ sub: 'persona' });
  // Inyección: la firma Ed25519 falla una vez, justo después de que el almacén guardó el giro.
  const signOriginal = crypto.subtle.sign.bind(crypto.subtle);
  let fallaPendiente = false;
  crypto.subtle.sign = async (algoritmo, llave, datos) => {
    if (llave.algorithm?.name === 'Ed25519' && fallaPendiente) {
      fallaPendiente = false;
      throw new Error('inyeccion: firma fallida tras guardar');
    }
    return signOriginal(algoritmo, llave, datos);
  };
  let girada;
  try {
    fallaPendiente = true;
    girada = await sesion.renovar(inicial.secreto);
  } finally {
    crypto.subtle.sign = signOriginal;
  }
  assert.equal((await sesion.verificar(girada.pase)).ok, true);
  assert.notEqual(girada.secreto, inicial.secreto);
  avanzar(1000);
  // La respuesta es exactamente la que el giro guardado reproduce: reintento dentro de la gracia.
  assert.deepEqual(await sesion.renovar(inicial.secreto), girada);
  // El pase anterior quedó revocado como giro pero sigue verificando offline hasta su exp.
  assert.equal((await sesion.verificar(inicial.pase)).ok, true);
  // El sucesor entregado renueva la cadena normalmente.
  avanzar(1000);
  assert.ok(await sesion.renovar(girada.secreto));
});

test('un fallo entre consumir el intento y firmar el pase de recuperación no pierde la respuesta', async () => {
  const { sesion } = await preparar();
  const intento = Buffer.alloc(16, 1).toString('base64url');
  const entrada = await sesion.entrar({ sub: 'persona' }, intento);
  // Inyección: la firma Ed25519 falla una vez, justo después de que el almacén consumió el intento.
  const signOriginal = crypto.subtle.sign.bind(crypto.subtle);
  let fallaPendiente = false;
  crypto.subtle.sign = async (algoritmo, llave, datos) => {
    if (llave.algorithm?.name === 'Ed25519' && fallaPendiente) {
      fallaPendiente = false;
      throw new Error('inyeccion: firma fallida tras consumir el intento');
    }
    return signOriginal(algoritmo, llave, datos);
  };
  let recuperada;
  try {
    fallaPendiente = true;
    recuperada = await sesion.recuperar(entrada.secreto, intento, entrada.vinculoIntento);
  } finally {
    crypto.subtle.sign = signOriginal;
  }
  assert.equal((await sesion.verificar(recuperada.pase)).ok, true);
});

test('dos fallas de firma seguidas en recuperar no consumen el intento: el sondeo siguiente lo recupera', async () => {
  // Punto 3 de R4-002 (T27): la firma de la recuperación se repite una sola vez; si el
  // intento y su reintento fallan, el error se propaga como fallo de infraestructura y el
  // navegador repite el sondeo completo.
  // Análisis: acá NO queda consumido el intento, porque el almacén no muta nada para una
  // huella activa («sin girar») y el vínculo HMAC es revalidable; además la firma es
  // determinista con los datos fijos del vínculo (el `iat` no sale del reloj), así que la
  // llamada siguiente reproduce el pase completo. El margen es todo el plazo del pase
  // original (15 minutos) y, pasado, se puede rehacer el ingreso con un desafío nuevo.
  // Esta prueba fija ese comportamiento como garantía: si una mutación antes de firmar
  // llega a la ruta de recuperación, pasa a RED.
  const { sesion } = await preparar();
  const intento = Buffer.alloc(16, 1).toString('base64url');
  const entrada = await sesion.entrar({ sub: 'persona' }, intento);
  // Inyección: la firma Ed25519 falla DOS veces seguidas en la misma recuperación,
  // agotando el único reintento que tiene la llamada.
  const signOriginal = crypto.subtle.sign.bind(crypto.subtle);
  let fallasPendientes = 0;
  crypto.subtle.sign = async (algoritmo, llave, datos) => {
    if (llave.algorithm?.name === 'Ed25519') {
      if (fallasPendientes > 0) {
        fallasPendientes--;
        throw new Error('inyeccion: firma fallida');
      }
    }
    return signOriginal(algoritmo, llave, datos);
  };
  let rechazo;
  try {
    fallasPendientes = 2;
    rechazo = await sesion.recuperar(entrada.secreto, intento, entrada.vinculoIntento).then(() => undefined, (error) => error);
  } finally {
    crypto.subtle.sign = signOriginal;
  }
  assert.equal(fallasPendientes, 0, 'las dos firmas fallaron antes de que la prueba siga');
  assert.ok(rechazo instanceof Error, 'la doble falla se propaga como error, no como respuesta');
  assert.equal(rechazo.message, 'inyeccion: firma fallida');
  // El sondeo del navegador repite el pedido completo: nada se consumió.
  const recuperada = await sesion.recuperar(entrada.secreto, intento, entrada.vinculoIntento);
  assert.equal(recuperada.pase, entrada.pase, 'la firma determinista reproduce exactamente el pase original');
  assert.equal(recuperada.vence, entrada.vence);
  assert.equal((await sesion.verificar(recuperada.pase)).ok, true);
  // La familia quedó intacta: la huella entregada sigue renovando la cadena normalmente.
  const girada = await sesion.renovar(entrada.secreto);
  assert.ok(girada);
  assert.equal(decodificar(girada.pase.split('.')[1]).familia, decodificar(entrada.pase.split('.')[1]).familia);
});

test('vencimiento a 30 días, solo avanza al girar y no se extiende con reintentos ni con entrada inválida', async () => {
  const { sesion, avanzar } = await preparar();
  const vence = await sesion.entrar({ sub: 'vence' });
  const extiende = await sesion.entrar({ sub: 'extiende' });
  avanzar(plazo - 1);
  const siguiente = await sesion.renovar(extiende.secreto);
  assert.ok(siguiente);
  avanzar(1);
  assert.equal(await sesion.renovar(vence.secreto), null);
  assert.equal(await sesion.renovar('inválido'), null);
  assert.equal(await sesion.renovar(clave().toString()), null);
  assert.equal(await sesion.renovar(Buffer.from(clave()).toString('base64url')), null);
  assert.deepEqual(await sesion.renovar(extiende.secreto), siguiente);
  avanzar(plazo - 1);
  assert.equal(await sesion.renovar(siguiente.secreto), null);
});

test('cerrar con un secreto retirado revoca la familia y borrar elimina todas las sesiones sin resucitarlas', async () => {
  const { sesion, config } = await preparar();
  const otra = crearSesiones(config);
  const dada = await sesion.entrar({ sub: 'persona' });
  const segunda = await sesion.entrar({ sub: 'persona' });
  const ajena = await sesion.entrar({ sub: 'ajena' });
  const rotada = await otra.renovar(dada.secreto);
  assert.ok(rotada);
  await sesion.cerrar(dada.secreto);
  assert.equal(await otra.renovar(rotada.secreto), null);
  assert.equal(await otra.renovar(dada.secreto), null);
  const id = await usuario(sesion, dada.pase);
  const [carrera] = await Promise.all([otra.renovar(segunda.secreto), sesion.borrarPersona(id)]);
  assert.equal(await sesion.renovar(segunda.secreto), null);
  if (carrera) assert.equal(await sesion.renovar(carrera.secreto), null);
  assert.ok(await sesion.renovar(ajena.secreto));
  assert.equal((await sesion.verificar(dada.pase)).ok, true, 'el pase ya emitido es verificable offline hasta expirar');
  assert.notEqual(await usuario(sesion, (await sesion.entrar({ sub: 'persona' })).pase), id);
});
