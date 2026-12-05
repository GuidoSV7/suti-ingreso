# suti-ingreso: entrar con Google y sesión propia

Versión del 29-nov-2026. Reemplaza a la del 27-nov. Conserva la numeración S1 a S46 que ya usa la bitácora y agrega S47 a S58, las decisiones tomadas y las respuestas anticipadas. Antes de preguntar algo, leé `00-reglas-de-trabajo.md` y la sección «Respuestas anticipadas» de este archivo.

Tarea para el repo público `GuidoSV7/suti-ingreso`. Es una librería: cualquier proyecto la instala, la monta en su servidor y pone el botón en su página. No sabe nada de Stellar ni de Tinkazo.

Reemplaza dos cosas que hoy hace Pollar: el ingreso con Google y la sesión. Pollar cobra cada ingreso; hecho así, un ingreso cuesta un pedido al servidor propio.

## Qué entrega

- **Parte de servidor:** verifica el comprobante de Google, registra a la persona, emite una sesión propia y deja que otros servidores la comprueben solos.
- **Parte de navegador:** el botón oficial de Google y el manejo de la sesión en la página.
- **Un ejemplo que anda:** un servidor mínimo y una página para probar con un cliente de Google real.

## Reglas de construcción

- **Lenguaje:** TypeScript. Corre en Node 20 o más nuevo y en Cloudflare Workers.
- **Sin dependencias en tiempo de ejecución.** Solo Web Crypto y `fetch`. La única dependencia de desarrollo hoy es TypeScript, con versión fijada.
- **Rutas con la forma estándar** `Request` a `Response`.
- **Guardado enchufable:** una interfaz de almacén y dos implementaciones, memoria y SQLite. El de SQLite recibe una conexión síncrona inyectada: `node:sqlite` en Node 22.5 o más nuevo, o `better-sqlite3` instalado por el proyecto en Node 20. La librería no importa módulos de Node ni instala un driver.
- **Licencia MIT.**
- **Paquete:** `@suti/ingreso`, solo ESM, con tipos. Se publica en el registro propio (`registro-verdaccio.md`).
- **Idioma:** código, commits y documentación en español.
- **Referencia:** el PR #302 de `nema1502/tinkazo` (`workers/sala/src/identidad-google.ts`). Se leyó y no se copió código. Si alguna vez se copia, el archivo conserva el aviso de derechos de su autor.

## Specs

### Verificar el comprobante de Google

Google le entrega a la página un comprobante firmado (un token de identidad). El servidor nunca le cree a la página: recibe el comprobante entero y lo verifica.

- **S1.** Verifica la firma contra las llaves públicas de Google (`https://www.googleapis.com/oauth2/v3/certs`). Exige `RS256` y busca la llave por su `kid`. Cualquier otro algoritmo se rechaza.
- **S2.** Guarda las llaves de Google en memoria el tiempo que diga `Cache-Control`. Si Google contesta `no-store` o no manda `max-age`, se trata como `max-age=60`: son llaves públicas y guardarlas un minuto no tiene riesgo. Ante un `kid` desconocido las vuelve a pedir, con un freno: la primera descarga exitosa no gasta cupo y solo cuentan los refrescos que no traen la llave buscada. Si Google no contesta, las llaves ya guardadas siguen sirviendo hasta seis horas.
- **S3.** Comprueba el emisor (`accounts.google.com`, con o sin `https://`), que el destinatario sea el identificador de cliente configurado, y el vencimiento con un margen de reloj de 30 segundos.
- **S4.** Identifica a la persona por `sub`, nunca por el correo.
- **S5.** Exige un número de un solo uso (`nonce`, «desafío»): el servidor lo entrega antes del ingreso, **vence a los 5 minutos** y el comprobante tiene que traerlo. Usado una vez, no vale más. Los 5 minutos son decisión del dueño (antes eran 10): así los desafíos abandonados liberan su cupo antes.
- **S6.** Nunca lanza una excepción: devuelve la persona o un motivo fijo de rechazo. No escribe en el registro ni el comprobante ni el correo.

### Las dos formas de recibir el comprobante

- **S7.** Modo ventana: la página recibe el comprobante y lo manda al servidor como JSON.
- **S8.** Modo redirección: Google manda el comprobante directo al servidor con un formulario. El servidor hace la comprobación contra falsificación de pedidos que pide Google (`g_csrf_token`) y vuelve a la página con la sesión abierta.
- **S9.** Los dos modos terminan en la misma función de verificación y en la misma sesión.

### La persona

- **S10.** La primera vez se crea la persona con un identificador propio al azar. El `sub` de Google no se guarda en claro: se guarda su huella con un secreto del servidor (HMAC).
- **S11.** Dos ingresos simultáneos de la misma persona crean una sola fila, por una restricción de unicidad del almacén.
- **S12.** El correo verificado se guarda cifrado (AES-256-GCM), y solo si el proyecto configura `claveCorreo`. Por defecto no se guarda.
- **S13.** `borrarPersona` borra a la persona con todas sus familias, huellas y su correo. Si vuelve a entrar, es una persona nueva con otro identificador.

### La sesión

- **S14.** Un pase corto de 15 minutos, firmado con Ed25519. La página lo guarda solo en memoria y lo manda en `Authorization: Bearer`.
- **S15.** Un secreto de renovación de 30 días, de 256 bits al azar, en una cookie `__Host-`, `Path=/`, `HttpOnly`, `Secure`, `SameSite=Strict`. El servidor guarda solo su huella.
- **S16.** Cada renovación entrega un secreto nuevo y anula el anterior. Si llega un secreto ya anulado, se cierra toda esa familia.
- **S17.** Excepción a S16: durante 10 segundos el secreto anterior recibe exactamente la misma respuesta que el nuevo, sin cerrar nada (dos pestañas que renuevan a la vez).
- **S18.** El pase lleva: identificador de la persona, vía (`google`), emisión, vencimiento, familia y los datos extra del proyecto. Su forma exacta está en S51.
- **S19.** Cerrar sesión revoca la familia en el servidor. **No se manda ningún borrado de cookie** (S37): la cookie revocada queda inerte.

### Que otros servidores comprueben la sesión

- **S20.** El servidor publica su llave pública en `/.well-known/jwks.json`, con `kid`. La rotación sigue el procedimiento de `docs/sesion.md`.
- **S21.** `crearVerificadorPases(jwks, reloj?)` devuelve una función pura que comprueba un pase sin llamar a nadie. Devuelve `{ ok: true, usuario, vence, via, extra }` o `{ ok: false, motivo }`, con `motivo` en `formato`, `algoritmo`, `llave`, `firma`, `contenido` o `vencido`. Tolera 30 segundos de emisión futura (`iat`) y ningún margen en el vencimiento.

### Rutas listas para montar

- **S22.** Con prefijo configurable: `POST /nonce`, `POST /ventana`, `POST /redireccion`, `POST /renovar`, `POST /cerrar`, `GET /quien-soy` y `GET /.well-known/jwks.json`. La tabla completa está en `docs/rutas.md`.
- **S23.** Las rutas que usan la cookie comprueban `Origin` contra una lista cerrada, exigen JSON y una cabecera propia, y contestan CORS con el origen exacto. Sin comodines. Todos los POST tienen un máximo de 16 KiB de cuerpo y todas las respuestas llevan `Cache-Control: no-store`.

### Límites pensados para un evento

- **S24.** Ciento cincuenta personas entrando en cinco minutos desde la misma conexión de wifi entran todas, aunque cada una recargue la página dos veces.
- **S25.** Los comprobantes falsos se cuentan aparte, por conexión, y solo ellos se frenan.
- **S26.** Ante un rechazo por límite o un corte de red, la página conserva la sesión y reintenta respetando `Retry-After`. Nunca borra la sesión por un error que no sea «sesión inválida».

### La parte del navegador

- **S27.** Carga el guion de Google solo cuando hace falta mostrar el botón, y muestra el botón oficial. No usa One Tap.
- **S28.** Elige el modo solo: redirección en iPhone, ventana en el resto. El proyecto puede forzar uno.
- **S29.** Dentro del navegador embebido de otra app (Instagram, Facebook, TikTok) avisa que hay que abrir el enlace en el navegador del teléfono.
- **S30.** Renueva el pase antes de que venza. Con varias pestañas, renueva una sola y las demás esperan su resultado.
- **S31.** Ofrece una función que devuelve un pase vigente y avisos de «entró» y «salió».

### Admisión de desafíos por conexión (decidido el 27-nov)

- **S32.** `crearServidorIngreso` exige `claveConexion` al construirse y falla con un error claro si falta. Para pruebas o uso local se desactiva solo de forma explícita (`claveConexion: false`), documentado como inseguro en producción. La librería trae dos resolvedores: `claveConexionCloudflare` (lee `CF-Connecting-IP`) y `crearClaveConexionXForwardedFor(n)` (lee `X-Forwarded-For` con `n` proxies de confianza).
- **S33.** Cupos del almacén de desafíos: **512 pendientes por conexión** y **16.384 en total**, liberados al consumirse o vencer. Si el resolvedor devuelve `''` o `undefined` en un pedido, ese pedido va a un único grupo «sin-clave» con el mismo cupo de 512, nunca al tope global. Un cliente sin clave no puede dejar sin desafío a las conexiones con clave.
- **S34.** Las claves de conexión de más de 256 caracteres no se descartan: se resumen con SHA-256 y se usa el resumen.
- **S35.** Si el reloj de rutas y el de sesión se configuran distintos, se conserva el de sesión explícito.

### Cierre ligado a la sesión (decidido el 27-nov)

Motivo: mientras `/cerrar` actúe sobre «la cookie que llegue», un cierre viejo puede cerrar una sesión nueva que otra pestaña abrió en el medio.

- **S36.** Cada intento de cierre, incluidos los reintentos, manda en el JSON el mismo pase con el que empezó. El servidor verifica la firma y saca la familia. Lo acepta aunque esté vencido, solo para cerrar, y como máximo hasta `iat + 30 días` o el vencimiento registrado de la renovación, lo que ocurra primero.
- **S37.** El servidor revoca la familia del pase, no la de la cookie. **El servidor nunca manda un borrado de cookie para una familia revocada**, tampoco en el 401 de una renovación con cookie muerta ni en el cierre por cookie. La cookie queda inerte hasta vencer o hasta que un ingreso nuevo la pise.
- **S38.** Respuestas: `cerrado` si revocó esa familia o ya estaba revocada (es idempotente); `cierre-no-confirmado` si el pase no verifica o no se pudo comprobar. Con `{}` o sin pase, cierra por la cookie recibida. Con un pase inválido, `cierre-no-confirmado` sin recurrir a la cookie. Mismas defensas de `Origin` y CSRF que el resto.
- **S39.** En el navegador, al recibir `cerrado` se borra el pase local y se avisa a las otras pestañas con la familia cerrada. Las pestañas con otra familia no hacen nada.
- **S40.** Pruebas: la carrera A cierra, B ingresa por redirección y llega el reintento o la respuesta tardía de A (A revocada, B viva y con su cookie intacta); un pase vencido válido; uno con firma mala; un cierre repetido; una renovación con cookie revocada que devuelve 401 sin `Set-Cookie`.
- **S41.** `crearServidorIngreso` y `crearSesiones` validan al construirse que el almacén implementa `confirmarCierre`. Si falta, error al arrancar. No hay capa de compatibilidad: hasta la 1.0 los cambios de interfaz se exigen al arrancar.
- **S42.** `/cerrar` ignora la cabecera `Authorization`. La credencial sale del JSON.
- **S43.** La prueba SQLite del cierre lleva el nombre de lo que verifica. Queda pendiente una prueba con contención real entre dos conexiones.

### Plazos del navegador y cancelación (decidido el 27-nov)

- **S44.** Plazo por operación: **5 segundos** por intento para renovar y cerrar (cubre el `fetch` y la lectura del cuerpo, y al vencer suelta la cola y el candado entre pestañas). **30 segundos** para el ingreso. El ingreso nunca reenvía el mismo comprobante, porque su desafío ya se gastó.
- **S45.** Un cierre confirmado de la familia de esta pestaña, local o remoto, cancela los ingresos que todavía no enviaron su pedido y vuelve a mostrar el botón. Los pedidos ya enviados siguen su curso. Volver a mostrar el botón cancela solo el dibujo, nunca un ingreso en vuelo.
- **S46.** Una llamada explícita a `iniciar()` vuelve a consultar la cookie aunque antes haya recibido «sesión inválida». Los avisos viejos de otras pestañas se siguen rechazando.

### Recuperar un ingreso cuya respuesta se perdió (decidido el 27 y 28-nov)

- **S47.** Si el plazo del ingreso en ventana vence o la respuesta se corta, la página no reenvía el comprobante. Recupera con `POST /renovar` y `{"intento":"<nonce>"}`: el servidor entrega el pase solo si esa sesión nació del desafío que consumió ese mismo intento (la cookie de intento lo liga). Una cookie de sesión válida que no nació de ese intento no alcanza. Si no hay sesión de ese intento, se muestra el botón de nuevo con un desafío nuevo.
- **S48.** La recuperación y el ingreso siguiente respetan cada uno su `Retry-After`. Después de un 429 el botón conserva su enfriamiento.
- **S49.** Modo redirección: se mantiene el flujo de Google (GIS). El servidor limita su espera a 30 segundos, contados desde antes de leer el formulario. Si vence, responde `303` a la página sin cookies y con un código de error en la dirección (por ejemplo `?suti=reintentar`), sin datos de la persona ni del comprobante. Al cargar, la página siempre llama primero a `iniciar()`: si hay sesión, entra; si no, muestra el botón con un desafío nuevo. Una navegación cortada se recupera al volver a la app si el navegador guardó la cookie.

