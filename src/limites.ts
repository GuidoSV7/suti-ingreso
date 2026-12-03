export type ResolverClaveConexion = (pedido: Request) => string | undefined;

const MAX_CLAVE_EN_CLARO = 256;
const SIN_CLAVE = 'sin-clave';
const utf8 = new TextEncoder();

/** Solo false desactiva la agrupación; las demás claves ocupan espacios disjuntos. */
export async function resolverConexion(
  resolver: ResolverClaveConexion | false | undefined, pedido: Request,
): Promise<string | undefined> {
  if (resolver === false) return;
  const clave = resolver?.(pedido);
  if (!clave) return SIN_CLAVE;
  if (clave.length <= MAX_CLAVE_EN_CLARO) return `clave:${clave}`;
  const huella = await crypto.subtle.digest('SHA-256', utf8.encode(clave));
  const hex = Array.from(new Uint8Array(huella), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}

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
