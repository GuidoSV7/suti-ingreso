import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer as crearHttp } from 'node:http';
import { createServer as crearHttps } from 'node:https';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { crearAlmacenMemoria, crearClaveConexionXForwardedFor, crearServidorIngreso } from '@suti/ingreso/servidor';
import { adaptarNode } from './http.mjs';

class ErrorConfiguracion extends Error {}
const avisoTransporte = 'Configurá SUTI_TLS_CERT y SUTI_TLS_KEY, o SUTI_DETRAS_DE_PROXY=1, no ambos.';

function validarConfiguracion({ origen, clienteGoogle, modo }) {
  if (typeof clienteGoogle !== 'string' || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clienteGoogle)) {
    throw new ErrorConfiguracion('Configurá GOOGLE_CLIENT_ID con el ID del cliente web de Google.');
  }
  const url = URL.canParse(origen) ? new URL(origen) : null;
  if (!url || url.protocol !== 'https:' || url.origin !== origen || isIP(url.hostname) ||
      !url.hostname.includes('.') || url.hostname.endsWith('.') || /\.(localhost|local|internal)$/.test(url.hostname)) {
    throw new ErrorConfiguracion('Configurá SUTI_ORIGEN con el origen HTTPS público, sin barra final.');
  }
  if (modo !== undefined && modo !== 'ventana' && modo !== 'redireccion') {
    throw new ErrorConfiguracion('SUTI_MODO debe ser ventana o redireccion, o quedar sin definir.');
  }
}

async function resolverNavegador() {
  if (typeof import.meta.resolve === 'function') return await import.meta.resolve('@suti/ingreso/navegador');
  // En Node 20.0–20.5 sin resolver ESM, el ejemplo vive dentro de este mismo paquete.
  const manifiesto = new URL('../package.json', import.meta.url);
  const { exports: exportaciones } = JSON.parse(await readFile(manifiesto, 'utf8'));
  return new URL(exportaciones['./navegador'].import, manifiesto);
}

export async function crearServidorEjemplo({ origen, clienteGoogle, modo, proxy = false, tls, fetchGoogle, ahora: reloj = Date.now }) {
  validarConfiguracion({ origen, clienteGoogle, modo });
  if (proxy ? tls !== undefined : !tls?.cert || !tls?.key) throw new ErrorConfiguracion(avisoTransporte);
  const html = 'text/html; charset=utf-8';
  const js = 'text/javascript; charset=utf-8';
  const archivos = [
    ['/', './index.html', html],
    ['/pagina.mjs', './pagina.mjs', js],
    ['/modulos/ingreso-navegador.js', await resolverNavegador(), js],
  ];
  const recursos = new Map(await Promise.all(archivos.map(async ([ruta, archivo, tipo]) => [ruta, {
    cuerpo: await readFile(new URL(archivo, import.meta.url)), tipo,
  }])));
  recursos.set('/configuracion.json', {
    cuerpo: JSON.stringify({ clienteGoogle, modo }), tipo: 'application/json; charset=utf-8',
  });

  const { publicKey, privateKey } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const conexionesTls = proxy ? undefined : new WeakMap();
  // El listener HTTP de loopback debe quedar accesible solo al proxy confiable del host.
  const claveConexion = conexionesTls
    ? (pedido) => conexionesTls.get(pedido)
    : crearClaveConexionXForwardedFor(1);
  const almacen = crearAlmacenMemoria();
  const { atender: rutas, sesiones } = crearServidorIngreso({
    google: { cliente: clienteGoogle, fetch: fetchGoogle },
    sesion: {
      almacen,
      firma: { kid: crypto.randomUUID(), publica: publicKey, privada: privateKey },
      claveSub: crypto.getRandomValues(new Uint8Array(32)),
      claveRenovacion: crypto.getRandomValues(new Uint8Array(32)),
    },
    origenes: [origen], paginaRedireccion: '/', ahora: reloj,
    claveConexion,
  });
  await sesiones.jwks();

  const atender = adaptarNode(origen, (pedido, conexion) => {
    const recurso = recursos.get(new URL(pedido.url).pathname);
    if (recurso) {
      const headers = new Headers({ 'Cache-Control': 'no-store' });
      if (pedido.method !== 'GET' && pedido.method !== 'HEAD') {
        headers.set('Allow', 'GET, HEAD');
        return new Response(null, { status: 405, headers });
      }
      headers.set('Content-Type', recurso.tipo);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
      return new Response(pedido.method === 'HEAD' ? null : recurso.cuerpo, { headers });
    }
    // En TLS directo solo vale lo que entrega el socket, no una cabecera del cliente.
    conexionesTls?.set(pedido, conexion);
    return rutas(pedido);
  });
  const servidor = proxy ? crearHttp(atender) : crearHttps(tls, atender);
  let depuracion;
  servidor.on('listening', () => {
    if (!servidor.listening || depuracion !== undefined) return;
    depuracion = setInterval(() => {
      if (servidor.listening) almacen.depurar(reloj());
    }, 60 * 60 * 1000).unref();
  });
  servidor.on('close', () => {
    // Se puede volver a escuchar antes de que termine el drenaje anterior.
    if (servidor.listening || depuracion === undefined) return;
    clearInterval(depuracion);
    depuracion = undefined;
  });
  return {
    servidor,
    async escuchar(puerto) {
      servidor.listen(puerto, proxy ? '127.0.0.1' : '0.0.0.0');
      await once(servidor, 'listening');
      return servidor.address();
    },
  };
}

async function arrancar(entorno) {
  try {
    const { GOOGLE_CLIENT_ID: clienteGoogle, SUTI_ORIGEN: origen, SUTI_MODO: modo,
      SUTI_DETRAS_DE_PROXY: detrasDeProxy, SUTI_TLS_CERT: cert, SUTI_TLS_KEY: key } = entorno;
    validarConfiguracion({ origen, clienteGoogle, modo });
    const proxy = detrasDeProxy === '1';
    if (proxy ? cert !== undefined || key !== undefined : detrasDeProxy !== undefined || !cert || !key) {
      throw new ErrorConfiguracion(avisoTransporte);
    }
    const puerto = entorno.SUTI_PUERTO ?? (proxy ? '8080' : '8443');
    if (!/^\d{1,5}$/.test(puerto) || Number(puerto) < 1 || Number(puerto) > 65535) {
      throw new ErrorConfiguracion('SUTI_PUERTO debe ser un número entre 1 y 65535.');
    }
    const tls = proxy ? undefined : { cert: await readFile(cert), key: await readFile(key) };
    const { escuchar } = await crearServidorEjemplo({ origen, clienteGoogle, modo, proxy, tls });
    await escuchar(Number(puerto));
    console.log(`Ejemplo disponible en ${origen}`);
  } catch (error) {
    // Un error de E/S o TLS puede incluir rutas de archivos: no imprimirlo.
    console.error(error instanceof ErrorConfiguracion ? error.message : 'No se pudo iniciar el ejemplo. Revisá TLS, el puerto y la compilación.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await arrancar(process.env);