### Contrato con quien monta la librería (nuevo, 29-nov)

Estas piezas las necesita `suti-cuentas` para conectarse. Van antes de la versión 0.1.0.

- **S50.** La función `extra` recibe un segundo argumento con el contexto del ingreso: `extra(usuario, { correoVerificado })`. `correoVerificado` es `true` solo si Google mandó `email_verified: true`. Nunca recibe el correo. Así el proyecto puede poner `correoVerificado` en el pase sin exponer el dato.
- **S51.** Forma del pase, congelada para toda la serie 0.x: JWT compacto firmado con Ed25519. Cabecera: `alg: "EdDSA"`, `kid`, `typ: "JWT"`. Cuerpo: `sub` (identificador interno de la persona), `via`, `iat`, `exp` (segundos Unix), `familia` y `extra` (objeto JSON; se omite si no se definió). Cambiar esta forma sube la versión menor y se anota en `CHANGELOG.md`.
- **S52.** `correoDe(usuario)`: función de servidor que devuelve el correo descifrado o `null`. Existe solo si se configuró `claveCorreo`. No hay ruta HTTP para esto y no escribe en el registro. La usa el proyecto para su exportación de administrador.
- **S53.** Todo lo público se importa desde `@suti/ingreso`, `@suti/ingreso/servidor` o `@suti/ingreso/navegador`, incluidos el almacén SQLite, el verificador de pases y los resolvedores de conexión. La documentación y el ejemplo usan esos nombres, no rutas a `dist/`.
- **S54.** `depurar`: la librería no programa nada por su cuenta. La documentación dice que el proyecto llame a `almacen.depurar(reloj())` una vez por hora, y el ejemplo lo hace.

### Entrega y publicación (nuevo, 29-nov)

- **S55.** Primera versión: `0.1.0`, con `CHANGELOG.md`. Hasta la 1.0, un cambio de interfaz sube la versión menor.
- **S56.** Un guion `npm run --silent generar-llaves -- <archivo>` crea el par Ed25519 y las claves `claveSub`, `claveRenovacion` y `claveCorreo`, las escribe en ese archivo con permisos 0600 y por pantalla muestra solo el `kid` y la llave pública. Nunca imprime una clave privada.
- **S57.** El ejemplo sirve la página y la API **desde el mismo host**, para que la cookie `SameSite=Strict` funcione sin depender de subdominios. Detrás de un proxy usa `crearClaveConexionXForwardedFor(1)`.
- **S58.** Publicar es un paso del dueño (O4). El agente deja listo: `npm pack --dry-run` limpio (solo `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md`), la etiqueta `v0.1.0` propuesta en el pedido, y el comando exacto de publicación en la descripción.

## Decisiones tomadas

No se vuelven a preguntar. Cambiarlas es de la lista G2.

| # | Decisión | Fecha |
|---|---|---|
| D1 | Pase de 15 minutos y renovación de 30 días. | 27-nov |
| D2 | La librería no guarda el correo por defecto. `suti-cuentas` sí lo prende. | 27-nov |
| D4 | `no-store` de Google se trata como `max-age=60` (S2). | 27-nov |
| D5 | Los enteros de SQLite se normalizan al leer (BigInt) y se toleran 30 s de emisión futura sin extender `exp`. | 27-nov |
| D6 | Desafío de 5 minutos, 512 por conexión, 16.384 en total (S5, S33). | 27-nov |
| D7 | `claveConexion` obligatoria al arrancar (S32). | 27-nov |
| D8 | Cierre ligado al pase, sin borrado de cookie (S36 a S42). | 27-nov |
| D9 | Sin capa de compatibilidad hasta la 1.0 (S41). | 27-nov |
| D10 | Plazos: 5 s para renovar y cerrar, 30 s para ingresar (S44). | 27-nov |
| D11 | Un cierre confirmado cancela los ingresos no enviados (S45). | 27-nov |
| D12 | La recuperación de un ingreso se liga al intento (S47). | 28-nov |
| D13 | Redirección: se mantiene GIS, con 30 s de tope en el servidor (S49). | 28-nov |

Pendiente de una prueba, no de una pregunta:

- **D3.** Si el modo redirección no anda en un iPhone real, se pasa al flujo de código de OpenID Connect. El dueño no tiene iPhone a mano. Hasta que se pruebe en uno, el modo redirección se prueba forzado en Android y en escritorio, y el pedido dice «sin probar en iPhone».

## Respuestas anticipadas

Situaciones que ya aparecieron o van a aparecer. Hacé lo que dice y anotalo.

- **A1. Pruebas omitidas en Node 20.** Las que usan `node:sqlite` se omiten en Node 20 y eso es lo esperado. La entrega exige Node 24 completo y Node 20 sin fallos.
- **A2. La prueba de Workers.** `npm run test:worker`. En un worktree viejo sin ese script, `workerd test test/worker/config.capnp`.
- **A3. `tsc` no está en el `PATH`.** Usá el compilador local del proyecto (`npm exec --offline tsc`).
- **A4. TLS directo del ejemplo.** No hace falta probarlo: Suti corre siempre detrás de un proxy que termina TLS. Si la protección local bloquea el manejo del certificado de prueba, se omite y se anota.
- **A5. Google real.** El cliente de Google todavía no existe (O2). No bloquea nada: todas las pruebas usan el Google falso firmado y el pedido dice «sin probar con Google real».
- **A6. Qué aparatos hay para probar.** Del dueño: escritorio con Brave, Firefox y Chrome, y un Android con Brave. No hay iPhone ni Chrome de Android. La tabla de resultados lleva esas cuatro filas y marca las demás como «sin probar».
- **A7. Dónde corre el ejemplo con Google real.** En el VPS 2, en un solo host. Desplegarlo es de la lista G2: dejá el `Dockerfile`, el compose y la lista de variables en `ejemplo/` y pedilo en el informe del pedido.
- **A8. Qué origen se registra en Google.** Primero se intenta con el host `sslip.io` del VPS 2. Si Google lo rechaza («origin not allowed» o «must end with a public top-level domain»), hace falta un dominio propio: es un paso del dueño y se le avisa una sola vez.
- **A9. One Tap, FedCM, otros proveedores (Apple, correo).** Fuera de alcance. No se agregan aunque una revisión los sugiera.
- **A10. Un almacén para Workers (D1, KV, Durable Objects).** Fuera de alcance. Alcanza con la guía que ya está en `docs/sesion.md`.
- **A11. La revisión dice que algo «rompe a los adaptadores existentes».** No existen: no hay ninguna versión publicada. Vale D9.
- **A12. La revisión marca como retroceso un número decidido** (5 minutos, 512, 30 s). Vale la tabla de decisiones. Asegurate de que el número y su motivo estén en `docs/` antes de abrir la revisión.
- **A13. Un hallazgo pide un cambio de servidor mientras corregís el navegador (o al revés).** Hacelo en un corte separado sobre la misma base, con su revisión, y después apoyá el otro corte en él. No hace falta permiso para separar.
- **A14. La corrección de una revisión necesita tocar un archivo de prueba fuera del plan** (pasó con `test/worker/prueba.mjs`). Tomá la recuperación que ofrezca el proveedor. Si no ofrece, corte nuevo.
- **A15. Textos para la persona.** La librería devuelve códigos fijos, no frases. Los textos los pone el proyecto. El ejemplo los muestra en español.
- **A16. Registro.** Motivos fijos y contadores. Nunca el correo, el comprobante, el pase, la cookie ni la IP en claro (la clave de conexión se usa resumida).
- **A17. El guion de Google no se puede fijar a una versión.** Se carga de `accounts.google.com/gsi/client`. Las pruebas usan un GIS falso. Si Google cambia algo, se ve en la prueba con el cliente real.
- **A18. Navegadores.** Las dos últimas versiones de Chrome, Firefox, Safari y Brave. Los navegadores embebidos se avisan (S29) y no se soportan.

## Pendientes ya clasificados

No bloquean la 0.1.0. Van a `odd/tasks/suti-ingreso-pendientes.md` y se hacen después de la primera versión, salvo indicación.

| Origen | Qué | Cuándo |
|---|---|---|
| Sesión `R4-002` | La renovación se guarda antes de firmar el pase; un fallo entre los dos pasos pierde la respuesta. | Primero después de la 0.1.0. |
| Sesión `R1-001` | Las huellas de SQLite crecen sin límite por familia activa. | Con `depurar`. |
| Sesión `R3-002` | Las pruebas SQLite entre procesos no pasan el flag de Node al proceso hijo. | Al tocar esas pruebas. |
| Sesión `R4-003`, navegador `R3-002` | Una espera síncrona de SQLite bloquea el bucle de eventos. | Después de la 0.1.0. |
| Google `R1-001`, `R1-002` | Presión sobre el cupo de descargas al arrancar. | Después de la 0.1.0. |
| Google `R4-002` | Un almacén remoto podría consumir el desafío después del plazo. | Con el primer almacén remoto. |
| Rutas `R4-002` | Límite de admisión del anfitrión, aparte del de la librería. | Documentarlo en `docs/rutas.md` ahora (es texto). |
| `S43` | Prueba de contención real del cierre en SQLite. | Antes de la 0.1.0 si entra en un corte chico. |

## Lo que falta, en orden

1. **Cerrar T11** (`7e82f5c`): tomar la recuperación que ofrece el proveedor (G3) y terminar su revisión.
2. **S50 a S54** en un corte con su revisión.
3. **Integrar en `feat/ingreso-google`**: T8, T9, T11, T10 y el corte de S50 a S54, con `cherry-pick -x`.
4. **S55 a S58.**
5. **Puerta de entrega (G9)** sobre la punta integrada: Node 24 completo, Node 20, Workers, verificación en clon normal y revisión. Si el rango excede el presupuesto, por cortes: Google; sesión y almacenes; rutas; navegador; ejemplo y documentación; uniones.
6. **Subir la rama y abrir un solo pedido a `main`.** No unir.
7. Después de que el dueño una: él publica la 0.1.0 (O4) y `suti-cuentas` la instala.

## Pasos del dueño

- **O1.** Hecho: el repo existe.
- **O2.** Crear el cliente de Google (tipo «Web application») con el origen y la dirección de vuelta del ejemplo. Ver A8.
- **O3.** Antes de un evento real, publicar la app de Google como «In production». En modo de prueba Google admite hasta 100 personas.
- **O4.** Publicar: como el dueño autorizó publicar en chat (unir y publicar el 3-dic-2026), la ruta queda con publicación automática (S16 del registro): el secreto `CLAVE_PUBLICAR` tiene que tener el token publicador una vez creado, y con la etiqueta `v0.1.0` empujada el workflow `.github/workflows/publicar.yml` construye, corre las pruebas y publica en el registro propio. En manual, `npm publish --registry https://registro-187-127-19-244.sslip.io` desde un checkout limpio.
- **O5.** Probar en un iPhone antes de abrirlo a gente con iPhone (D3).

## Cómo se comprueba

- Google falso firmado, un caso por cada rechazo: otro cliente, otro emisor, otra firma, llave desconocida, algoritmo cambiado, cuerpo cambiado, sin firma, vencido, desafío equivocado y repetido.
- Sesión: renovar, rotación, secreto anulado que cierra la familia, dos pestañas, cierre ligado y sus carreras.
- Carga: 150 personas desde una misma conexión, cada una con dos recargas, todas adentro.
- Redirección: la vuelta con la comprobación contra falsificación, el tope de 30 s y el regreso con cookie válida.
- Con Google real, cuando exista O2: la tabla de A6.

## Qué queda fuera

- Todo lo de Stellar. Eso es `suti-cuentas` y `suti-firma`.
- Otros proveedores de ingreso, One Tap y FedCM.
- Publicar en npm público.
- Abrir issues o pedidos en `nema1502/tinkazo`.

## Tasks

