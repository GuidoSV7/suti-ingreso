import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export function adaptarNode(origen, manejar) {
  const base = new URL(origen);
  if (base.origin !== origen) throw new TypeError('El origen público no puede incluir una ruta');

  return async (entrada, salida) => {
    function error(estado) {
      if (salida.headersSent) {
        salida.destroy();
        return;
      }
      salida.statusCode = estado;
      salida.setHeader('Cache-Control', 'no-store');
      salida.end();
    }

    if (!entrada.url?.startsWith('/') || /^\/[\\/]/.test(entrada.url)) {
      error(400);
      return;
    }
    const url = new URL(entrada.url, base);
    if (url.origin !== origen) {
      error(400);
      return;
    }

    const cancelacion = new AbortController();
    salida.once('close', () => {
      if (!salida.writableFinished) cancelacion.abort();
    });
    try {
      const opciones = { method: entrada.method, headers: entrada.headers, signal: cancelacion.signal };
      if (entrada.method !== 'GET' && entrada.method !== 'HEAD') {
        opciones.body = Readable.toWeb(entrada);
        opciones.duplex = 'half';
      }
      const respuesta = await manejar(new Request(url, opciones), entrada.socket.remoteAddress);
      salida.statusCode = respuesta.status;
      for (const [clave, valor] of respuesta.headers) {
        if (clave !== 'set-cookie') salida.setHeader(clave, valor);
      }
      const cookies = respuesta.headers.getSetCookie();
      if (cookies.length) salida.setHeader('Set-Cookie', cookies);
      if (respuesta.body && entrada.method !== 'HEAD') {
        await pipeline(Readable.fromWeb(respuesta.body), salida);
      } else {
        await respuesta.body?.cancel();
        salida.end();
      }
    } catch {
      // No volcar cuerpos, cookies ni credenciales en el registro del ejemplo.
      error(500);
    }
  };
}
