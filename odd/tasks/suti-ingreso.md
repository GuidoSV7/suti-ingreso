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
- **S3.** Comprueba el emisor (`accounts.google.com`, con o sin `https://`), que el destinatario sea el identificador de cliente configurado, y el vencimiento con un margen de reloj de 30 segundos.
- **S4.** Identifica a la persona por el campo `sub`, nunca por el correo. El correo cambia; `sub` no.
- **S5.** Exige un número de un solo uso (`nonce`): el servidor lo entrega antes del ingreso, vence a los 10 minutos, y el comprobante tiene que traerlo. Usado una vez, no vale más. Así un comprobante robado no se puede repetir.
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

- T1 — S1–S6, S25 (verificación): worktree Google; riesgo 2; commit pendiente.
- T2 — S10–S21: worktree de cuentas y sesión; riesgo 2; commit pendiente.
- T3 — S26–S31: worktree de navegador; riesgo 2; commit pendiente.
- T4 — S5, S7–S9, S22–S25: rutas, desafío ligado al navegador y prueba integrada; riesgo 2; commit pendiente.
- T5 — S7–S9, S27–S29, D3, O2: ejemplo, documentación y verificación en runtimes; commit pendiente.
- T6 — Verificación independiente y entrega: un PR a main, sin merge ni publicación; pendiente.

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
