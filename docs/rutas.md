# Montar las rutas de ingreso

El punto de entrada HTTP es `crearRutas(opciones: OpcionesRutas): (pedido: Request) => Promise<Response>`, exportado por `@suti/ingreso/servidor`. Si querés conectar Google y sesiones con la configuración estándar sin ensamblar las dependencias a mano, usá `crearServidorIngreso`. Creá un manejador por instancia y reutilizalo entre pedidos, no uno por pedido.

```ts
import { crearRutas } from '@suti/ingreso/servidor';

const atenderIngreso = crearRutas({
  origenes: ['https://app.example'], // orígenes exactos, sin barra final
  paginaRedireccion: '/bienvenida', // ruta fija en el host de la vuelta
  validarGoogle,
  sesiones: { entrar, renovar, recuperar, confirmarCierre, verificar, jwks },
  claveConexion: (pedido) => conexionesDelAnfitrion.get(pedido),
});
```

`conexionesDelAnfitrion` representa los metadatos de transporte que agrega el adaptador de ese servidor. Montá el manejador bajo HTTPS en el prefijo elegido **y** en `/.well-known/jwks.json`. El prefijo por defecto es `/ingreso`; usá `prefijo: ''` si querés montar en la raíz. Si el servidor adapta la respuesta a otra interfaz, reenviá `Set-Cookie` como campos separados (`respuesta.headers.getSetCookie()`), sin unirlos con comas. No registres cuerpos, cookies ni cabeceras de autorización en el anfitrión.

## Contrato HTTP

Las rutas de la tabla usan el prefijo, salvo la raíz de JWKS. Todos los POST tienen un máximo de 16 KiB de cuerpo UTF-8, medido al leer el flujo incluso sin `Content-Length`. El límite de cabecera es de 16 KiB para `Cookie` donde se lee y para `Authorization` en `/quien-soy`. Todas las respuestas tienen `Cache-Control: no-store`.

| Método y ruta | Pedido | Éxito |
| --- | --- | --- |
| `POST /nonce` | JSON `{"modo":"ventana"}` o `{"modo":"redireccion"}` | `200 {nonce}` y cookie del desafío |
| `POST /ventana` | JSON `{"credential":"…"}` | `200 {pase, vence}`, cookies de renovación e intento y borrado de la cookie del desafío |
| `POST /redireccion` | Formulario de Google con `credential` y `g_csrf_token` | `303` a `paginaRedireccion` con cookies al completar el ingreso; si vence el plazo de 30 segundos o falla el desafío, `303` a `paginaRedireccion?suti=reintentar`, sin cookies |
| `POST /renovar` | JSON `{}` y cookie de renovación; para recuperar un ingreso en ventana, `{"intento":"<nonce>"}` y las cookies de renovación e intento | `200 {pase, vence}`; solo `{}` gira y emite la cookie de renovación |
| `POST /cerrar` | JSON `{"pase":"…"}`; solo con `{}` usa la cookie de renovación recibida | `200 {"estado":"cerrado","familia":"…"}`; no emite cookies |
| `GET /quien-soy` | `Authorization: Bearer <pase>` | `200 {usuario, vence, via, extra}`; las sesiones estándar devuelven `extra: {}` si el JWT no trae ese campo |
| `GET /.well-known/jwks.json` | Sin credenciales; también disponible en `/ingreso/.well-known/jwks.json` con el prefijo por defecto | `200` con el JWKS público |

En el navegador, los cuatro POST JSON llevan `Content-Type: application/json`, `X-Suti-Ingreso: 1`, `credentials: 'include'` y un `Origin` de la lista cerrada. Si la página y la API tienen orígenes distintos, deben ser del mismo sitio para que el navegador envíe las cookies `SameSite=Strict`. Los POST JSON y `quien-soy` admiten `OPTIONS`; el preflight comprueba el método y las cabeceras solicitadas, sin leer credenciales. CORS concede el origen exacto y credenciales solo a los orígenes permitidos, con `Vary: Origin`. `quien-soy` admite pedidos de servidor sin `Origin`, pero no de un origen ajeno. JWKS y la vuelta del formulario no usan CORS.

