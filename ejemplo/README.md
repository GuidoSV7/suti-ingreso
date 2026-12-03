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

### Proxy HTTPS en el mismo host

El proxy confiable termina TLS y reenvía **todo el mismo host**, sin reescribir rutas, a `http://127.0.0.1:8080`. Pasá `Origin`, `Cookie`, `Content-Type` y `X-Suti-Ingreso` tal como llegan y no combines cabeceras `Set-Cookie` al responder. No registres cuerpos, IP de cliente ni las cabeceras `Authorization`, `Cookie` o `Set-Cookie`. El origen se toma de `SUTI_ORIGEN`, no de `Host`, `Forwarded` ni `X-Forwarded-*`.

El modo proxy usa `crearClaveConexionXForwardedFor(1)` para identificar cada conexión por la IP más a la derecha de `X-Forwarded-For`. Tiene que haber **un único proxy confiable**: debe reemplazar la cabecera recibida con la IP de su par TCP o, si conserva la cadena, agregar esa IP como último valor. Nunca debe reenviar la cabecera del cliente sin modificarla. No expongas el puerto del backend ni uses este modo en un host compartido con procesos no confiables.

### Contenedor en Linux

Desde la raíz del repo, construí en el Docker Engine local con el contexto de la raíz. La imagen base de Node está fijada por versión y digest. La compilación usa el lockfile y no lleva las dependencias de desarrollo del proyecto a la etapa de ejecución.

```sh
docker --host unix:///var/run/docker.sock build -f ejemplo/Dockerfile -t suti-ingreso-ejemplo:local .
```

El [archivo de variables](variables.md) es externo al repo y no entra al build. En el host autorizado, después de configurar el proxy:

```sh
docker --host unix:///var/run/docker.sock compose --env-file /ruta/fuera/del/repo/ingreso.env -f ejemplo/compose.yaml config --quiet
docker --host unix:///var/run/docker.sock compose --env-file /ruta/fuera/del/repo/ingreso.env -f ejemplo/compose.yaml up -d --no-build
```

El compose usa `network_mode: host` en Linux para que el proxy del host alcance el `127.0.0.1` del servidor. No publica puertos ni hace que Node escuche en interfaces externas; otros procesos del mismo host sí pueden conectar al loopback. Asegurate de que el puerto esté libre y de que el proxy sea la única entrada desde fuera del host. El contenedor ejecuta Node sin privilegios de administrador, con sistema de archivos de solo lectura y sin montar el certificado ni la clave TLS. Ni el proxy ni el despliegue se crean con estos artefactos.

### Arranque manual sin contenedor

Desde la raíz del repo:

```sh
npm ci
npm run build
```

**Con proxy:** aplicá los mismos requisitos de proxy que arriba. Node escucha solo en `127.0.0.1`.

```sh
GOOGLE_CLIENT_ID='TU_ID.apps.googleusercontent.com' \
SUTI_ORIGEN='https://ingreso.ejemplo.com' \
SUTI_DETRAS_DE_PROXY=1 SUTI_PUERTO=8080 \
node ejemplo/servidor.mjs
```

**Con TLS en Node**: si exponés el puerto 8443, registrá el origen `https://ingreso.ejemplo.com:8443` y la vuelta `https://ingreso.ejemplo.com:8443/ingreso/redireccion`. Usá el certificado (cadena completa) y la clave privada en archivos **fuera del repo**. Node escucha en `0.0.0.0` en este modo y usa la IP de su par TCP para los límites. Ignora las cabeceras reenviadas.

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

Ambas respuestas deben ser `200`. Las pruebas sin Google real se corren con `npm run build` y `node --test test/ejemplo.test.mjs`. Comprueban ambos modos con comprobantes firmados localmente, el rechazo del formulario con CSRF incorrecto, la vuelta sin credenciales, la renovación, la consulta y el cierre. También comprueban que el modo proxy separa los límites por la IP agregada a la derecha de `X-Forwarded-For` y que TLS directo ignora esa cabecera. Simulan GIS y el navegador; no prueban que un dispositivo real acepte las cookies ni que Google complete el ingreso.

Para comprobar Compose sin levantar el servicio y la imagen sin configurar Google ni conectarse a ninguna red externa:

```sh
SUTI_PRUEBA_COMPOSE=1 node --test test/ejemplo-contenedor.test.mjs
docker --host unix:///var/run/docker.sock run --pull=never --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges suti-ingreso-ejemplo:local node --input-type=module - < test/ejemplo-contenedor.test.mjs
```

La primera prueba valida el compose con configuración de prueba; la segunda usa solo el loopback del contenedor para comprobar página, módulo de navegador, llaves públicas y desafío. Ninguna prueba ejerce TLS del proxy ni la aceptación de cookies por un navegador real.

| Dispositivo | Modo automático | Resultado con Google real |
| --- | --- | --- |
| Chrome de escritorio | Ventana | Pendiente (O2) |
| Chrome de Android | Ventana | Pendiente (O2) |
| Safari de iPhone | Redirección | Pendiente (O2) |

**D3:** no hay flujo de código OpenID Connect ni secreto de cliente. Solo se reconsidera el flujo si la redirección documentada falla al probarla en un iPhone real.

**O3:** antes de un evento real, publicá la app de Google como **In production**. En modo de prueba Google admite hasta 100 personas.
