# suti-ingreso: entrar con Google y sesión propia

Tarea para un repo nuevo y público, `GuidoSV7/suti-ingreso`. Es una librería: cualquier proyecto la instala, la monta en su servidor y pone el botón en su página. No sabe nada de Stellar ni de Tinkazo.

Reemplaza dos cosas que hoy hace Pollar: el ingreso con Google y la sesión. Pollar cobra cada ingreso; hecho así, un ingreso cuesta un pedido al servidor propio.

## Qué entrega

- **Parte de servidor:** verifica el comprobante de Google, registra a la persona, emite una sesión propia y deja que otros servidores la comprueben solos.
- **Parte de navegador:** el botón oficial de Google y el manejo de la sesión en la página.
- **Un ejemplo que anda:** un servidor mínimo y una página para probar con un cliente de Google real.

## Reglas de construcción

- **Lenguaje:** TypeScript. Corre en Node 20 o más nuevo y en Cloudflare Workers.
- **Sin dependencias en tiempo de ejecución** para la criptografía: solo Web Crypto y `fetch`, que están en los dos entornos.
- **Rutas con la forma estándar** `Request` a `Response`, para montarlas en cualquier servidor.
- **Guardado enchufable:** la librería define una interfaz de almacén y trae dos: uno en memoria para pruebas y uno en SQLite. Cada proyecto puede escribir el suyo.
- **Licencia MIT.**
- **Nombre del paquete:** `@suti/ingreso`. Se publica en el registro propio (`registro-verdaccio.md`), con una versión por etiqueta. Mientras ese registro no exista, se instala desde la etiqueta del repo en GitHub.
- **De dónde sale:** el PR #302 de `nema1502/tinkazo` trae un verificador que sirve de referencia (`workers/sala/src/identidad-google.ts`). Ese repo es MIT, de Nicolás Emir Mejía Agreda. Si se copia código suyo, el archivo conserva su aviso de derechos y la licencia. Si se escribe de nuevo, no hace falta.

## Specs

### Verificar el comprobante de Google

Google le entrega a la página un comprobante firmado (un token de identidad) que dice quién entró. El servidor nunca le cree a la página: recibe el comprobante entero y lo verifica.

- **S1.** Verifica la firma contra las llaves públicas de Google (`https://www.googleapis.com/oauth2/v3/certs`). Exige el algoritmo `RS256` y busca la llave por su `kid`. Cualquier otro algoritmo se rechaza.
- **S2.** Guarda las llaves de Google en memoria el tiempo que diga su cabecera `Cache-Control`. Ante un `kid` desconocido las vuelve a pedir, con freno para no pedirlas en cada rechazo. Si Google no contesta, las llaves ya guardadas siguen sirviendo hasta seis horas.
  - **Decisión del dueño:** «tratá no-store como si Google hubiera dicho max-age=60. Son llaves públicas y guardarlas 60 segundos no tiene riesgo; la consulta por una llave desconocida ya cubre la rotación.» La primera descarga exitosa no gasta cupo; solo cuentan los refrescos sin la llave buscada. La espera del almacén de nonces sigue limitada a tres segundos.
  - **Verificado:** `R4-001`, con Google falso, devuelve `llave-desconocida` para A, A, B y C y admite el comprobante válido sin otra descarga en la misma ventana. `R3-001`: dos consultas por llaves distintas que comparten una descarga gastan un solo lugar del cupo.
  - **Informativos pendientes:** `R1-001`, presión sobre el cupo compartido al arrancar; `R1-002`, límite general de descargas que no se cubre con una cuota de ausencias; `R4-002`, un almacén remoto podría consumir el nonce después del plazo y rechazar su repetición.
- **S3.** Comprueba el emisor (`accounts.google.com`, con o sin `https://`), que el destinatario sea el identificador de cliente configurado, y el vencimiento con un margen de reloj de 30 segundos.
- **S4.** Identifica a la persona por el campo `sub`, nunca por el correo. El correo cambia; `sub` no.
- **S5.** Exige un número de un solo uso (`nonce`): el servidor lo entrega antes del ingreso, vence a los 5 minutos por decisión del dueño (S35), y el comprobante tiene que traerlo. Usado una vez, no vale más. Así un comprobante robado no se puede repetir.
- **S6.** Nunca lanza una excepción: devuelve la persona o un motivo fijo de rechazo. No escribe en el registro ni el comprobante ni el correo.

### Las dos formas de recibir el comprobante

- **S7.** Modo ventana: la página recibe el comprobante y lo manda al servidor como JSON.
- **S8.** Modo redirección: Google manda el comprobante directo al servidor con un formulario. El servidor hace la comprobación contra falsificación de pedidos que pide la documentación de Google (`g_csrf_token`) y vuelve a la página con la sesión abierta. Es el modo que Google documenta para iPhone.
- **S9.** Los dos modos terminan en la misma función de verificación y en la misma sesión.