El plazo de redirección empieza antes de leer el formulario y abarca la verificación y la espera por la sesión. Si vence, el servidor deja de esperar, no inicia una sesión nueva y no emite cookies; una escritura ya iniciada en el almacén puede terminar después. Si el navegador no completa la vuelta, reabrí la app y consultá la cookie con `iniciar()` en lugar de reenviar el formulario.

En ambos modos, pasá el `nonce` devuelto a Google antes de iniciar el ingreso. En redirección, configurá `login_uri` con la URL HTTPS de `/redireccion`. El POST de Google es `application/x-www-form-urlencoded`: los campos `credential` y `g_csrf_token` deben aparecer exactamente una vez y no estar vacíos; se ignoran los demás campos, por ejemplo `select_by`. El token CSRF debe coincidir con **una sola** cookie `g_csrf_token`. Esa cookie de Google no reemplaza la cookie del desafío de Suti. La vuelta es una ruta local fija, en el mismo host que recibe el formulario, sin fragmento, pase, comprobante ni datos personales. El único parámetro que agrega es el código fijo `suti=reintentar` cuando termina la espera por plazo. Una vez en la página, `renovar` obtiene el pase en memoria.

La cookie del desafío `__Host-suti-nonce-<nonce>` lleva un valor aleatorio distinto del nonce y vence a los cinco minutos. Este plazo, incluido el del desafío en el almacén, es una decisión explícita del dueño para liberar antes las plazas abandonadas, no un retroceso. Es `HttpOnly; Secure; Path=/`, con `SameSite=Strict` para ventana y `SameSite=None` para permitir que llegue en el POST de navegación desde Google. Cada desafío tiene su propia cookie, de modo que otra pestaña no pisa el desafío pendiente. La cookie `__Host-suti-renovacion` es `HttpOnly; Secure; SameSite=Strict; Path=/`, sin `Domain` y con edad máxima de 30 días. La vuelta de Google debe usar el mismo host de API que emitió la cookie del desafío.

Los errores usan `{motivo}`: JSON o formulario inválido `400 pedido-invalido`, origen/cabecera/CSRF inválidos `403`, tipo no admitido `415 tipo-no-admitido`, cuerpo grande `413 cuerpo-demasiado-grande`, sesión inválida (también cookie ausente o ambigua en renovación) `401 sesion-invalida`, comprobante inválido `401 comprobante-invalido`, o `429 comprobante-invalido` con `Retry-After`. La indisponibilidad de Google devuelve `503 google-no-disponible`; la de la verificación (también si falla el almacén al consumir un nonce) devuelve `503 verificacion-no-disponible`; otros fallos de infraestructura devuelven `503 servicio-no-disponible`. Los errores no reflejan valores del pedido ni los motivos internos de verificación.

Para recuperar un ingreso en ventana cuya respuesta se cortó, mandá su `nonce` como `intento`. La cookie `__Host-suti-intento` tiene los mismos atributos que la de renovación. Se emite al ingresar en ventana y autentica el desafío consumido, la familia creada, la emisión y la llave del pase original. El vínculo sigue siendo el mismo al girar el secreto; ni la redirección ni la renovación con `{}` emiten la cookie de intento. Con una cookie de renovación activa de esa familia, solo se puede recuperar el pase original antes de su vencimiento de 15 minutos, sin cambiar `iat` ni `exp`.

Si el vínculo coincide y la cookie está retirada pero aún dentro de los 10 segundos de gracia, responde `409 {"motivo":"renovacion-en-gracia"}` sin pase ni cambios. Solo para el segundo pedido del navegador se usa `{"intento":"<nonce>","reconsulta":true}`: autentica el vínculo y exige la cookie activa sin revocar una huella retirada, aun si ya acabó la gracia. No modifica ni emite cookies. Solo se admite el booleano `true` junto con `intento`, sin campos adicionales.

Si no se comprueba el vínculo o el pase original venció, responde `409 {"motivo":"ingreso-no-confirmado"}` sin alterar la sesión; ese código no indica que se deba reintentar con el mismo intento. Con vínculo comprobado y credencial revocada, vencida o reutilizada fuera de la gracia, responde `401 {"motivo":"sesion-invalida"}`. La recuperación no gira ni extiende la sesión y **nunca emite `Set-Cookie`**. Si ya no está la llave privada original, puede firmar con la llave activa: solo cambian el `kid` y la firma, no el contenido ni el vencimiento. Tanto el giro ordinario con `{}` como el primer sondeo `{ "intento": "<nonce>" }` siguen revocando una huella retirada de la familia comprobada al terminar la gracia.

