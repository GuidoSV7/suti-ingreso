# Ejemplo HTTPS de ingreso con Google

Este ejemplo usa Node 20 o más nuevo. Sirve la página y las rutas en **el mismo origen**, por lo que no necesita un servidor de archivos separado. El servidor importa `@suti/ingreso/servidor`; la página importa `@suti/ingreso/navegador` mediante un mapa de importación. El almacén y las llaves de sesión viven en memoria: al reiniciar se pierden las cuentas de prueba y las sesiones. No es una configuración de producción para la librería.

La librería no programa la depuración. El ejemplo llama a `almacen.depurar(reloj())` una vez por hora mientras el servidor escucha y cancela el intervalo al cerrarlo.

## 1. Preparar el cliente web de Google (O2)

Elegí un hostname público bajo tu control con un certificado confiable para los dispositivos de prueba. En Google Cloud, creá un cliente OAuth de tipo **Web application**. Para el ejemplo detrás de un proxy, reemplazá `ingreso.ejemplo.com` por ese hostname y registrá exactamente:

| Campo en Google | Valor de ejemplo |
| --- | --- |
| Authorized JavaScript origins | `https://ingreso.ejemplo.com` |
| Authorized redirect URIs | `https://ingreso.ejemplo.com/ingreso/redireccion` |

El origen no lleva barra final. La URI de vuelta incluye `/ingreso/redireccion`, sin barra final ni parámetros. Si usás otro puerto público, incluilo en ambos valores y en `SUTI_ORIGEN`. Solo se configura el **ID de cliente público**, nunca el secreto del cliente. Si la app está en modo de prueba, agregá las cuentas que vas a usar como usuarios de prueba.

El botón oficial de [Google Identity Services](https://developers.google.com/identity/gsi/web/reference/js-reference) se carga al pulsar «Mostrar botón de Google». No se usa One Tap. En **ventana** (`ux_mode: 'popup'`), el callback manda el comprobante como JSON a `/ingreso/ventana`. En **redirección** (`ux_mode: 'redirect'`), Google envía un formulario a la URI registrada; el servidor comprueba `g_csrf_token` y el desafío antes de abrir la misma sesión. La vuelta es `303` a `/`, sin comprobante, pase ni secreto en la URL. La página usa la cookie segura para renovar y guarda el pase solo en memoria.

## 2. Compilar y arrancar

Desde la raíz del repo:

```sh
npm ci
npm run build
```

**Con un proxy que termina TLS**: configurá el host HTTPS `ingreso.ejemplo.com` para reenviar a `http://127.0.0.1:8080` en la misma máquina. Pasá `Origin`, `Cookie`, `Content-Type` y `X-Suti-Ingreso` tal como llegan y no combines cabeceras `Set-Cookie` al responder. El proxy no debe registrar cuerpos ni las cabeceras `Authorization`, `Cookie` o `Set-Cookie`. Node escucha solo en `127.0.0.1`; no usa `Host`, `Forwarded` ni `X-Forwarded-*` para deducir el origen o la IP. El límite de inválidos usa el par TCP, así que detrás del proxy se comparte el mismo contador entre clientes, sin impedir ingresos válidos.

```sh
GOOGLE_CLIENT_ID='TU_ID.apps.googleusercontent.com' \
SUTI_ORIGEN='https://ingreso.ejemplo.com' \
SUTI_DETRAS_DE_PROXY=1 SUTI_PUERTO=8080 \
node ejemplo/servidor.mjs
```

**Con TLS en Node**: si exponés el puerto 8443, registrá el origen `https://ingreso.ejemplo.com:8443` y la vuelta `https://ingreso.ejemplo.com:8443/ingreso/redireccion`. Usá el certificado (cadena completa) y la clave privada en archivos **fuera del repo**. Node escucha en `0.0.0.0` en este modo.

```sh
GOOGLE_CLIENT_ID='TU_ID.apps.googleusercontent.com' \
SUTI_ORIGEN='https://ingreso.ejemplo.com:8443' \
SUTI_TLS_CERT='/ruta/fuera/del/repo/fullchain.pem' \
SUTI_TLS_KEY='/ruta/fuera/del/repo/privkey.pem' \
SUTI_PUERTO=8443 \
node ejemplo/servidor.mjs
```

Los dos modos de transporte son excluyentes. Por defecto, el puerto es 8080 con proxy y 8443 con TLS directo. Abrí el valor de `SUTI_ORIGEN`, no el listener HTTP. El modo del botón es automático: redirección en iPhone y ventana en los demás. Para probar el otro modo, reiniciá con `SUTI_MODO=ventana` o `SUTI_MODO=redireccion`. Si el enlace se abrió dentro de Instagram, Facebook o TikTok, el botón indica que hay que abrirlo en el navegador del teléfono.

## 3. Comprobar

Abrí el origen, mostrá el botón, entrá, pulsá «Consultar sesión», recargá para comprobar la renovación y pulsá «Cerrar sesión». Si querés comprobar solamente el montaje REST (no requiere iniciar sesión ni hace pedidos a Google):

```sh
ORIGEN='https://ingreso.ejemplo.com'
curl -fsS -o /dev/null -w 'jwks: %{http_code}\n' "$ORIGEN/.well-known/jwks.json"
curl -fsS -o /dev/null -w 'nonce: %{http_code}\n' -X POST "$ORIGEN/ingreso/nonce" \
  -H "Origin: $ORIGEN" -H 'Content-Type: application/json' -H 'X-Suti-Ingreso: 1' \
  --data '{"modo":"ventana"}'
```

Ambas respuestas deben ser `200`. Las pruebas sin Google real se corren con `npm run build` y `node --test test/ejemplo.test.mjs`. Comprueban ambos modos con comprobantes firmados localmente, el rechazo del formulario con CSRF incorrecto, la vuelta sin credenciales, la renovación, la consulta y el cierre. También simulan la API de GIS y el navegador; no prueban que un dispositivo real acepte las cookies ni que Google complete el ingreso.

| Dispositivo | Modo automático | Resultado con Google real |
| --- | --- | --- |
| Chrome de escritorio | Ventana | Pendiente (O2) |
| Chrome de Android | Ventana | Pendiente (O2) |
| Safari de iPhone | Redirección | Pendiente (O2) |

**D3:** no hay flujo de código OpenID Connect ni secreto de cliente. Solo se reconsidera el flujo si la redirección documentada falla al probarla en un iPhone real.

**O3:** antes de un evento real, publicá la app de Google como **In production**. En modo de prueba Google admite hasta 100 personas.