### La persona

- **S10.** La primera vez se crea la persona con un identificador propio al azar. El `sub` de Google no se guarda en claro: se guarda su huella con un secreto del servidor (HMAC).
- **S11.** Dos ingresos simultáneos de la misma persona crean una sola fila. Lo garantiza el almacén con una restricción de unicidad, no el código con esperas.
- **S12.** El correo verificado se guarda cifrado, y solo si el proyecto lo pide en su configuración. Por defecto no se guarda.
- **S13.** Hay una función para borrar a una persona con todas sus sesiones.

### La sesión

El comprobante de Google vence en una hora y no se puede revocar: no sirve como sesión. La librería emite la suya, con dos credenciales.

- **S14.** Un pase corto de 15 minutos, firmado por el servidor con Ed25519. La página lo guarda solo en memoria y lo manda en la cabecera `Authorization: Bearer`.
- **S15.** Un secreto de renovación de 30 días, al azar, de 128 bits o más. Vive en una cookie que el código de la página no puede leer (`__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`). El servidor guarda solo su huella.
- **S16.** Cada renovación entrega un secreto nuevo y anula el anterior. Si llega un secreto ya anulado, se cierra toda esa familia de sesiones, porque puede ser un robo.
- **S17.** Excepción a S16: dos pestañas que renuevan a la vez. Durante 10 segundos el secreto anterior recibe la misma respuesta que el nuevo, sin cerrar nada.
- **S18.** El pase lleva: identificador de la persona, vía de ingreso (`google`), emisión, vencimiento, familia, y los datos extra que el proyecto quiera sumar (por ejemplo una cuenta o una red).
- **S19.** Cerrar sesión anula la familia en el servidor y borra la cookie.

### Que otros servidores comprueben la sesión

- **S20.** El servidor publica su llave pública en `/.well-known/jwks.json`, con identificador de llave para poder cambiarla sin cortar sesiones vivas.
- **S21.** Una función pura comprueba un pase con esa llave, sin llamar a nadie en cada pedido. Devuelve `{ ok: true, usuario, vence, via, extra }` o `{ ok: false, motivo }`. Es la forma que ya esperan los servidores de Tinkazo, para poder conectarlo más adelante sin rediseñar.

### Rutas listas para montar

- **S22.** Con prefijo configurable: pedir el número de un solo uso, ingreso en modo ventana, vuelta del modo redirección, renovar, cerrar, "quién soy" y la llave pública.
- **S23.** Las rutas que usan la cookie (renovar y cerrar) comprueban la cabecera `Origin` contra una lista cerrada, exigen JSON y una cabecera propia, y contestan CORS con el origen exacto. Sin comodines.

### Límites pensados para un evento

- **S24.** Ciento cincuenta personas entrando en cinco minutos desde la misma conexión de wifi entran todas, sin rechazos por límite.
- **S25.** Los comprobantes falsos se cuentan aparte, por conexión, y solo ellos se frenan. Quien trae uno bueno entra aunque comparta la red con quien manda falsos.
- **S26.** Ante un rechazo por límite o un corte de red, la página conserva la sesión y reintenta respetando `Retry-After`. Nunca borra la sesión por un error que no sea "sesión inválida".

### La parte del navegador

- **S27.** Carga el guion de Google solo cuando hace falta mostrar el botón, y muestra el botón oficial. No depende de One Tap.
- **S28.** Elige el modo solo: redirección en iPhone, ventana en el resto. El proyecto puede forzar uno.
- **S29.** Dentro del navegador embebido de otra app (Instagram, Facebook, TikTok), Google no deja entrar. La librería lo detecta y avisa que hay que abrir el enlace en el navegador del teléfono.
- **S30.** Renueva el pase antes de que venza. Con varias pestañas abiertas, renueva una sola y las demás esperan su resultado.
- **S31.** Ofrece una función que devuelve un pase vigente, para que el proyecto la use en sus pedidos, y avisos de "entró" y "salió".

### Corrección local de rutas

