export type ResolverClaveConexion = (pedido: Request) => string | undefined;

const MAX_CLAVE_EN_CLARO = 256;
const SIN_CLAVE = 'sin-clave';
const utf8 = new TextEncoder();

function direccionIP(valor: string): string | undefined {
  // HTTP solo admite espacio y tabulador alrededor del valor.
  const ip = valor.replace(/^[ \t]+|[ \t]+$/g, '');
  if (ip.includes(':')) {
    if (!/^[\da-f:.]+$/i.test(ip)) return;
    try { return new URL(`http://[${ip}]/`).hostname.slice(1, -1); } catch { return; }
  }
  const octetos = ip.split('.');
  if (octetos.length === 4 && octetos.every((octeto) => /^(?:0|[1-9]\d{0,2})$/.test(octeto) && +octeto <= 255)) {
    return ip;
  }
}

const OCTETO = /^(?:0|[1-9]\d{0,2})$/;
const PEDAZO_IPV6 = /^[\da-f]{1,4}$/i;

/** Una dirección IPv6, ya validada por URL, como sus ocho grupos numéricos. */
function gruposIPv6(valor: string): number[] | undefined {
  const mitades = valor.split('::');
  if (mitades.length > 2) return;
  const lado = (cadena: string): number[] | undefined => {
    if (cadena === '') return [];
    const grupos: number[] = [];
    const pedazos = cadena.split(':');
    for (const [i, pedazo] of pedazos.entries()) {
      // El cuádruple IPv4 incrustado va al final y ocupa los dos últimos grupos.
      if (pedazo.includes('.')) {
        if (i !== pedazos.length - 1) return;
        const octetos = pedazo.split('.');
        if (octetos.length !== 4 || !octetos.every((octeto) => OCTETO.test(octeto) && +octeto <= 255)) return;
        grupos.push(((+octetos[0]) << 8) + +octetos[1], ((+octetos[2]) << 8) + +octetos[3]);
      } else {
        if (!PEDAZO_IPV6.test(pedazo)) return;
        grupos.push(parseInt(pedazo, 16));
      }
    }
    return grupos;
  };
  // URL ya validó la sintaxis; acá la expandimos solo para separar la mitad de red de la local.
  const izquierda = lado(mitades[0]);
  const derecha = mitades.length === 2 ? lado(mitades[1]) : [];
  if (!izquierda || !derecha) return;
  const cero = 8 - izquierda.length - derecha.length;
  if (mitades.length === 2 ? cero < 1 : cero !== 0) return;
  return [...izquierda, ...Array(cero).fill(0), ...derecha];
}

/** La clave de conteo de una IPv6: su red /64, o la IPv4 incrustada si la lleva, con su huella íntegra. */
function prefijoIPv6(valor: string): string | undefined {
  if (!/^[\da-f:.]+$/.test(valor) || !valor.includes(':')) return;
  try { new URL(`http://[${valor}]/`); } catch { return; }
  const grupos = gruposIPv6(valor);
  if (!grupos) return;
  if (grupos.slice(0, 5).every((grupo) => grupo === 0) && grupos[5] === 0xffff) {
    return `${grupos[6] >>> 8}.${grupos[6] & 255}.${grupos[7] >>> 8}.${grupos[7] & 255}`;
  }
  return grupos.slice(0, 4).map((grupo) => grupo.toString(16)).join(':');
}

/** Solo false desactiva la agrupación; las demás claves ocupan espacios disjuntos. */
export async function resolverConexion(
  resolver: ResolverClaveConexion | false | undefined, pedido: Request,
): Promise<string | undefined> {
  if (resolver === false) return;
  let clave = resolver?.(pedido);
  // Las IPv6 de una misma red comparten el cupo por conexión: contarlas por dirección cruda
  // deja que una máquina con muchas direcciones consecutivas llene cada una y bloquee /nonce.
  if (clave) clave = prefijoIPv6(clave) ?? clave;
  if (!clave) return SIN_CLAVE;
  if (clave.length <= MAX_CLAVE_EN_CLARO) return `clave:${clave}`;
  const huella = await crypto.subtle.digest('SHA-256', utf8.encode(clave));
  const hex = Array.from(new Uint8Array(huella), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}
/** Solo para tráfico que llega de Cloudflare y no puede alcanzar el origen directamente. */
export const claveConexionCloudflare: ResolverClaveConexion = (pedido) =>
  direccionIP(pedido.headers.get('CF-Connecting-IP') ?? '');

/** Cada proxy confiable tiene que agregar la IP de su par a la derecha de X-Forwarded-For. */
export function crearClaveConexionXForwardedFor(proxiesDeConfianza: number): ResolverClaveConexion {
  if (!Number.isSafeInteger(proxiesDeConfianza) || proxiesDeConfianza < 1) {
    throw new RangeError('La cantidad de proxies de confianza debe ser un entero positivo seguro');
  }
  return (pedido) => {
    const cadena = pedido.headers.get('X-Forwarded-For');
    if (!cadena) return;
    const ips = cadena.split(',');
    if (ips.length < proxiesDeConfianza) return;
    let clave: string | undefined;
    for (let i = ips.length - 1; i >= ips.length - proxiesDeConfianza; i--) {
      clave = direccionIP(ips[i]);
      if (clave === undefined) return;
    }
    return clave;
  };
}

const UMBRAL = 10;
const VENTANA_MS = 60_000;
const MAX_CONEXIONES = 4_096;

/** Devuelve los segundos de Retry-After solo para un rechazo por encima del umbral. */
export function crearLimiteInvalidos() {
  const conexiones = new Map<string, { total: number; vence: number }>();
  return (clave: string | undefined, ahora: number): number | undefined => {
    if (clave === undefined) return;
    let cuenta = conexiones.get(clave);
    if (!cuenta || ahora >= cuenta.vence) {
      conexiones.delete(clave);
      if (conexiones.size >= MAX_CONEXIONES) {
        const masAntigua = conexiones.keys().next();
        if (!masAntigua.done) conexiones.delete(masAntigua.value);
      }
      cuenta = { total: 0, vence: ahora + VENTANA_MS };
      conexiones.set(clave, cuenta);
    }
    if (cuenta.total >= UMBRAL) return Math.max(1, Math.ceil((cuenta.vence - ahora) / 1_000));
    cuenta.total++;
  };
}