- T1 — S1–S6, S25 (verificación): worktree Google; riesgo 2; `bd8169c`, corrección `26799a2`; 30 pruebas pasan en Node 20 y 24; revisión nativa escalada, no aprobada.
- T2 — S10–S21: worktree de cuentas y sesión; riesgo 2; `49b06a5`; 11 pruebas locales, incluidas dos regresiones SQLite entre procesos; verificación independiente del límite en la transacción aprobada.
- T3 — S26–S31: worktree de navegador; riesgo 2; `e8ac43b`, `4086dd9`; 20 pruebas simuladas. Los dos fallos adicionales hallados al integrar se reprodujeron en RED y pasaron en GREEN, también en la revalidación independiente.
- T4 — S5, S7–S9, S22–S25: rutas, desafío ligado al navegador y prueba integrada; riesgo 2; `4b7658e`, `4e1ba9e`; 11 pruebas de rutas, 2 de integración firmada y workerd local sin Google real.
- T5 — S7–S9, S27–S29, D3, O2: ejemplo, documentación y verificación en runtimes; `62a92aa`; HTTP por loopback en modo proxy, GIS falso e instalación local desde Git probados. Verificación independiente sin bloqueantes funcionales; TLS directo, proxy TLS real y Google real pendientes.
- T6 — Verificación independiente y entrega: revalidación local e independiente registrada. El PR único a main, sin merge ni publicación, está pendiente por revisión nativa escalada; no se intentó el push.
- T7 — S32–S35: corrección `c14af30`, comprobada de forma independiente y revisada en `review-15cfbd7657ad4219`; integrada como `72eca70`.
- T8 — S36 (servidor), S37–S38, S40–S42: contrato de cierre en sesiones, almacenes y rutas; base `72eca70`; riesgo 2; `ba99b6b` y corrección `31e924f`; revisión `review-5baade11aa189503` aprobada; no integrar sin T9.
- T10 — S43: nombre de la prueba SQLite corregido en `fb9c76c`, comprobación 1/1, worktree separado; prueba de contención real pendiente.
- T9 — S36 (cliente), S39–S40 y bloqueantes de navegador: cliente `bd98340` y `2dbae47` sobre T8 aprobado en `31e924f`; riesgo 2; verificación independiente completada; revisión nueva `review-bdbb01b3641e6a66` escalada sin continuación. No consumir el plan de navegador anterior.

Entrega: `single-pr` (pedido explícito a `main`), con commits revisables por comportamiento. Estimación inicial: 1.500–2.500 líneas de implementación, pruebas y documentación; no incluye el lockfile.

- T11 — S44–S46: corrección separada sobre `2dbae47`; riesgo 2; commit `673cb27`; verificado en clon normal; revisión nueva `review-0c2ad0f436e51257` requiere corrección (plan no consumido). `review-bdbb01b3641e6a66` queda reemplazada en el seguimiento, sin alterar su estado nativo.

- T12 — S50–S54: contrato de integración; `e94d5be` corrige el arranque en Node 20.0–20.5 para `review-eebc30d31d8c25a1`. Revisión nativa aprobada y consumida para `1e9bed5..e94d5be`; G6 independiente aprobado para S50–S54.
- T13 — Integración ordenada de T8, T9, T11, T10 y T12 en `feat/ingreso-google`, con `cherry-pick -x`. Integrado hasta `6e47891`; 18 cherry-picks, árbol idéntico al ensayo corregido y seguimiento conservado. G9 pendiente.
- T14 — S55–S58: versión, llaves y ejemplo integrados. `8afd907` incluye el changelog en el paquete; comprobar `npm pack --dry-run` en la punta de entrega. La etiqueta `v0.1.0` se propone, y el comando `npm publish --registry https://registro-187-127-19-244.sslip.io` queda para la descripción del pedido y para el dueño.
- T15 — G9: suite completa, tipos, Worker, imagen, paquete, G6 y revisión sobre la punta de entrega; luego un único pedido a `main`, sin unir ni publicar. Entrega pendiente.

- T16 — S47, S49: corregir recuperación del servidor y tiempo de redirección para T11 en `feat/suti-recuperacion-servidor`, riesgo 2, corte independiente. En curso.
- T17 — S44–S48: corregir recuperación del navegador para cerrar T11, encima de T16; riesgo 2, corte independiente. Pendiente.

- T18 — S55–S56: preparar versión inicial y guion de llaves en un worktree separado. Integrar después de T12/T13; S57–S58 quedan en T14. Corrección `1ad133e` verificada por G6; `review-e5df7428bc6ed359` aprobada y consumida para `f2560ed..1ad133e`. Integrado hasta `f0ecb74` (15/15 pruebas en cada Node).

- T19 — S57, A7: imagen, Compose y variables en `c36962b`; aislamiento por cliente en `d13694a`. S57/A7 verificados por G6 en `d13694a` y revisión aprobada y consumida. Integrado después de T13 en `1f5d9ba` y `7e94a75`; no se desplegó.

- T20 — Pendiente «Sesión `R4-002`»: `26a6739` corrige `renovar` y `recuperar` con un reintento determinista de firma; 14/14 enfocadas; RED 2/2 y GREEN 14/14 en clon normal; commit de integración `4f21105`. Cerrado.
- T21 — Pendientes «Google `R1-001`, `R1-002`»: medido sin defecto (0 descargas al arrancar, 1 por camino completo y compartida); `39a3475` agrega las pruebas cerco con RED comprobado inyectando un exceso simulado; 40/40; commit de integración `9ee7603`. Cerrado.
- T22 — Pendientes «`S43`», «Sesión `R4-003`» y «Sesión `R3-002`»: `8c6c358` agrega la prueba de contención real entre dos conexiones, el reintento asíncrono de 20 ms con tope de 5 s y el traslado de la bandera de SQLite al hijo; RED 2/2 y GREEN 10/10 en clon normal; commit de integración `53ad14c`. Cerrado.