- **S32.** «que crearServidorIngreso exija claveConexion al construirse y falle con un error claro si falta. Para pruebas o uso local, permití desactivarlo solo de forma explícita (por ejemplo claveConexion: false), documentado como inseguro en producción. Incluí dos resolvedores listos: uno que lea CF-Connecting-IP para Cloudflare y otro que lea X-Forwarded-For con una cantidad de proxies de confianza configurable (Suti va detrás de Traefik en el VPS 2).»
- **S33.** «si el resolvedor devuelve '' o undefined en un pedido, que no caiga en el tope global. Que vaya a un único grupo "sin-clave" con el mismo cupo de 512. Prueba: el desafío 513 de ese grupo devuelve 503 sin cookie.» «Agregá otra prueba: un cliente sin clave no puede dejar sin desafío a las conexiones con clave.»
- **S34.** «las claves de más de 256 caracteres no se descartan; se resumen con SHA-256 y se usa ese resumen como clave. Prueba de ruta que llegue a 429 con Retry-After usando una clave larga.»
- **S35.** «los 5 minutos de vencimiento son decisión del dueño, no un retroceso. Anotalo así en docs/rutas.md y en odd/tasks/suti-ingreso.md, para que la revisión lo tome como intención.» «Mantené la prueba de 150 personas con dos recargas, ahora con el resolvedor configurado.»

## Decisiones

Del dueño:

- **D1.** Duración del pase (15 minutos) y del secreto de renovación (30 días). Son los valores propuestos.
- **D2.** Si Suti guarda el correo. Propuesta: sí en el servicio de cuentas, porque hace falta para avisar a quien gana; la librería lo deja apagado por defecto.

De quien implementa, con aviso en el pedido:

- **D3.** Si el modo redirección de S8 no anda en un iPhone real, se pasa al flujo de código de OpenID Connect, que necesita un secreto de cliente en el servidor. Se decide con la prueba en el teléfono, no antes.

## Pasos del dueño

- **O1.** Crear el repo público `GuidoSV7/suti-ingreso`, o autorizar al agente a crearlo.
- **O2.** Crear el cliente de Google (tipo "Web application") con los orígenes y la dirección de vuelta del ejemplo. Sin esto solo corren las pruebas con un Google de mentira.
- **O3.** Antes de un evento real, publicar la app de Google como "In production". En modo de prueba Google admite hasta 100 personas.

## Cómo se comprueba

- Pruebas con un Google de mentira (la prueba firma sus propios comprobantes y sirve sus propias llaves). Un caso por cada rechazo: otro cliente, otro emisor, otra firma, llave desconocida, algoritmo cambiado, cuerpo cambiado, sin firma, vencido, número de un solo uso equivocado y repetido.
- Pruebas de sesión: renovar, la rotación, el secreto anulado que cierra la familia, las dos pestañas, cerrar sesión.
- Prueba de carga: 150 ingresos en cinco minutos desde una misma dirección, todos adentro.
- Prueba de la vuelta del modo redirección con la comprobación contra falsificación.
- Con el cliente de Google real (O2): el ejemplo en Chrome de escritorio, Chrome de Android y Safari de iPhone. El resultado de cada uno queda anotado en el pedido.

## Qué queda fuera

- Todo lo de Stellar: cuentas, llaves y firmas. Eso es `suti-cuentas` y `suti-firma`.
- Otros proveedores de ingreso (correo, Apple). La interfaz no los impide, pero no se construyen ahora.
- Publicar el paquete en npm público. Va solo al registro propio.
- Abrir issues o pedidos en `nema1502/tinkazo`.

## Tasks

- T1 — S1–S6, S25 (verificación): worktree Google; riesgo 2; `bd8169c`, corrección `26799a2`; 30 pruebas pasan en Node 20 y 24; revisión nativa escalada, no aprobada.
- T2 — S10–S21: worktree de cuentas y sesión; riesgo 2; `49b06a5`; 11 pruebas locales, incluidas dos regresiones SQLite entre procesos; verificación independiente del límite en la transacción aprobada.
- T3 — S26–S31: worktree de navegador; riesgo 2; `e8ac43b`, `4086dd9`; 20 pruebas simuladas. Los dos fallos adicionales hallados al integrar se reprodujeron en RED y pasaron en GREEN, también en la revalidación independiente.
- T4 — S5, S7–S9, S22–S25: rutas, desafío ligado al navegador y prueba integrada; riesgo 2; `4b7658e`, `4e1ba9e`; 11 pruebas de rutas, 2 de integración firmada y workerd local sin Google real.
- T5 — S7–S9, S27–S29, D3, O2: ejemplo, documentación y verificación en runtimes; `62a92aa`; HTTP por loopback en modo proxy, GIS falso e instalación local desde Git probados. Verificación independiente sin bloqueantes funcionales; TLS directo, proxy TLS real y Google real pendientes.
- T6 — Verificación independiente y entrega: revalidación local e independiente registrada. El PR único a main, sin merge ni publicación, está pendiente por revisión nativa escalada; no se intentó el push.
- T7 — S32–S35: corrección local de rutas `c14af30`; riesgo 2; verificación independiente aprobada; worktree separado; no iniciar otra revisión ni integrar.

Entrega: `single-pr` (pedido explícito a `main`), con commits revisables por comportamiento. Estimación inicial: 1.500–2.500 líneas de implementación, pruebas y documentación; no incluye el lockfile.

## Log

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