### Cierre ligado a la familia

Mandá el mismo pase en el JSON de cada intento, incluso si ya venció. El POST `/cerrar` ignora la cabecera `Authorization`. Con `pase` en el JSON, se usa solo ese pase: si es inválido, responde `cierre-no-confirmado` sin recurrir a la cookie. Con `{}`, la única credencial es la cookie que llegó en ese pedido. El preflight no cambia: en pedidos CORS del navegador, no solicites `Authorization` para `/cerrar`. `cerrado` incluye el identificador confirmado por el servidor, aunque la familia ya estuviera revocada y siga dentro de plazo.

El pase sirve solo para revocar: se exige una firma válida, una familia registrada del usuario firmado y `ahora < min(iat * 1000 + 30 días, vencimiento de renovación registrado)`. La igualdad no se admite en ninguno de los plazos. `iat` está en segundos Unix y se trunca al emitir el pase; el giro puede extender el plazo registrado, nunca la autoridad de un pase anterior. Un pase vencido sigue sin autenticar en `/quien-soy`.

El cierre no confirmado responde `{"motivo":"cierre-no-confirmado"}` sin `familia`: `400` si la forma del pedido no corresponde (por ejemplo, `pase` no es una cadena), `401` si no hay credencial utilizable (incluida una cadena vacía, una firma inválida o una familia no vigente) y `503` si el servidor no puede comprobar el cierre. Los rechazos de método, origen, cabecera propia, tipo o tamaño mantienen sus códigos y motivos de protocolo.

Ninguna respuesta de cierre, ni el `401` al renovar con una cookie revocada, envía `Set-Cookie`. Las cookies de renovación revocadas quedan inertes en el navegador hasta vencer o hasta que un ingreso nuevo las pise. El borrado de la cookie separada del desafío tras ingresar no cambia.

## Dependencias y almacén de desafíos

- `validarGoogle(comprobante, { consumirNonce })` devuelve `{ok: true, persona: {sub, correoVerificado?, correo?}}` o `{ok: false, motivo}`. El verificador estándar siempre incluye el booleano `correoVerificado`; si un adaptador no lo incluye, la sesión usa `false` al llamar a `extra`. Debe llamar y esperar `consumirNonce(nonce)` **una sola vez, solo después** de verificar la firma y las demás condiciones del comprobante. El manejador no abre una sesión sin un consumo exitoso. Usá `google-no-disponible` para fallas de Google y `verificacion-no-disponible` para fallas de infraestructura de la verificación, no para comprobantes inválidos.
- `sesiones.entrar(persona, intento?)` y `sesiones.renovar(secreto)` entregan `{pase, vence, secreto}` (`vence` conserva las unidades del servicio de sesión); `renovar` devuelve `null` para una sesión inválida. Al pasar el nonce de ventana consumido, `entrar` debe agregar `vinculoIntento`, que va solo en la cookie. `sesiones.recuperar(secreto, intento, vinculo, reconsulta?)` comprueba ese vínculo y recupera el pase original vigente sin girar; entrega `{pase, vence}`, `renovacion-en-gracia` para una huella retirada de esa familia dentro de la gracia, `ingreso-no-confirmado` si no puede recuperar el ingreso o `null` si la credencial comprobada no es válida. `sesiones.confirmarCierre({pase} | {secreto})` devuelve la familia revocada o `null` si no se puede confirmar con esa credencial; `cerrar(secreto)` no lo reemplaza. Una falla de infraestructura se lanza. `crearRutas` falla con `TypeError` al montar si `recuperar` o `confirmarCierre` no son funciones. Antes de la versión 1.0 los cambios de interfaz se exigen al arrancar, sin capa de compatibilidad. `sesiones.verificar(pase)` devuelve `{ok: true, usuario, vence, via: 'google', extra?}` o `{ok: false, motivo}`. `sesiones.jwks()` debe devolver solo el JWKS público, sin material privado. Estos métodos pueden ser sincrónicos o asíncronos.
- `almacenNonces` es opcional. El almacén predeterminado vive en memoria, tiene capacidad para 16.384 desafíos en total y admite hasta 512 pendientes por clave de conexión. Consumir un desafío o alcanzar su vencimiento libera el cupo. Los pedidos que devuelven `''` o `undefined` comparten un único grupo interno `sin-clave`, distinto de cualquier clave real, también con 512 plazas. Si se alcanza un tope, responde `503 servicio-no-disponible` sin emitir cookie ni desalojar desafíos vigentes. Para varias instancias, inyectá un `AlmacenNonces` compartido: `guardar(nonce, {modo, vinculo, vence}, ahora, conexion?)` inserta sin sobrescribir y devuelve `false` si no insertó; el almacén compartido debe aplicar atómicamente el cupo usando la clave de emisión, aunque la conexión cambie antes del consumo. Tratá `conexion` como una clave interna opaca; llega normalizada y es `undefined` solo si se desactivaron los cupos por conexión. `consumir(nonce, modo, vinculo, ahora)` comprueba existencia, vencimiento, modo y vínculo y borra **en la misma operación atómica**. Devuelve `true` a un solo consumidor; una comparación fallida no debe borrar el desafío vigente. `vence` y `ahora` son milisegundos Unix; el desafío no es válido a partir de `vence`. El almacén debe mantener sincronizado el reloj entre instancias y tratar `vinculo` como secreto efímero.

