import assert from 'node:assert/strict';
import test from 'node:test';
import { claveConexionCloudflare } from '../dist/limites.js';
import { crearAlmacenNoncesMemoria, crearRutas } from '../dist/rutas.js';

const ORIGEN = 'https://app.example';
// El almacén garantizado (16.384) se llena con 512 plazas por conexión × 32 direcciones;
// se usa 2.048 (4 direcciones) para que la corrida sea rápida y la aritmética quede igual.
const CAPACIDAD = 2_048;

function crearPedidorNonces() {
  const rutas = crearRutas({
    origenes: [ORIGEN],
    paginaRedireccion: '/bienvenida',
    sesiones: { confirmarCierre() { return 'familia-cerrada'; }, recuperar() { return null; } },
    claveConexion: claveConexionCloudflare,
    ahora: () => 1_000,
    almacenNonces: crearAlmacenNoncesMemoria(CAPACIDAD),
  });
  return (ip) => rutas(new Request('https://api.example/ingreso/nonce', {
    method: 'POST',
    headers: {
      Origin: ORIGEN,
      'X-Suti-Ingreso': '1',
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({ modo: 'ventana' }),
  }));
}

test('las direcciones hermanas de una misma red IPv6 /64 comparten el cupo: /nonce no se llena por evasión', async () => {
  const pedir = crearPedidorNonces();
  // 512 desafíos, todos desde direcciones distintas de la MISMA red (2001:db8:0:0::/64):
  // a cada dirección una máquina con IPv6 de privacidad le puede dar una propia, así que el
  // cupo por conexión se esquiva si el conteo se hace por dirección cruda.
  for (let i = 1; i <= 512; i++) {
    const res = await pedir(`2001:db8:0:0::${i.toString(16)}`);
    assert.equal(res.status, 200, `desafío ${i}`);
  }
  // Agotadas las 512 plazas de la conexión, otra dirección hermana no consigue una plaza nueva
  // (con dirección cruda devolvería 200 y con 32 direcciones igual llena el almacén entero).
  const hermana = await pedir('2001:db8:0:0::ffff');
  assert.equal(hermana.status, 503);
  assert.deepEqual(await hermana.json(), { motivo: 'servicio-no-disponible' });
  // El corte por red no derrama: otra red IPv6 y una dirección IPv4 conservan su propio cupo.
  assert.equal((await pedir('2001:db8:1::1')).status, 200);
  assert.equal((await pedir('192.0.2.1')).status, 200);
});

test('el límite de inválidos por conexión no se esquiva cambiando de dirección dentro de la misma red IPv6', async () => {
  let ahora = 1_000;
  const rutas = crearRutas({
    origenes: [ORIGEN],
    paginaRedireccion: '/bienvenida',
    sesiones: { confirmarCierre() { return 'familia-cerrada'; }, recuperar() { return null; } },
    claveConexion: claveConexionCloudflare,
    ahora: () => ahora,
    validarGoogle: async () => ({ ok: false, motivo: 'comprobante-falso' }),
  });
  const invalido = (ip) => rutas(new Request('https://api.example/ingreso/ventana', {
    method: 'POST',
    headers: {
      Origin: ORIGEN,
      'X-Suti-Ingreso': '1',
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({ credential: 'comprobante-falso' }),
  }));
  const intento = async (ip, esperado, n) => {
    const res = await invalido(ip);
    assert.equal(res.status, esperado, `intento ${n}`);
    return res;
  };
  for (let i = 1; i <= 10; i++) await intento(`2001:db8:0:0::${i.toString(16)}`, 401, i);
  // El undécimo intento desde una dirección hermana es inválido contado de la misma conexión.
  const res = await intento('2001:db8:0:0::b', 429, 11);
  assert.match(res.headers.get('Retry-After') ?? '', /^\d+$/);
  ahora += 65_000;
  // Cumplida la espera, la conexión vuelve a tener su umbral completo por red.
  await intento('2001:db8:0:0::c', 401, 12);
});