- T26 — Issue #17 «Puerta de borrado de persona por correo para Suti cuentas»: buscar el `usuario` desde el correo/huella en un carril con la sesión real y el correo cifrado, sin datos personales en el log y respuesta no-error para la persona sin sesión (borrada:false / usuario:null). Decidir variante (a) buscarPorCorreo + borrarPersona o (b) solo puerta de búsqueda: rama `feat/correo-borrado`. En curso.
- T27 — Pendiente R4-002 (doble falla de firma en `recuperar`): prueba con dos fallas seguidas que muestra el consumo del intento; proponé un arreglo (nuevo intento al recuperarse) o dejalo anotado como aceptado: rama `feat/firma-recuperar`. En curso.
- T28 — Hallazgo revisión «reloj del cliente adelantado >15 min impide ingresar», `src/navegador.ts`: reproducir con prueba y corregir (o nocimiento justificado): ronda 3b. Pendiente.
- T29 — Hallazgo «varias pestañas adoptan otra cuenta sin avisar», `src/navegador.ts`: reproducir y resolver: ronda 3b. Pendiente.
- T30 — Hallazgo «IPv6 esquiva el límite por conexión y puede bloquear /nonce», `src/limites.ts`: reproducir y resolver: ronda 3b. Pendiente.
- T31 — Hallazgo «nonce vencido en modo redirección muestra JSON crudo»: reproducir y resolver: ronda 3c. Pendiente.
- T32 — Hallazgo «el botón desaparece si falla el remontado» (fila `review-c59995430c8a2c75 R2-003`): reproducir y resolver: ronda 3c. Pendiente.
- T33 — Doc falsa: `README.md` omite `claveConexion`; revisar `docs/rutas.md` (con el prefijo vacío) y `docs/navegador.md`: rama `feat/docs-falsas`. En curso.
- T23 — Pendientes `review-65b423eedf43d618` filas `R1-001` (`.dockerignore`) y `R4-001` (`ejemplo/compose.yaml`): excepción de `src/` solo archivos TS y política de reinicio del ejemplo: rama `feat/docker-reinicio`. Cerrado con `18d7f45` (PR #18).
- T24 — Pendientes `review-65b423eedf43d618` filas `R2-001`/`R3-001` (margen del certificado efímero en `test/ejemplo.test.mjs`) y `R2-002`/`R3-002` (`test/ejemplo-contenedor.test.mjs`): rama `feat/ejemplo-cert`. Cerrado con `65c8001` (PR #18).
- T25 — Pendientes `review-eebc30d31d8c25a1` filas `R2-001`/`R2-002` (`docs/sesion.md`, `test/contrato-publico.test.mjs`): rama `feat/constitu-correo`. Cerrado con `f67c87c` (PR #18).


## Log

### L13 — 3-dic: cierre del pedido #1 y publicación de 0.1.0

El pedido #1 quedó unido (merge `f9f3fe2`) y la 0.1.0 quedó **publicada** en el registro propio. Secuencia cerrada, con los issues #5–#13 como seguimiento:

1. Rescate de los 3 arreglos de `fix/g5-paquete` desde el bundle del VPS, por PR #2 (unido). Suite 218/218 Node 24 y workerd PASS.
2. Workflow `publicar.yml` corregido por PR #3 (unido): `scope: '@suti'` en setup-node, consulta de versión que sigue solo con 404, comprobación de etiqueta y `fetch-depth: 0`.
3. Bitácora del registro corregida por PR #4 (unido): la pendiente de S8/S15 era falsa (config por defecto de la imagen, no `VD_CONFIG`); lo real es S11/S14 y quedó escrito con `publish: suti-publicar` sin el doble `$`. El cambio del compose del registro va en GuidoSV7/suti#3.
4. Corrección del dueño en PR #14 (unido): npm 11 avisaba `always-auth` por stderr y la prueba del paquete exigía stderr vacío; se quitó always-auth del `.npmrc` de setup-node, se movió la etiqueta y se publicó.
5. Publicación: run `47201659194` verde con la etiqueta `v0.1.0` sobre la punta `27305c6`. `npm view @suti/ingreso@0.1.0` en el registro responde `0.1.0` (HTTP 200). Issue #12 cerrado por el dueño.

Lo que no se probó y queda anotado: Google real (O2), modo redirección en iPhone (O5/D3) y el despliegue del ejemplo (G2.2). La etiqueta suelta `siguiente` la creó el agente el 3-dic por pedido del dueño, para marcar la punta de integración en los issues b–h; se propone moverla a la punta del pedido siguiente o retirarla cuando ya no sirva, con palabra del dueño.

Pendiente conexo: `suti-cuentas` pasa a instalar el paquete publicado (GuidoSV7/suti#6), la protección de `main` la decide el dueño (#11) y los despliegues del registro (c/e) siguen con su sí línea por línea.

### L12 — 3-dic: corrección del dueño sobre el registro y sus instrucciones

> Ver evento del 3-dic en el chat. Correcciones, en este orden, cada una por rama y PR: (1) rescate de los 3 arreglos de `fix/g5-paquete` desde el bundle del VPS; (2) tres correcciones al workflow `publicar.yml` (scope `@suti`, consulta de versión solo-404, etiqueta comprobada); (3) lo del registro que se anotó como pendiente es **falso** — se leyó la config por defecto de la imagen, no la de `VD_CONFIG`, que no tiene proxy y ya cumple S7, S8 y S15; lo que falta es S11/S14: solo `suti-publicar` puede publicar; (4) rehacer las instrucciones del token a nombre de `suti-publicar`; (5) proponer protección de rama `main`. Nada a `main` directo; no crear etiquetas ni publicar ni borrar ramas sin palabra del dueño.

Desplegado en el registro real (`VD_CONFIG`): sin uplinks, `unpublish: nadie` (S7/S8/S15 cumplidos). Los dos despliegues acordados para S11/S14, **sin aplicar sin el sí del dueño**:

- **Despliegue 1:** `max_users: 2` para crear el usuario `suti-publicar`.
- **Despliegue 2:** `max_users: -1` y `publish: suti-publicar` en `@suti/ingreso` y `@suti/*`.

El token de publicación va a nombre de `suti-publicar` (no `guidosv`, que administra). El secreto de GitHub se carga con `gh secret set CLAVE_PUBLICAR --repo GuidoSV7/suti-ingreso` interactivo, sin `--body`.

### L11 — 30-nov: estado y plan de la puerta de entrega

Revisión de estado: todos los cortes del spec están integrados y aprobados en `feat/ingreso-google` (`fec462b`). T11 cerrada vía T16 (servidor) y T17 (navegador); T12, T18 y T19 aprobadas e integradas; S58 corregido (`8afd907`). El único paso pendiente del spec es la puerta de entrega (G9) y, después, el pedido único a `main`.

Plan para G9, en tres carriles de worktree (G10):
- **Carril A:** suite completa en Node 24 y Node 20 (con omisiones SQLite esperadas, A1) y `npm run test:worker`, bajo `heavy`.
- **Carril B:** verificación independiente en clones normales con dependencias copiadas (G6).
- **Carril C:** construcción de la imagen del ejemplo y `npm pack --dry-run` limpio (S58, T14).

El commit de esta entrada de bitácora es la punta de entrega sobre la que corren los tres carriles. Con la puerta cumplida se sube la rama, se abre el pedido a `main` (sin unir ni publicar), se propone la etiqueta `v0.1.0` y la descripción lleva el comando de publicación.

Resultados de la puerta, sobre la punta `430fc45` (incluye dos añadidos de esta sesión, ver abajo):

1. Suite completa Node 24.22.1: 216/216 (214 pasan, 2 omitidas por `node:sqlite`, A1).
2. Suite completa Node 20.20.2: 216/216 (206 pasan, 10 omitidas por `node:sqlite`, A1).
3. Comprobación de tipos y construcción (`tsc -p tsconfig.json`): verde.
4. `npm run test:worker` (workerd 1.20261201.1): PASS.
5. Imagen del ejemplo (`ejemplo/Dockerfile`, contexto raíz): verde.
6. `npm pack --dry-run --json`: 26 archivos, solo `dist/`, `README.md`, `LICENSE`, `CHANGELOG.md` y `package.json` (S58).
7. Verificación independiente (G6) en un clon normal `/tmp/suti-g9-verif-final/` (commit `430fc45`, `npm ci` desde el lockfile): Node 24 216/216, Node 20 216/216 (omisiones SQLite esperadas), workerd PASS. Evidencia: `/tmp/suti-g9-evidencia-g9/` (`g6-node24.log`, `g6-node20.log`, `g6-worker.log`; clones borrados después de la corrida).
8. Revisión automática: no disponible en esta instalación (RDD desactivado; `gentle_review status` devuelve `rdd_disabled`). Se registra sin acuse en el pedido, con las pruebas de esta bitácora como evidencia (G5, aceptación por evidencia).

Detectado y corregido en la sesión (2 añadidos, en la punta como `31398d9` y `430fc45`):

- `test(S58)`: la prueba exigía `stderr` vacío, pero npm 10 (Node 20) escribe el aviso de `prepare` en stderr aunque `npm pack` corra con `--ignore-scripts`. El tarball era idéntico en ambos npm (comparado byte a byte). Se tolera el aviso y se rechazan `npm error|npm warn`. RED reproducido solo en Node 20; GREEN en Node 24 y 20 (216/216 cada uno).
- `paquete(trabajo)`: el guion `test:worker` pedía `workerd`, que no estaba declarado y faltaba en un checkout limpio. Fijado `workerd@1.20261201.1` (Apache-2.0, permisiva, G3) como dependencia de desarrollo, sin impacto en el paquete publicado.

Además se marca como conseguido el pendiente «documentar el límite de admisión del anfitrión» (ya está en `docs/rutas.md`, líneas 67 y 83, comprobado en la punta).

### L1

Leé odd/tasks/suti-ingreso.md. Es la librería de ingreso de Suti: entrar con Google y sesión propia. Hacé la tarea completa.

1. Trabajá en una rama y abrí un pedido a main cuando termine. No unas nada sin mi palabra.
2. El cliente de Google real todavía no existe. Hacé todas las pruebas con un Google de mentira, como dice la tarea, y dejá el ejemplo listo para cuando lo tenga.
3. El verificador del PR #302 de nema1502/tinkazo sirve de referencia. Ese repo se lee, no se toca. Si copiás código de ahí, el archivo conserva el aviso de derechos de su autor.
4. No publiques el paquete en npm ni en el registro propio. No abras nada en el repo de Tinkazo.
5. Al terminar, decime qué quedó probado y qué no, sin adornarlo.

### L2

Trabaja en Worktrees paralelos

### L3 — Evidencia de ejecución

- Se consultó el PR #302 de Tinkazo en `c24483b8eefd96605560efe7ca4e544377677c29` solo como referencia; no se copió código.
- Se trabajó en worktrees de Google, sesión, navegador, rutas y ejemplo; la rama de integración es `feat/ingreso-google`.
- `review-1be64d7604ce1f2c`: riesgo alto, permiso concedido; la única corrección fue rechazada por el validador y la autoridad escaló (`targeted_validator_rejected`, `R1-001`, `R3-001`, `R4-001`). No equivale a aprobación de entrega. La base de esa unidad fue `ad41e24` (`under_budget`, sin revisión debida para la preparación).
- Perfil de carga firmado: 150 identidades distintas en 298 segundos de reloj simulado desde la misma conexión, alternando comprobantes con firma inválida. No se mandaron pedidos a Google.
- Node 20.20.2: prueba del driver SQLite `better-sqlite3@12.9.0` inyectado, ingreso, giro, repetición exacta y cierre; pasó. Workerd local: RS256, Ed25519, dos campos de cookie, giro y verificación offline; pasó.
- Con el ejemplo integrado y el ajuste de navegador: Node 24, 89/89; Node 20, 85 pasaron y 4 omitidas por falta de `node:sqlite`. Workerd, instalación desde el commit Git local e imports públicos: pasaron. TLS directo no se ejecutó: la protección local bloqueó el manejo de la clave del certificado de prueba.
- La verificación independiente probó el bloqueo SQLite de dos procesos y que cinco rechazos firmados o de renovación/cierre conservaran el SHA-256 del archivo. El ejemplo en modo proxy pasó en loopback con cabeceras reenviadas no confiables y con el flujo firmado de punta a punta. No se probó un proxy TLS real.
- Revalidación independiente de `4086dd9`: 2/2 regresiones y 20/20 de la unidad en Node 24. Una pestaña nueva respeta el `Retry-After` de la otra y un fallo reciente de red no invalida un aviso de cierre confirmado más antiguo.
- Evaluación nativa `high_risk`, pendiente de revisión: sesiones, navegador y su corrección, rutas, conexión entre verificador y sesión, ejemplo. No se abrió el PR ni se publicó el paquete.

### L4 — Decisión del dueño sobre `review-bcc0e55316cdccc2`

«El dueño acepta el cambio. El escenario de R4-001 no se reproduce con max-age=60; prueba en test/google.test.mjs».

Pasaron las dos pruebas enfocadas en Node 24 y Node 20; en Node 24 también pasó la suite completa (94/94). El proveedor no acepta texto libre como motivo de `abandon`: ofrece `operator_disposition` o `retired_schema`. El dueño autorizó `operator_disposition`, pero el proveedor devolvió `native-abandon-ineligible`; el inventario estaba completo y válido, sin salida ofrecida. No se abandonó ni se aprobó la revisión.

### L5 — Revisión por tramos: sesión

El dueño autorizó normalizar los enteros de SQLite al leer y tolerar 30 segundos de emisión futura sin extender `exp`. Pasaron las 13 pruebas de sesión, incluidas las regresiones de revocación y gracia con lecturas BigInt y de relojes separados. Gentle AI aprobó `review-9651be115e9da8af` y confirmó el consumo de su autoridad en el worktree de sesión. La corrección `0e0483c` se incorporó en la rama de entrega como `757caf1`.

Informativos pendientes de sesión, en orden de seguimiento:

1. **`R4-002` — primero para después.** La renovación se guarda antes de firmar el pase nuevo; un fallo entre los dos pasos puede perder la respuesta.
2. `R1-001` — crecimiento de huellas SQLite sin un límite por familia activa.
3. `R3-002` — las pruebas SQLite entre procesos no trasladan al hijo el flag de habilitación en Node cuando hace falta.
4. `R4-003` — una espera SQLite síncrona puede bloquear el bucle de eventos bajo contención.

### L6 — Revisión por tramos: rutas

La revisión `review-423c75e9c661c764` abrió una corrección de hasta 200 líneas para R1-001 (admisión de desafíos) y R3-001 (reloj de sesión). Decisión del dueño:

> Aplicar el cupo y conservar el reloj de sesión, con estos números:
>
> - 512 desafíos pendientes por conexión, liberados al consumirse o vencer.
> - Tope global de 16.384 en el almacén predeterminado.
> - Vencimiento del desafío en 5 minutos en lugar de 10, así los abandonados se liberan antes.
> - Si los relojes de ruta y de sesión se pasan distintos, conservá el de sesión explícito, no lo pises.
>
> Agregá una prueba con 150 personas desde la misma conexión, cada una recargando dos veces, que entren todas. Anotá R3-002, R3-003, R4-001 y R4-002 como pendientes; R3-003 y R4-001 son el mismo caso: si falla la sesión después de gastar el desafío, la página tiene que pedir uno nuevo sola, sin que la persona vuelva a tocar el botón de Google.
>
> Después seguí con navegador y ejemplo.

Informativos pendientes de rutas (no incluidos en la corrección):

- `R3-002` — claves del resolvedor de conexión de más de 256 caracteres se descartan sin aviso en el limitador de comprobantes.
- `R3-003` y `R4-001` — si falla la sesión después de consumir el desafío, la página debe pedir un desafío nuevo automáticamente, sin que la persona vuelva a tocar el botón de Google.
- `R4-002` — revisar la admisión del host y los efectos de abandonos masivos en el almacén compartido.

Corrección `ac56a5e` en el worktree de rutas (120 líneas de diff de las 195 declaradas). RED: cuatro fallos esperados; la prueba de 450 desafíos pendientes y 150 ingresos ya pasaba en la base. GREEN: 30/30 en Node 24 y `workerd test test/worker/config.capnp` local aprobado. El primer intento de ejecutar `npm run test:worker` falló porque ese worktree no contiene el script; se usó directamente el comando de Workerd.

Gentle AI escaló `review-423c75e9c661c764`: `targeted_validator_rejected` para R1-001 y R3-001, transición terminal `native_stop_required`, sin continuación ofrecida. No se integró la corrección a la rama de entrega. Antes de revisar navegador, hay que alinear su vigencia local y la documentación con los cinco minutos de rutas, si se incorpora la corrección.

Verificación independiente en Node 24.22.1: base 1/6, candidato 5/6 (ambas ejecuciones con salida 1). Queda un bloqueante distinto del resultado nativo: `src/nonce.ts` trata la clave explícita `''` como `undefined`. El pedido 513 para esa misma clave devuelve 200 en vez de 503 sin cookie. Los demás casos confirmaron el cupo con clave no vacía, vencimiento exacto, tope global, relojes separados y 150/150 ingresos con dos recargas por persona. No se cambió el candidato escalado.

### L7 — Corrección local posterior al cierre no disponible

> Autorizo cerrar review-423c75e9c661c764 con operator_disposition (actor GuidoSV7), motivo: reemplazada por una corrección nueva. Después abrí una revisión nueva sobre el commit corregido.
>
> Correcciones:
>
> 1. R1-001 sin clave de conexión: que crearServidorIngreso exija claveConexion al construirse y falle con un error claro si falta. Para pruebas o uso local, permití desactivarlo solo de forma explícita (por ejemplo claveConexion: false), documentado como inseguro en producción. Incluí dos resolvedores listos: uno que lea CF-Connecting-IP para Cloudflare y otro que lea X-Forwarded-For con una cantidad de proxies de confianza configurable (Suti va detrás de Traefik en el VPS 2).
>
> 2. Clave vacía: si el resolvedor devuelve '' o undefined en un pedido, que no caiga en el tope global. Que vaya a un único grupo "sin-clave" con el mismo cupo de 512. Prueba: el desafío 513 de ese grupo devuelve 503 sin cookie.
>
> 3. R3-002: las claves de más de 256 caracteres no se descartan; se resumen con SHA-256 y se usa ese resumen como clave. Prueba de ruta que llegue a 429 con Retry-After usando una clave larga.
>
> 4. TV-001: los 5 minutos de vencimiento son decisión del dueño, no un retroceso. Anotalo así en docs/rutas.md y en odd/tasks/suti-ingreso.md, para que la revisión lo tome como intención.
>
> Mantené la prueba de 150 personas con dos recargas, ahora con el resolvedor configurado. Agregá otra prueba: un cliente sin clave no puede dejar sin desafío a las conexiones con clave.
>
> Cuando la revisión nueva apruebe, alineá navegador a los 5 minutos y seguí con navegador y ejemplo. Sin push ni PR todavía.

Los cinco minutos son una decisión explícita del dueño, no un retroceso. El proveedor rechazó el cierre solicitado (`native-abandon-ineligible`, sin mutación); el inventario completo y válido no ofreció salidas. Después de conocer el rechazo, el dueño eligió «Preparar y probar un commit local separado», sin sustituir la revisión anterior, iniciar una nueva, integrar, hacer push o abrir PR.

Commit local `c14af30` en `feat/suti-correccion-local-rutas`; el árbol de Git coincide con el índice verificado. El verificador independiente confirmó S32–S35, incluidos el rechazo de NBSP, la importación documentada y el aislamiento del grupo sin clave. Node 24: 39/39; Node 20: 34 pasaron y cinco se omitieron por falta de `node:sqlite`; Workerd: 1/1. No se probaron proxies desplegados. La evaluación nativa declaró riesgo alto y en ese momento no se inició revisión por disposición expresa del dueño.

### L8 — Aprobaciones de rutas y ejemplo; corrección de navegador

> Hagamos todo lo que falte, trabaja en worktress paralelos

Gentle AI ofreció una revisión nueva para el tramo corregido, distinta de la autoridad escalada anterior. `review-15cfbd7657ad4219` aprobó rutas sobre `c14af30` y confirmó el consumo de la autoridad. Los archivos de rutas coinciden con el candidato aprobado y se incorporaron en `72eca70`; la suite integrada dio 109/109 en Node 24, 104 pasaron y cinco se omitieron por `node:sqlite` en Node 20, y Workerd pasó. `review-67a15b6483b1ab49` aprobó el ejemplo (`62a92aa`); 15/15 pruebas específicas en su worktree y sus archivos coinciden con la rama integrada. Google, TLS desplegado y dispositivos reales no se probaron.

Navegador: `06faa8e` alinea el desafío local de ventana a cinco minutos. Un primer fixture agotó el plazo porque no tenía respuesta prevista para el envío indebido. Con el fixture determinista se observó RED a 300.000 ms y luego GREEN 63/63. El verificador independiente confirmó el cambio por inspección pero su preparador rechazó el worktree; no ejecutó pruebas independientes. `review-73014860193ef7a2` abrió un único plan de hasta 200 líneas de diff para R1-001, R3-001, R3-002, R4-001, R4-002 y R4-003. No se presentó el plan ni se integró `06faa8e`. El dueño eligió conservar la sesión nueva y avisar si no se puede confirmar el cierre de la anterior. Si se necesita un cambio de servidor, se separa sin consumir el plan actual de navegador.

La comprobación de alcance confirmó que la corrección completa de R1-001 y R4-003 requiere servidor: una redirección en otra pestaña puede reemplazar la cookie `HttpOnly` sin aviso al cliente. `POST /cerrar` recibe `{}` y no puede distinguir la familia original de la nueva. Tampoco puede darse por confirmado el cierre a partir de un aviso sin familia ni borrar incondicionalmente la cookie con una respuesta atrasada. El plan de navegador de 200 líneas permanece sin consumir.

### L9 — Cierre ligado a la sesión: contrato nuevo y separado

> Sí, implementar el cierre ligado a la sesión, en un worktree y una revisión separados. Construilo encima de la corrección de rutas que va a la revisión nueva (cupo con clave de conexión obligatoria), para no chocar con esos archivos.
>
> Contrato:
>
> 1. Cada intento de cierre, incluidos los reintentos, manda el mismo pase con el que empezó. El servidor verifica la firma y saca la familia. Lo acepta aunque esté vencido, solo para cerrar, y como máximo hasta la vida máxima de la familia.
> 2. El servidor revoca la familia del pase, no la de la cookie. Borra la cookie solo si es de esa misma familia. Si es de otra, no la toca.
> 3. Respuestas: "cerrado" si revocó esa familia o ya estaba revocada (es idempotente). "cierre-no-confirmado" si el pase falta, no verifica o no pudo comprobarlo. En ese caso no toca ninguna cookie.
> 4. Sin pase (por ejemplo, una pestaña recargada que no lo tiene), cerrar con la cookie como hoy, también con "cerrado" o "cierre-no-confirmado".
> 5. Mismas defensas de Origin y CSRF que el resto de las rutas.
>
> Pruebas: la carrera del caso (A cierra, B ingresa por redirección, llega el reintento de A): A queda revocada, B sigue viva y su cookie intacta. También un reintento tardío, un pase vencido válido, uno con firma mala y un cierre repetido.
>
> Orden: primero la revisión nueva de rutas, después esta, después la corrección de navegador apoyada en este contrato. Sin push ni PR.

Decisión posterior del dueño, que reemplaza el borrado de cookie:

> Revocar sin enviar un borrado de cookie. La regla vale para todas las rutas: el servidor nunca manda Set-Cookie de borrado para una familia revocada, tampoco en el 401 de una renovación con cookie muerta. Esa cookie queda inerte hasta vencer o hasta que un ingreso nuevo la pise.
>
> Tu interpretación es correcta: sin pase, cierre por cookie; con pase inválido, cierre-no-confirmado sin recurrir a la cookie.
>
> En el cierre por cookie (sin pase) tampoco mandes borrado: revocá la familia de la cookie recibida y listo.
>
> Del lado del navegador, al recibir "cerrado" se borra el pase local y se avisa a las otras pestañas con la familia cerrada; las pestañas que tengan otra familia no hacen nada.
>
> Pruebas: la carrera de A y B con la respuesta de A llegando después del ingreso de B (B intacta), y una renovación con cookie revocada que devuelve 401 sin Set-Cookie. Documentá en docs/rutas.md que las cookies revocadas quedan inertes en el navegador. Base 72eca70, sin push ni PR.

T8 `ba99b6b`: 113/113 en Node 24; 107 pasaron, seis omitidas por `node:sqlite` en Node 20; Workerd 1/1. Verificación independiente: 9/9 en Node 24; cinco pasaron y cuatro se omitieron por `node:sqlite` en Node 20. Confirmó la carrera A/B, plazos exclusivos, idempotencia y aislamiento en memoria y SQLite; el árbol del commit es el verificado. El navegador anterior espera `204`, por lo que no se integra ni se entrega T8 sin T9.

La revisión separada `review-5baade11aa189503` sobre `ba99b6b` pidió una única corrección de hasta 189 líneas de diff. Los siete bloqueantes se agrupan en dos: adaptadores antiguos aceptados al montar pero incapaces de confirmar el cierre, y rechazo de un encabezado `Authorization` ajeno aunque el cuerpo delegue a la cookie. El informativo R2-003 sobre el nombre de la prueba SQLite no bloquea.

> Exigir la nueva capacidad al arrancar. La librería no tiene versiones publicadas, así que no hay adaptadores antiguos que proteger.
>
> 1. R1-001, R2-001, R3-002, R4-001: crearServidorIngreso y crearSesiones validan al construirse que el adaptador o el almacén implementan confirmarCierre. Si falta, error claro al arrancar, antes de servir tráfico. Quitá el camino que devuelve 503 en el cierre por falta del método. Si el tipo lo permite, que confirmarCierre sea obligatorio también en la interfaz, así falla al compilar.
>
> 2. R2-002, R3-001, R4-002: /cerrar ignora la cabecera Authorization. La credencial sale del JSON: con pase, se usa el pase (y si es inválido, cierre-no-confirmado sin recurrir a la cookie); con {} o sin pase, cierre por cookie.
>
> Pruebas: arranque con un almacén sin confirmarCierre que falla al construir; /cerrar con {} más Authorization Bearer más cookie válida que revoca la familia de la cookie.
>
> R2-003: renombrá la prueba por lo que verifica de verdad y anotá como pendiente una prueba con contención real.
>
> Anotá en docs que hasta la 1.0 los cambios de interfaz se exigen al arrancar, sin capa de compatibilidad. Sin push ni PR.

El proveedor admitió el plan único de 150 líneas de diff para los siete bloqueantes. R2-003 queda como T10, fuera del candidato ligado a la corrección. Pendiente: una prueba de contención real de la transacción de cierre en SQLite.

T8: la corrección `31e924f` usó 80/150 líneas, 118/118 en Node 24, 112 pasaron y seis omitidas en Node 20, Workerd 1/1. El verificador de la corrección confirmó por inspección los tipos, el montaje y el alcance, pero el preparador rechazó el worktree y ejecutó cero pruebas. Revalidación del padre: 30/30 enfocadas y comprobación TypeScript; `tsc` no estaba disponible directamente en `PATH`, se usó el compilador local mediante npm offline. `review-5baade11aa189503` aprobó y confirmó el consumo de autoridad. No se integra sin T9.

Para T9 permanecen los bloqueantes de navegador consignados en L8: no confirmar un cierre por avisos atrasados ni revocar otra familia al reintentar; no descartar un ingreso ya enviado al remontar el botón; acotar la espera tanto de fetch como del cuerpo en renovación; y permitir que iniciar revalide la cookie después de una invalidación sin aceptar avisos obsoletos. El candidato anterior y su plan siguen intactos.

T9, árbol `3423dc8`: GREEN de autor 15/15 regresiones y 135/135 en Node 24. La verificación independiente ejecutó las pruebas en un Git temporal ordinario: 135/135 Node 24, 129 pasaron y seis se omitieron en Node 20, 1/1 Workerd y carrera A/B firmada 1/1. Tres sondas de coordinación fallaron por comportamiento: la confirmación de A se pierde con B activa, una tercera pestaña sin pase revive una renovación obsoleta de A, y un cierre remoto de A interrumpe la entrega de un ingreso B ya enviado antes de remontar el botón. No se inició revisión nativa en esa ronda. El candidato corregido `2dbae47` (árbol `45d36f3`) pasó la selección de autor 5/5, la suite Node 24 140/140, 134 pasaron y seis se omitieron en Node 20 y Workerd 1/1. El verificador repitió sus sondas originales y los casos del candidato, obteniendo 58/58 en Node 24 y Node 20. Confirmó el cierre de A sin afectar B, la protección de la tercera pestaña y el ingreso de B con respuesta tardía. Quedan fuera Google real y los dispositivos físicos.

Gentle AI detuvo `review-bdbb01b3641e6a66` sobre `2dbae47` con `native_stop_required` y `unknown_causality` para R1-001; no ofreció continuación ni corrección. La refutación también corroboró que el plazo de cinco segundos del helper compartido afecta al ingreso en ventana y que reenviar el mismo comprobante no recupera un desafío consumido; señaló además que un callback aún no enviado puede seguir habilitado después del cierre remoto. La revisión anterior permanece intacta. No se integraron T8/T9 ni se hizo push o PR.


### L10 — Plazo de ingreso y cancelación después del cierre

R1-001 es el mismo caso que R2-001, R3-001 y R4-001; corregilos juntos.

1. Plazo por operación: el plazo de 5 segundos queda solo para renovación y cierre. El ingreso (popup y redirección) usa un plazo propio de 30 segundos y nunca reenvía el mismo comprobante. Si ese plazo vence, o la respuesta se corta, llamá a iniciar() para revisar la cookie: si el servidor alcanzó a crear la sesión, instalá ese pase y emití alEntrar una vez. Si no hay sesión, mostrá el botón de nuevo con un desafío nuevo. Pruebas: cuerpo que tarda 6 segundos (el ingreso se completa) y respuesta cortada después de crear la sesión (se recupera por cookie, sin reenviar el comprobante).

2. R2-002: un cierre confirmado de la familia de esta pestaña, local o remoto, cancela los callbacks y reintentos de ingreso que todavía no enviaron el pedido, y vuelve a mostrar el botón. Los pedidos ya enviados siguen como hasta ahora. Prueba: popup abierto, llega el cierre de otra pestaña, después Google entrega el comprobante; no se envía nada y no se emite alEntrar.

Hacelo en un corte nuevo sobre 2dbae47, con revisión nueva y verificación en clon normal, en Node 24 y 20. Anotá review-bdbb01b3641e6a66 como reemplazada. Sin integrar T8 ni T9, sin push ni PR.

Decisión: mantener GIS en redirección y limitar la espera del servidor a 30 s. Si vence, devolver `303` sin cookies si la conexión sigue disponible. Si la navegación se corta, volver o reabrir la app y recuperar por cookie solo si llegó al navegador. El límite no revierte una escritura ya iniciada.

La verificación independiente detectó un cierre confirmado de A oculto por la marca de inicio de la recuperación del popup. En `b673f48` se reprodujo en ambos Node, incluso con 503 de recuperación y un segundo callback que todavía no había enviado el pedido. La corrección hace prevalecer la confirmación de la familia actual sin retroceder marcas de tiempo y conserva el resultado de B si su popup ya salió. Dos nuevas regresiones fallaron contra `b673f48`; selección Node 24 5/5 contra `37daf981`. Revalidado en clon normal y congelado en `673cb27`: 148/148 Node 24, 142 pasaron y seis omitidas por `node:sqlite` en Node 20, Workerd 1/1. Verificador en ambos Node: sondas firmadas 4/4, navegador 5/5 y regresiones nuevas 2/2. El primer preparador de verificación falló por un escape JSON, sin ejecutar pruebas; la preparación corregida ejecutó los casos indicados. No se probó GIS real, Safari físico ni transporte desplegado.

`review-0c2ad0f436e51257` requirió una corrección sobre `673cb27`; el plan de 186 líneas de diff se aceptó y se aplicó en `7e82f5c`. R1-001/R4-002: una cookie anterior no demuestra que el popup haya creado esa sesión. R2-001/R4-001: la consulta forzada no debe saltar el `Retry-After` de renovación. R3-001: mantener el enfriamiento del popup después de 429 sin reenviar su comprobante. R3-002 es informativo: la espera del temporizador no basta si un almacén síncrono bloquea el event loop. No se integró ni se publicó.

Decisión para la corrección de T11: «Vincular la recuperación al intento (recomendado)». No alcanza una cookie de sesión válida; el servidor debe vincularla al desafío que consumió el popup. La recuperación y el siguiente ingreso deben respetar sus respectivos `Retry-After`, sin reenviar el comprobante. Plan nativo de una corrección: 186 líneas de diff como máximo, sin ampliar integración o entrega.

`7e82f5c` (árbol exacto `45b15f8`): 186/186 líneas, 154/154 Node 24, 148 pasaron y seis se omitieron en Node 20, Workerd 1/1. Verificación independiente en ambos Node: 5/5 sondas firmadas y 8/8 controles de cierre y plazo. El proveedor detectó `scope_changed` al incluir `test/worker/prueba.mjs`, necesario para verificar la cookie de intento en Workerd; no empezó el validador. Ofrece únicamente recuperación de `review-0c2ad0f436e51257` hacia `review-c59995430c8a2c75`, pendiente de autorización explícita.

### Actualización del spec del 29-nov — orden de entrega y recuperación de T11

> Actualicé los specs. Leé ~/specs/suti/00-reglas-de-trabajo.md y ~/specs/suti/suti-ingreso.md.
>
> 1. Copiá los dos a odd/tasks/. En odd/tasks/suti-ingreso.md reemplazá todo lo que está arriba de "## Tasks" por el spec nuevo y conservá tus Tasks y tu Log. Ojo: S46 antes era una instrucción de orden y ahora es la regla de iniciar().
> 2. Las reglas de trabajo son mías. Decidí con ellas y no me preguntes nada que no esté en la lista G2. Incluyen mi permiso para las corridas de revisión, para la recuperación de review-0c2ad0f436e51257 y para subir la rama y abrir el pedido cuando pase la puerta de entrega.
> 3. Seguí "Lo que falta, en orden" hasta abrir el pedido a main. No lo unas ni publiques el paquete.
> 4. Avisame una sola vez, cuando el pedido esté abierto, con el formato de G11.

- El enlace histórico de T11 a S46 nombraba la antigua instrucción de orden. En el spec vigente, S46 es `iniciar()` y T11 también cubre las reglas S47–S49 según el nuevo desglose; queda por validar su cobertura al cerrar el corte.
- T11: `7e82f5c` es el corte nombrado en el spec nuevo. El proveedor ofreció recuperar `review-0c2ad0f436e51257` por `scope_changed` para `review-c59995430c8a2c75`. La interfaz de recuperación exigió `disposition`, `actor` y `reason`, pero la continuación emitida no proporcionó actor ni motivo para recuperar (los de G3 corresponden al cierre de una revisión reemplazada). `native-input-required`, sin mutación. No se inventaron valores ni se ejecutó la recuperación por fuera de la interfaz. T11 sigue abierto; el orden nuevo deja los cortes siguientes pendientes. No se subió, abrió, unió ni publicó nada.


### Continuación de la recuperación de T11

> Actualicé ~/specs/suti/00-reglas-de-trabajo.md: G3 ahora cubre lo que pasó. Copialo de nuevo a odd/tasks/.
>
> Para la recuperación de T11:
>
> actor: GuidoSV7
> reason: El dueño autoriza recuperar review-0c2ad0f436e51257 hacia review-c59995430c8a2c75 porque la corrección necesitó test/worker/prueba.mjs, fuera del plan, para verificar la cookie de intento en Workers. Recuperar no aprueba nada: la revisión sucesora sigue su curso.
>
> De ahora en más, cuando el proveedor pida actor y reason para cualquier transición, usá actor GuidoSV7 y escribí vos el motivo como dice G3. Si el host me muestra una confirmación, avisame en una línea y seguí con lo que no dependa de ella.
>
> Después seguí "Lo que falta, en orden" hasta abrir el pedido.

- Se verificó la copia actualizada de G3 con `cmp`. Con el actor y el motivo exactos, el proveedor registró la recuperación `scope_changed` y abrió la sucesora `review-c59995430c8a2c75`. Esto no da aprobación ni autoriza la entrega.
- La sucesora ejecutó cuatro lentes (`pi_host_relay`). Devolvió un plan sin consumir de hasta 200 líneas y seis bloqueantes agrupados en cuatro causas: un rechazo del intento no debe invalidar otra sesión (R1-001, R2-001); `iniciar()` debe conservar su resultado (R2-002; el aviso R4-002 es duplicado); una recuperación tardía no debe reponer la cookie de una familia anterior (R3-001); un fallo transitorio debe conservar y reintentar el mismo intento (R3-002, R4-001). Aviso R2-003: tratamiento de fallos durante el remontaje del botón. Se está dimensionando la corrección con pruebas antes de consumir el plan (G5).

- G5 / A13: no se consume el plan de 200 líneas de `review-c59995430c8a2c75`: la exploración estimó 225–345 líneas y comprobó que el sondeo seguro sin escrituras de cookie requiere cambios fuera del alcance congelado, en sesión y almacenes. Se registran T16 (servidor) y T17 (navegador) como reemplazo previsto; no se alteró el estado nativo de la sucesora.

- El dueño indicó: «Lo que puedas trabajalo en worktress paralelos». G10: T17 avanza en `.worktrees/recuperacion-navegador`, solo archivos de navegador y sus pruebas, sobre el commit T16 `466cf0c` mientras se verifica y revisa T16 en carriles separados. La integración sigue el orden del spec.

- T16 `466cf0c`: verificación independiente en clones normales contra `7e82f5c`, Node 24 RED 0/10 y GREEN 10/10; Node 20 RED 0/8 y GREEN 8/8, con dos pruebas SQLite no ejecutadas en Node 20; Worker 1/1; diferencial de CSRF, GIS, giro, gracia y cierre sin diferencias. Evidencia: `/tmp/suti-t16-verificacion.S5v2NY/evidencia/`. Esta verificación precede a la corrección nativa y no verifica el árbol corregido.
- `review-0d173b2a0bf8a7c3`: pronóstico de cuatro lentes y un refutador por `pi_host_relay`; continuó con consentimiento del host. Dos bloqueantes corroborados: R1-001 (el sondeo no debe emitir pases con nuevos vencimientos) y R4-001 (un secreto retirado no puede confirmar una recuperación en gracia sin reparar la cookie, pero la recuperación no puede escribir cookies). Plan de 200 líneas registrado. G4.1–2: recuperar solo con cookie vigente y sin extender el pase original; negar la confirmación si la cookie está retirada, sin debilitar el control de reutilización. Se va a verificar la conservación de la cookie de otra familia, la gracia, la frontera de revocación y la renovación normal.

- G10, por pedido del dueño: versión y guion (T18/S55–S56) se preparan en un tercer carril sobre `0e2b1c3`. No toca ni despliega el ejemplo; la incorporación se mantiene en el orden del spec.

- T18 `460a54b`: manifiesto y lockfile ya estaban en `0.1.0`; se agregó el changelog y el guion exclusivo con modo `0600`, sin dependencias ni claves persistentes en la verificación. Autor: Node 24 RED 0/6 y GREEN 6/6, tipos/compilación y coherencia de manifiestos en verde. Verificación independiente en curso; no se ha integrado.

- T16 `4f0c6cc`: corrección de 159/200 líneas. Autor: RED 5 fallos enfocados y Worker 1; GREEN 116/116 Node 24, 111 en Node 20 + 5 SQLite omitidas, Worker 1/1 y tipos. El validador (`review-0d173b2a0bf8a7c3`) confirmó los dos criterios pero señaló REG-001: el vínculo descartado de desarrollo no se acepta en el formato que autentica la emisión original. El linaje quedó terminal sin continuación; no se reintenta. G4.4, A11, D9 y G5: no hay publicación ni adaptadores anteriores en producción; se documentó el rechazo del vínculo de desarrollo y que no afecta la renovación ordinaria (`9d8ee5d`), para una revisión de un corte nuevo. No se introduce un lector antiguo sin fecha de emisión confiable.
- T17: `146c0c4`; el candidato de pruebas/revisión `5948ecd` incorpora `9d8ee5d`, sin reescribir historia. Autor: 6 regresiones en RED y un control 409 que ya pasaba; GREEN 7/7 T17, 10/10 con esperas previas, 72/72 navegador y ejemplo en Node 24. Verificación independiente en clones normales en curso; R2-003 todavía por clasificar en pendientes (G7).

- Verificación independiente de `4f0c6cc`: Node 24 GREEN 5/5 más 4/4 sondas; Node 20 GREEN 4/4 más 2/2 sondas, omisiones SQLite esperadas; RED 5 fallos en Node 24 y 4 Node 20, Worker RED y GREEN 1/1, tipos y diferencial ordinario en verde. Evidencia `/tmp/suti-t16-correccion-verif.3MXOIl/evidencia/`. La revisión nueva `review-93ce7737b21976db` sobre `9d8ee5d` corrió cuatro lentes y un refutador, y ofrece 200 líneas (sin registrar todavía). Dos escenarios: giro normal en otra pestaña antes del sondeo (R4-001) y rotación de la llave de firma antes del sondeo (R4-002). No revertir la protección contra cookie tardía, pases frescos o falsa confirmación con cookie retirada.
- Independiente T17 `5948ecd`: T17 7/7 y ejemplo 15/15 en ambos Node, tipos en verde; dos sondas fallan en el candidato y pasan en la base: un resultado del sondeo pisa un pase más nuevo de la misma familia y un segundo intento no respeta el Retry-After del primero. S46–S48 no se cierran; regresiones listas en `/tmp/suti-t17-verificacion.5lVlkz/evidencia/regresiones-t17.patch`.
- Independiente T18 `460a54b`: 6/6 CLI y 3/3 sondas de contrato en Node 24 y 20, pero 0/1 ante límite de escritura en cada runtime: quedan 128 bytes del archivo provisorio de destino y el reintento no puede crearlo. S55 verificado; S56 no se cierra. Sonda en `/tmp/suti-t18-verificacion.jWRAPK/evidencia/generar-llaves-escritura.test.mjs`. G4.1–2: publicar el archivo ya completo, nunca reemplazar uno existente.

- G4.1–2/G5/A13: los dos casos de gracia son indistinguibles para un servidor que recibe la misma cookie vieja: no puede saber si el navegador guardó la sucesora. Se registra el plan de 200 líneas de `review-93ce7737b21976db`: el servidor devuelve un conflicto fijo, sin pase ni cookies, y solo recupera ante una consulta nueva que presente la sucesora activa. En el cambio de llave, se puede firmar con el `kid` activo manteniendo intactos `iat`, `exp` y contenido. Se conserva la revocación ordinaria al límite de la gracia. El consumo del conflicto en el navegador será un cambio separado, con pruebas y sin volver a enviar a Google.

- T16 `5c7b895`: 87/200 líneas; autor RED 3 fallos y Worker 1, GREEN 116/116 Node 24, 111 en Node 20 + 5 omitidas, Worker 1/1 y tipos. `review-93ce7737b21976db` se detuvo: el validador confirmó R4-002 y ausencia de regresiones, pero rechazó R4-001 porque el primer pedido con cookie retirada responde 409. Es intencional: no se puede afirmar que la sucesora llegó; la prueba integral de la consulta nueva corresponde a T17. No se reintenta ese linaje.
- T17 `cdf827c`: RED 5 fallos, GREEN 79/79 en Node 24 y 20, tipos. Candidato de preparación `52c71c1` con T16 actualizado; el navegador incorpora la consulta nueva por conflicto de gracia en otro cambio de T17.
- T18 `f2560ed`: Node 24 y 20, escritura parcial RED 0/1 y GREEN 7/7 del proyecto + 3/3 sondas independientes; tipos. La sonda de barra final (base 1/1, candidato 0/1 en ambos) detectó que cambió el mensaje fijo, no el código de salida ni el archivo. Evidencia `/tmp/suti-t18-correccion-verif.JqBs2R/evidencia/`. Revisión `review-ff54c16e6910c428` aprobada y consumida. G7: agrupar R2-001, R3-001 y R4-001 (un error de limpieza no puede ocultar que el archivo definitivo existe) en un corte separado con la regresión de barra final. R3-002 (ejecución de pruebas en Windows) queda para seguimiento, sin reabrir este candidato.

- Independiente de T16 `5c7b895`: Node 24 GREEN 3/3 + 6/6 sondas; Node 20 GREEN 2/2 + 3/3 sondas, omisiones SQLite esperadas. Worker 1/1, tipos y diferenciales ordinarios en verde. Evidencia `/tmp/suti-t16-gracia-verif.Cz9nja/evidencia/`. S15–S17 y S47 servidor verificados; falta prueba de la unión con T17 y resolver la puerta de revisión.
- G10, indicación del dueño sobre worktrees: T12/S50–S54 se prepara en `.worktrees/contrato-montaje` sobre el servidor `5c7b895`; ni revisión ni integración antes del cierre de T11. No comparte los archivos activos de T17 ni del seguimiento de T18.

- T17 `6dfc131`: autor 5/5 de gracia, 84/84 navegador y ejemplo, y 1/1 de servidor en Node 24 y 20; tipos. El sondeo repite una sola vez con el mismo nonce y las cookies actuales, sin reenvío del comprobante. Tres pruebas montan el servidor, Google falso firmado y la entrega o pérdida de cookies. Verificación independiente en `/tmp/suti-navegador-final-verif.W8yCSj/`. Segunda revisión nueva de T16 (G5) se hace sobre el corte conjunto T16/T17 a partir de `7e82f5c` para que el revisor vea y pueda comprobar la consulta nueva, no solo el límite de la primera petición al servidor; los commits de servidor y navegador siguen separados (A13).
- T18 `f12e271`: corrección posterior a la aprobación de `f2560ed`. Autor RED 5 fallos y GREEN 12/12 por runtime (Node 24 y 20). Verificación independiente en `/tmp/suti-version-final-verif.g99ytd/`; no integrado.

- Segunda revisión nueva G5 de T16, `review-29025eafbbc33651` (corte conjunto sobre `6dfc131`): cuatro lentes y un refutador, plan de 200 líneas registrado. Tres causas: la relectura automática que cruza los 10 s no puede revocar una sesión (R1-001/R3-001/R4-001), `iniciar()` consulta el enfriamiento sin adoptar el pase de otra pestaña (R3-002), e `iniciar()` debe conservar el pedido explícito al vencer el enfriamiento (R3-003/R4-002). G4.1 y S16: distinguir una comprobación de solo lectura que no emite pase con una huella retirada, y preservar revocación de los flujos existentes.
- Independiente T17 `6dfc131`: 7/7 sondas en ambos Node; una sonda nueva de S48 falló en base y candidato: `iniciar()` puede omitir el límite de una pestaña antes de recibir el aviso. Se incorpora al plan de corrección nativo. Evidencia `/tmp/gpXBYSKm/gatsuig9/tmp.JpUBkhkuDJ/evidencia/`.
- Independiente T18 `f12e271`: 12/12 del proyecto y 5/5 sondas en cada Node; una sonda muestra que el tratamiento de la barra final se extendió a archivos y enlaces rotos. Se acota el predicado con una comprobación diferencial de rutas; se conserva el arreglo de limpieza. Evidencia `/tmp/s56.BIn2rF/evidencia/`.

- T18 `7513308`: solo el directorio real con barra final cambia de diagnóstico. Autor RED 3 fallos, GREEN 15/15 y 24 comparaciones de rutas en cada Node; no cambió la decisión de publicación o limpieza. Verificación independiente del corte `f2560ed..7513308` en `/tmp/suti-llaves-rutas-verif.9iRUb2/`.

- T18 `7513308`: independiente, matriz 24/24 y sondas de publicación 6/6 en cada Node, suite 15/15 y build, sin bloqueantes. Diferencial: solo cambia el mensaje del directorio real con barra. Evidencia `/tmp/s56-g6.1uSTqZ/evidencia/`. Revisión del seguimiento `review-0e0340b027b60b65` creada con consentimiento del host.
- T16/T17 `4c02973`: 150/200 líneas; autor 137/137 Node 24, 132 Node 20 + 5 omitidas y Worker 1/1. `review-29025eafbbc33651` quedó terminal sin continuación. Validador: la segunda reconsulta sin revocación y la revalidación tras espera conocida cumplen; R3-002 aún falla si una pestaña extiende el enfriamiento justo antes de que la otra recupere la exclusión y no recibe el aviso espontáneo. G5: un defecto reproducible no se acepta por evidencia. Preparar prueba de ese nuevo caso y corregir en un cambio separado, sin reintentar esta revisión.
- T12: autor implementó S50–S54 en `.worktrees/contrato-montaje`: Node 24 172/172, Node 20 164 + 8 SQLite omitidas, Worker 1/1, tipos y seis salidas de control idénticas; RED 9 fallos de contrato y Worker. Evidencia `/tmp/suti-t12.3rYIKv/`. Faltan dos guías con imports viejos y revalidación sobre la base final tras T11; no está integrado.

- Independiente de `4c02973`: coordinación 6/7 en Node 24 y 20 (base 1/7); 11/11 controles por runtime y clon; reconsulta HTTP 6/6 Node 24, 3/3 Node 20 + 3 SQLite omitidas. Worker y tipos en verde, diferenciales ordinarios iguales. Confirmó el R3-002 residual a la segunda extensión. Evidencia `/tmp/gpXBYSKm/gaqVeOAG/tmp.6eEhyMFkUJ/evidencia/resultado.md`.
- T17 `1e9bed5`: consulta el plazo nuevamente cada vez que vuelve a obtener el candado, sin aprender pases viejos. RED autor 2 fallos, GREEN 2/2 y 88/88 navegador/ejemplo en ambos Node. Una corrida intermedia en Node 20 se canceló con límite de 5 s; la corrida final de 15 s no tuvo cancelaciones. Verificación independiente en `/tmp/suti-t17-segundo-plazo-verif.Xxy13n/`. No se reabre ninguno de los linajes terminales ni se declara aprobado el rango.
- T18 `review-0e0340b027b60b65` quedó terminal sin continuación. Hallazgos: el estado no exitoso debe dejar stdout vacío; la excepción de barra final contradice la colisión del candidato aprobado. G4.4/G7: se toma `f2560ed` (único corte aprobado) como base de diagnósticos de colisión, no un estado intermedio sin publicar. Un error de limpieza se anuncia en stderr sin indicar que falló la creación si ya existe el destino, y sin emitir el registro JSON que indica éxito. La guía distinguirá el nombre temporal de un segundo archivo.
- T12 preparación en `3d39379`; verificación independiente sobre `5c7b895` en `/tmp/suti-t12-verif.sx2urv/`. La prueba no reemplaza revalidar tras insertar los últimos arreglos de T11.

- T11/T16/T17: S46/S48 en `1e9bed5`, G6 3/3 sondas, 34/34 controles en ambos Node, S47 7/7 Node 24 y 6/6 Node 20, tipos en verde; evidencia `/tmp/suti-t17-g6.aAkNhx/evidencia/`. `review-196b02769d53ba33` aprobada y consumida sobre `4c02973..1e9bed5`. G5: queda corregido el defecto reproducible residual; los linajes viejos se registran sin acuse, no como aprobados. Falta suite y verificación de la futura punta para G9.
- T18 `152f428`: independiente 31/31 sondas (RED 27/31), 15/15 pruebas, build en ambos Node, diferencial de 24 rutas sin cambios con `f2560ed`; solo cambia el stderr de limpieza. Evidencia `/tmp/gpXBYSKm/gaAfRO6p/tmp.wiijBWc78x/evidencia/`; revisión del corte de seguimiento pendiente.
- T12 `3d39379`: G6 7/7 Node 24 y 6/6 Node 20, Worker 1/1, tipos y 11 respuestas de control iguales. S52 pierde U+FEFF al leer un texto aceptado; S54 pierde la referencia a un intervalo al volver a escuchar antes de terminar el drenaje. Ambos reproducibles en Node 24 y 20; evidencia `/tmp/t12.UGZcmj/evidencia/`. Se corrigen antes de revisar o integrar.
- G10: se prepara T19 en `.worktrees/ejemplo-entrega` a partir de `3d39379`, sin compartir código activo de las otras tareas y sin tocar el VPS 2. La puerta de la imagen se verifica sobre la punta futura.

- `review-e5df7428bc6ed359`: cuatro lentes y un refutador; R1-001/R2-001/R3-001/R4-001 repiten un único cambio: el stderr de limpieza difiere de `f2560ed`. Plan declarado de 85 líneas dentro del tope de 97. Se mantiene exacto el convenio aprobado: salida 1, stdout vacío y `No se pudo crear el archivo de llaves.`. La guía dirá cómo comprobar si quedó el archivo final antes de reintentar y cómo retirar solamente la entrada temporal. No se debilita la publicación atómica (G4.1–2).
- T19: el autor comprobó Docker local y que el ejemplo comparte host y queda en loopback, pero el proxy aún usa la IP del socket. Preparar artefactos sin editar el archivo del servidor que T12 está corrigiendo; el ajuste al resolvedor S57 queda para después de T12, con su prueba. No se desplegó nada.

- T12 `ba7bce8`: RED 0/2 y GREEN 2/2 en los dos Node, Node 24 174/174; Node 20 166 + 8 SQLite omitidas; Worker 1/1 y tipos. Se preserva U+FEFF solo al descifrar el correo, se mantiene un único temporizador durante reescuchas y se completan los imports en las guías. Se unió la base T11 `1e9bed5` al worktree, sin conflictos, para revisar `1e9bed5..931657d`; independiente en `/tmp/suti-t12-union-verif.KeMZDK/` todavía pendiente.
- T12 `931657d`: G6 independiente ejecutó 0 pruebas por un fallo al preparar el entorno. El padre obtuvo Node 24 195/195, Node 20.20 187 aprobadas + 8 SQLite omitidas, Worker 1/1 y tipos. La primera invocación genérica de Node incluyó erróneamente la entrada de Workerd y salió 1; las suites públicas y Worker por separado salieron 0. `review-eebc30d31d8c25a1` corroboró R3-001 (`import.meta.resolve` no está disponible por defecto en Node 20.0–20.5). Se admitió un plan de 60 líneas para corregir la resolución y verificar el servidor en Node 20.0. No se aprobó el corte.
- T18 `1ad133e`: corrección de 19 líneas. Autor RED 13/15 → GREEN 15/15 en ambos Node; se mantiene el diagnóstico exacto si falla el retiro del temporal tras publicar. Independiente en `/tmp/suti-llaves-plan-verif.VG5tol/` y validación nativa pendientes.
- T19 `c36962b`: autor comprobó Compose, construyó la imagen localmente y verificó el arranque, el módulo, JWKS y desafío sin red externa. El aislamiento de cupos por cliente en modo proxy se trabaja aparte de T12. No se desplegó ni se probó TLS real.
- T19 `d13694a`: el ejemplo limita por cliente mediante `crearClaveConexionXForwardedFor(1)` solo en modo proxy, en loopback y con el mismo origen; TLS directo conserva la IP del socket. Autor: RED reprodujo el 429 cruzado; GREEN 22/22 en cada Node, Compose e imagen local en verde. G6 exacto en `/tmp/suti-t19-g6.nabg10/`. Sin proxy TLS real, Google real ni despliegue.
- T13: ensayo de integración sin conflictos sobre `0e2b1c3`. Los árboles completos coincidieron con `5948ecd`, `52c71c1`, `1e9bed5` y `931657d` tras aplicar a cada fuente la documentación de la rama de entrega y, para el último, el renombre T10. Se comprobó `git diff --check`. La secuencia expande las dos uniones del servidor sin duplicarlas; T12 usa `cherry-pick -x -m 2 931657d`. Evidencia `/tmp/gpXBYSKm/gentle-jobs-Mw2E7K/job-3.log`. El ensayo no incluye la corrección pendiente de T12; no se tocó la rama de entrega.
- T18 `1ad133e`: G6 Node 24/20, RED 5/7 y GREEN 29/29 por versión; suite 15/15 y build en ambas. Diferencial con `f2560ed` 22/22 por versión, incluidos `unlink` y `rmdir` posteriores al enlace. Un montaje inicial sin pruebas y una sonda adicional bloqueada por el guard no cuentan como evidencia. Evidencia `/tmp/gpXBYSKm/gaJZFBFy/tmp.Od1YqNf4OL/evidencia/`. `review-e5df7428bc6ed359` aprobada y consumida para `f2560ed..1ad133e`; R2-002/R3-002 siguieron como avisos sin transición. No se integró T18.
- T12 `e94d5be`: corrección de 44 líneas dentro del plan de 60. Si falta `import.meta.resolve`, el ejemplo lee del manifiesto la entrada pública `./navegador` para ESM. Autor: RED/GREEN al simular la ausencia del resolvedor y 17/17 pruebas de ejemplo/contrato en Node 24 y 20.20. Se obtuvo Node 20.0.0 aislado y se confirmó que no tiene `import.meta.resolve` por defecto. La sonda HTTP en esa versión y el G6 del candidato quedan a cargo de `mx21i8qa-15-8p9a`, en clones normales `/tmp/suti-t12-final-g6.dEvSgY/`. Aún no hay veredicto G6 ni integración.
- T12: el validador nativo aprobó y el acuse consumió `review-eebc30d31d8c25a1` para `1e9bed5..e94d5be`. R2-001/R2-002/R4-001 siguen como avisos, sin transición de corrección. El cierre no reemplaza G6.
- T13: el ensayo incorporó `e94d5be` con `cherry-pick -x`, sin conflictos. `b98ff24` tiene el árbol `50568bb12fd130146e36ed56af3009bf5850e86b`, idéntico al origen corregido con los dos cambios esperados (documentación y renombre de prueba). `git diff --check` pasó. No se tocó la rama de entrega.
- T19 `d13694a`: G6 S57/A7 cumple. En Node 24 y 20, RED 2/4 → GREEN 4/4; 25 respuestas diferenciales iguales por versión y build en verde. Compose sin puertos publicados; smoke aislado y 27/27 archivos de la imagen `:t19-s57` iguales al candidato. No cuentan el preparador preliminar sin pruebas ni la imagen obsoleta `:local`. Evidencia `/tmp/gpXBYSKm/gaNW0fSi/tmp.kZl2RAwDLL`. Sin proxy TLS desplegado, Google real ni navegador real; S58 fuera de este corte.
- T12 `e94d5be`: G6 cumple S50–S54. Node 20.0.0 real sin flags: RED 0/1 y fallo al arrancar la CLI en `931657d`; GREEN 1/1 y HTTP 200 con 32.900 bytes idénticos al export público. Suite Node 24 196/196; Node 20.20 188 aprobadas + 8 SQLite omitidas; Worker 1/1, tipos, sondas 9/9 y 8 + 1 SQLite omitida, diferencial HTTP 11/11 por versión. No se ejecutó la suite completa en 20.0.0. Evidencia `/tmp/suti-t12-final-g6.dEvSgY/evidencia/`.
- T13 integrado en `feat/ingreso-google`: `dbaa859..6e47891` (inclusive), 18 `cherry-pick -x` en el orden ensayado, sin conflictos. Árbol `50568bb12fd130146e36ed56af3009bf5850e86b`, igual al ensayo; `git diff --check` y hash de seguimiento preservado. El primer preflight salió 128 porque el árbol de referencia solo existía en el clon de ensayo; no hubo mutación y la comparación se hizo en ese clon. G9 queda aparte.
- T18 incorporado después de T13 como `0d7a6ac`, `c552ebe` y `f0ecb74` (efecto neto de `f2560ed..1ad133e`, aprobado). Árbol `65b0d7dcb0016c7af7d577ce6bb284e7c5a89a47`, idéntico al ensayo. Manifiesto, changelog, guion y pruebas iguales a `1ad133e`; suite del guion 15/15 en Node 24 y 20. No se publicó.
- T19: `review-65b423eedf43d618` aprobada y consumida para `931657d..d13694a`. Los avisos quedan en `suti-ingreso-pendientes.md`, sin reabrir el corte. Se incorporaron `c36962b` y `d13694a` como `1f5d9ba` y `7e94a75`; árbol `d339b3f10fda39f13b66d5002c76680bf8bdd0cc`, igual al obtenido aplicando el delta completo del corte a `f0ecb74`. S58 y G9 se comprueban aparte; no hubo despliegue.
- S58: `npm pack --dry-run` en `7e94a75` omitió `CHANGELOG.md`, aunque el archivo estaba rastreado. RED de la prueba pública por la misma causa; `8afd907` lo agrega a la lista `files` sin incluir material de trabajo. GREEN 1/1 en Node 24 y 20.20. `package.json` se incluye siempre por npm; se espera solo ese manifiesto más `dist/`, `README.md`, `LICENSE` y `CHANGELOG.md`. Evidencia `/tmp/suti-s58-red.lSkwJD/`. No se creó etiqueta ni se publicó.
- S56, decisión del dueño: «Hacer explícito `--silent` (recomendado)». Se precisa el comando como `npm run --silent generar-llaves -- <archivo>`, sin alterar la configuración de npm ni la salida de los demás scripts. `review-09b40903c2d123ba` había congelado el texto anterior; no se consumió su plan ni se trata como aprobación. El nuevo corte llevará la especificación corregida y la lista exacta de artefactos de npm, probada con marcadores sintéticos excluidos de `dist/`.
- G5, R1-001: antes npm incluía dos marcadores ajenos y pasaba de 26 a 28 archivos. G6 en `7021f0e`: RED 2/3 → GREEN 3/3 en ambos Node, marcadores directos y anidados preservados; se mantuvieron las 26 rutas, los bytes de todos los archivos salvo el manifiesto, las entradas públicas y los tipos. Evidencia `/tmp/gpXBYSKm/gaMKfQLI/tmp.Av8pmbu1ge/`.
- G5, R3-001: se reprodujo el encabezado antes del JSON sin el flag. La prueba de uso falló antes de actualizar la sugerencia del guion; con el comando aprobado `npm run --silent generar-llaves -- <archivo>` se mantiene el JSON exacto de éxito y los diagnósticos en stderr. Suite de llaves y paquete: 17/17 en Node 24 y 20.20. Evidencia `/tmp/suti-g5-s56.kZ9j2K/`.
- G9 de `fec462b`: 214 pasaron en Node 24 (dos casos optativos), 206 en 20.20 (los mismos dos y ocho SQLite omitidos); Worker 1/1, tipos, pack, Compose e imagen local en verde. Node 20.0.0 sirvió 32.900 bytes del módulo público. El proveedor rechazó revisar el rango completo por `lens_context_budget_exceeded`, sin autoridad creada; no repetir ese rango. Evidencia `/tmp/suti-g9-evid.j4QcIm/`. La revisión por áreas detectó los dos bloqueos anteriores, así que no se entrega esa punta.
- G5, inventario de cortes de revisión por archivos, sin dividir el pedido. Se comprobó cobertura de los 54 archivos sin duplicados y un árbol acumulado igual a `fec462b`. Cada instantánea es local; no invocar el control de entrega como si un acuse de corte valiera para el rango completo.
  1. Entrega: `.gitignore`, `CHANGELOG.md`, `README.md`, `package.json`, `package-lock.json`, `tsconfig.json`, `scripts/generar-llaves.mjs`, `test/generar-llaves.test.mjs`, `test/paquete.test.mjs`, `odd/tasks/00-reglas-de-trabajo.md`, `odd/tasks/suti-ingreso.md`, `odd/tasks/suti-ingreso-pendientes.md`.
  2. Sesión: `src/almacen.ts`, `src/cripto-sesion.ts`, `src/pase.ts`, `src/sesion.ts`, `src/sqlite.ts`, `docs/sesion.md`, `test/correo-unicode.test.mjs`, `test/pase.test.mjs`, `test/sesion.test.mjs`, `test/sqlite.test.mjs`, `test/verificacion-t2.test.mjs`.
  3. Google: `src/google.ts`, `docs/google.md`, `test/falso-google.mjs`, `test/google.test.mjs`.
  4. Rutas: `src/limites.ts`, `src/nonce.ts`, `src/rutas.ts`, `docs/rutas.md`, `test/conexion.test.mjs`, `test/rutas.test.mjs`.
  5. Navegador: `src/navegador.ts`, `docs/navegador.md`, `test/navegador.test.mjs`.
  6. Ejemplo: `.dockerignore`, `ejemplo/Dockerfile`, `ejemplo/README.md`, `ejemplo/compose.yaml`, `ejemplo/http.mjs`, `ejemplo/index.html`, `ejemplo/pagina.mjs`, `ejemplo/servidor.mjs`, `ejemplo/variables.md`, `test/depuracion-reescucha.test.mjs`, `test/ejemplo-contenedor.test.mjs`, `test/ejemplo-http.test.mjs`, `test/ejemplo.test.mjs`.
  7. Uniones: `src/servidor.ts`, `test/contrato-publico.test.mjs`, `test/integracion.test.mjs`, `test/worker/config.capnp`, `test/worker/prueba.mjs`.

### L12 — Ronda posterior a la 0.1.0 (2026-12-05)

> el 11 no se hara, arranca la siguiente en worktress paralelos, lo que puedas limpia o recicla

- Por pedido del dueño: issue #11 (proteger `main`) queda sin aplicar; se retiraron los cuatro worktrees integrados (`.worktrees/{rescate,workflow,registro-fix,bitacora-cierre}`) y sus ramas locales.
- G2.2/G12: el pendiente del registro (S11/S14) espera la palabra del dueño para los dos despliegues de Verdaccio; no se encara.
- Arranca el primer corte de pendientes post-0.1.0 según el orden de la tabla: T20 (renovación de sesión), T21 (cupo de descargas de Google) y T22 (contención y bloqueos de SQLite), en tres carriles paralelos con archivos que no se pisan (G10).

### L13 — Ronda T20–T22 terminada (2026-12-05)

- Puerta G9 en los tres carriles: suite completa 222 pruebas (220 pasan, 2 omitidas por `node:sqlite`), workerd PASS (1/1 por carril), `tsc` y build en verde.
- Verificación de riesgo en clones normales (`mktemp -d`): T20 RED 2/2 sobre `31cbfb1` (las dos pruebas nuevas fallan sin el arreglo) y GREEN 14/14 en `26a6739`; T22 RED 2/2 (S43 y R4-003 sin el arreglo) y GREEN 10/10 en `8c6c358`; `tsc` OK en ambos. Evidencia: `/tmp/gentle-shell-guido/gplxfFxG/tmp.jImzDXPnm2/evidencia/`.
- Integración: ramas por carril → `feat/post-010-pendientes` con `cherry-pick -x` de `26a6739`, `8c6c358` y `39a3475` (arboles de T20/T22/T21 identificados en los clones). Commit de docs `89d96fe` cierra las filas de pendientes. Pendiente: abrir el pedido a `main` (la puerta va con la punta de la rama de integración) y el merge lo decide el dueño.
- G8 en la punta de `feat/post-010-pendientes`: la suite completa de la punta (226 pruebas) salió con 4 fallos corrida una vez; corrida sola a continuación pasó completa (224 pasan, 2 omitidas, 0 fallos). Inestabilidad: no se identificó un caso; se anota y no se integra hasta contar con dos corridas verdes seguidas.

### L14 — Segunda ronda post-0.1.0 (2026-12-05)

> Merguea todo y continua

- PR #16 unido a `main` (`3878504`) con permiso del dueño. Rama de integración limpiada en local y en origin. El typo «atedidas» quedó solo en el mensaje del commit `89d96fe`, no en archivos.
- Segunda ronda de pendientes por G10: T23 (`.dockerignore` + política de reinicio del ejemplo), T24 (margen del certificado efímero + distinción de arranque en pruebas de imagen) y T25 (aclaración de correo en docs y prueba pública) — tres carriles con archivos que no se pisan.
- Puerta G9 de la ronda 2 sobre `f67c87c+65c8001+18d7f45` (punta `feat/post-010-ronda2`): `tsc` OK; suite completa 226 pruebas (224 pasan, 2 omitidas por guardas de diseño con opt-in, 0 fallos); workerd PASS. Verificación independiente: T23 APTO (contexto de imagen con sentinelas: en base entran `config-local.json`, `secreto.json` y `tsconfig.json` de `src/, en candidato ninguno`) y T25 sin bloqueantes. Restos de `docker save` del verificador limpiados del `main` local y clones temporales borrados. Pendiente: abrir pedido a `main`; el merge lo decide el dueño.
### L15 — Tercera ronda post-0.1.0 (2026-12-05)

> 1. Uní el PR #18. Lo validé en una copia aparte: 224 pasan, 2 omitidas, 0 fallos y compila. No corrí workerd.
> 2. Arrancá el issue #17 (puerta de borrado por correo para la 0.2.0). Suti cuentas lo necesita: hoy, con ingreso montado, borrar una persona quita su registro y después falla, y su sesión y correo quedan en ingreso.sqlite. En el PR explicá cómo lo va a usar cuentas, que solo tiene la huella de su registro. No publiques la versión.
> 3. R4-002 no me parece cerrado: la firma se reintenta una sola vez. Si falla las dos veces, en recuperar el intento ya quedó consumido. Escribí una prueba con dos fallas seguidas y proponé un arreglo, o explicá por qué se acepta y dejalo anotado como pendiente.
> 4. Comprobá estos hallazgos de una revisión hecha solo leyendo el código. Reproducí cada uno con una prueba antes de corregirlo; si no se reproduce, decímelo:
>    - Un reloj del cliente adelantado más de 15 minutos impide ingresar (src/navegador.ts).
>    - El límite por conexión se puede esquivar con IPv6 y llegar a bloquear /nonce (src/limites.ts).
>    - Con varias pestañas se puede adoptar otra cuenta sin avisar (src/navegador.ts).
>    - En modo redirección, un nonce vencido muestra JSON crudo.
>    - El botón desaparece si falla al remontarse.
>    - Documentación que no coincide con el código: README.md omite claveConexion; revisá docs/rutas.md (incluido el prefijo vacío) y docs/navegador.md.
> 5. Registro de paquetes: decime si la corrección para que solo publique suti-publicar ya está desplegada y, si no, qué falta. No edites el repo suti, que lo usa otro agente, y no despliegues.
> 6. Listame los worktrees que se pueden limpiar y proponé qué hacer con la etiqueta siguiente. No la muevas ni la borres todavía.
> Reglas: nada directo a main, tampoco notas de bitácora (el commit aaeeffa entró sin PR). Salvo el #18, no unas nada sin mi sí. No publiques versiones, no despliegues y no toques etiquetas. Al terminar, decime qué reprodujiste, qué corregiste, qué probaste de verdad (incluido workerd) y qué quedó sin probar.
> hace de 3 en 3 en worktress paralelos hasta terminar todo
> haces push PR y sigues

- PR #18 unido a `main` (`51da54a`); confirmado con gh (el push del dueño no llegó a GitHub y se unió con su permiso explícito). La punta quedó validada por el dueño en copia aparte (224/2/0, compila).
- Ronda 3 en tres tandas de hasta tres carriles (G10): **ronda 3a** T26 (puerta de borrado por correo, issue #17, sirve a Suti cuentas que solo tiene la huella del registro), T27 (doble falla de firma en `recuperar`: prueba con dos fallas seguidas + arreglo propuesto o pendiente anotado), T33 (doc falsa: README sin `claveConexion`, `docs/rutas.md` con el prefijo vacío y `docs/navegador.md`); **ronda 3b** T28 (reloj del cliente adelantado >15 min bloquea el ingreso, `src/navegador.ts`), T29 (adopción de cuenta entre pestañas sin aviso, `src/navegador.ts`), T30 (IPv6 esquiva el límite por conexión y puede bloquear `/nonce`, `src/limites.ts`); **ronda 3c** T31 (nonce vencido en modo redirección muestra JSON crudo) y T32 (el botón desaparece si falla el remontado).

### L16 — Publicación de 0.2.0, prueba en navegador real y corrección del remontaje (2026-12-05)

> Tu publicalo
> Si, tù hace todo lo que falta

- 0.2.0 publicada: etiqueta `v0.2.0` sobre `d5158b9`, workflow `publicar` 47507001150 en verde; instalada e importada en un proyecto limpio.
- Prueba en Chromium real con un Google falso (ejemplo del repo, TLS local): entrar, recargar y cerrar; reloj del cliente adelantado 16 minutos; cambio de cuenta entre pestañas; redirección normal y con desafío vencido: bien.
- Fallo encontrado, presente en la 0.2.0 y no en la 0.1.0: `remontar` vaciaba el contenedor después de `mostrarBoton`, así que el botón desaparecía al cerrar sesión aun sin fallas (entró con `3993a7c`). La prueba de T32 no lo veía porque su GIS falso no dibuja en el contenedor. Corregido con una prueba nueva (RED sin el arreglo) y versión 0.2.1, sin publicar.
- R4-002 queda aceptado como está, por la delegación del dueño y la prueba de doble falla de `fb3d8b2`.
- Etiqueta `siguiente`: se deja donde está, sin mover ni borrar.
- Sin probar: Google real, iPhone y proxy TLS real.