## Identificar la conexión

`crearServidorIngreso` exige configurar `claveConexion` al construirse. Pasá una función `(pedido: Request) => string | undefined` que devuelva una clave opaca a partir de metadatos de transporte confiables del anfitrión, o `undefined` si no puede identificar la conexión. Las claves de más de 256 caracteres se resumen con SHA-256 y no se confunden con claves cortas. Si usás la API de bajo nivel `crearRutas` sin resolvedor, todos los pedidos comparten el grupo `sin-clave`. Solo `claveConexion: false` desactiva explícitamente el cupo de desafíos por conexión y el contador de comprobantes inválidos; queda el tope global de desafíos. Usalo solo para pruebas o desarrollo local: **es inseguro en producción**, donde un solo cliente podría ocupar todo el almacén.

No se confía en ninguna cabecera por defecto. Si toda la entrada pasa por proxies confiables y **no se puede llegar directamente al origen**, podés elegir uno de estos resolvedores:
```ts
import { claveConexionCloudflare, crearClaveConexionXForwardedFor } from '@suti/ingreso/servidor';

// Elegí solo según el despliegue:
const paraCloudflare = claveConexionCloudflare;
const paraTraefik = crearClaveConexionXForwardedFor(1);
```

- `claveConexionCloudflare` lee una sola IP válida de `CF-Connecting-IP`. Usalo solo detrás de Cloudflare, si controlás que Cloudflare fije la cabecera y bloquee el acceso directo al origen.
- `crearClaveConexionXForwardedFor(n)` exige un entero positivo seguro. Cada uno de los `n` proxies de confianza tiene que agregar la IP del par del que recibió el pedido a la derecha de `X-Forwarded-For`. Configurá la cantidad exacta de proxies para toda entrada: con uno se toma el último valor, con dos el penúltimo. Ignora lo que queda a la izquierda de ese límite: puede venir del cliente. Si la cabecera falta, no llega al salto configurado o una entrada del tramo de confianza es inválida, devuelve `undefined`. No lo uses si la cantidad de saltos puede variar, se puede saltar un proxy o el origen acepta tráfico directo.

## Límite de respuestas inválidas por conexión

El contador local de cada manejador guarda hasta 4.096 grupos de conexión (al llenarse, descarta la entrada más antigua). En una ventana de 60 segundos desde el primer inválido, tras diez rechazos devuelve `429` con los segundos restantes en `Retry-After` solo para nuevos comprobantes inválidos. Los comprobantes válidos, el formulario/CSRF inválido y la indisponibilidad de Google o de la verificación no suman a ese contador; tampoco se consulta el estado del contador para bloquear un ingreso válido. `Retry-After` queda expuesto a JavaScript en respuestas CORS permitidas. Esto limita **respuestas a credenciales inválidas**, no es una cuota de CPU previa a la verificación: el servidor anfitrión sigue siendo responsable de los límites generales de transporte.

En `crearServidorIngreso`, `sesion.reloj` conserva prioridad para la sesión. Si no se pasa, la sesión usa el reloj de las rutas.
