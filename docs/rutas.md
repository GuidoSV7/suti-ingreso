# Montar las rutas de ingreso

El punto de entrada HTTP es `crearRutas(opciones: OpcionesRutas): (pedido: Request) => Promise<Response>`, exportado por `@suti/ingreso/servidor` (`dist/rutas.js` en este repo después de compilar). Si querés conectar Google y sesiones con la configuración estándar sin ensamblar las dependencias a mano, usá `crearServidorIngreso`. Creá un manejador por instancia y reutilizalo entre pedidos, no uno por pedido.

```ts
import { crearRutas } from '@suti/ingreso/servidor';

const atenderIngreso = crearRutas({
  origenes: ['https://app.example'], // orígenes exactos, sin barra final
  paginaRedireccion: '/bienvenida', // ruta fija en el host de la vuelta
  validarGoogle,
  sesiones: { entrar, renovar, cerrar, verificar, jwks },
  claveConexion: (pedido) => conexionesDelAnfitrion.get(pedido),
});
```

`conexionesDelAnfitrion` representa los metadatos de transporte que agrega el adaptador de ese servidor. Montá el manejador bajo HTTPS en el prefijo elegido **y** en `/.well-known/jwks.json`. El prefijo por defecto es `/ingreso`; usá `prefijo: ''` si querés montar en la raíz. Si el servidor adapta la respuesta a otra interfaz, reenviá `Set-Cookie` como campos separados (`respuesta.headers.getSetCookie()`), sin unirlos con comas. No registres cuerpos, cookies ni cabeceras de autorización en el anfitrión.

## Contrato HTTP

Las rutas de la tabla usan el prefijo, salvo la raíz de JWKS. Todos los POST tienen un máximo de 16 KiB de cuerpo UTF-8, medido al leer el flujo incluso sin `Content-Length`. `Cookie` y `Authorization` se aceptan hasta 16 KiB por cabecera. Todas las respuestas tienen `Cache-Control: no-store`.

| Método y ruta | Pedido | Éxito |
| --- | --- | --- |
| `POST /nonce` | JSON `{"modo":"ventana"}` o `{"modo":"redireccion"}` | `200 {nonce}` y cookie del desafío |
| `POST /ventana` | JSON `{"credential":"…"}` | `200 {pase, vence}`, cookie de renovación y borrado de la cookie del desafío |
| `POST /redireccion` | Formulario de Google con `credential` y `g_csrf_token` | `303` a `paginaRedireccion`, cookie de renovación y borrado de la cookie del desafío |
| `POST /renovar` | JSON `{}` y cookie de renovación | `200 {pase, vence}` y la nueva cookie de renovación |
| `POST /cerrar` | JSON `{}` y cookie de renovación | `204`, sin cuerpo, y borrado de la cookie de renovación |
| `GET /quien-soy` | `Authorization: Bearer <pase>` | `200 {usuario, vence, via, extra}` (`extra` se omite si no se definió) |
| `GET /.well-known/jwks.json` | Sin credenciales; también disponible en `/ingreso/.well-known/jwks.json` con el prefijo por defecto | `200` con el JWKS público |

En el navegador, los cuatro POST JSON llevan `Content-Type: application/json`, `X-Suti-Ingreso: 1`, `credentials: 'include'` y un `Origin` de la lista cerrada. Si la página y la API tienen orígenes distintos, deben ser del mismo sitio para que el navegador envíe las cookies `SameSite=Strict`. Los POST JSON y `quien-soy` admiten `OPTIONS`; el preflight comprueba el método y las cabeceras solicitadas, sin leer credenciales. CORS concede el origen exacto y credenciales solo a los orígenes permitidos, con `Vary: Origin`. `quien-soy` admite pedidos de servidor sin `Origin`, pero no de un origen ajeno. JWKS y la vuelta del formulario no usan CORS.

En ambos modos, pasá el `nonce` devuelto a Google antes de iniciar el ingreso. En redirección, configurá `login_uri` con la URL HTTPS de `/redireccion`. El POST de Google es `application/x-www-form-urlencoded`: los campos `credential` y `g_csrf_token` deben aparecer exactamente una vez y no estar vacíos; se ignoran los demás campos, por ejemplo `select_by`. El token CSRF debe coincidir con **una sola** cookie `g_csrf_token`. Esa cookie de Google no reemplaza la cookie del desafío de Suti. La vuelta es una ruta local fija, en el mismo host que recibe el formulario, sin consulta, fragmento, pase ni comprobante. Una vez en la página, `renovar` obtiene el pase en memoria.

La cookie del desafío `__Host-suti-nonce-<nonce>` lleva un valor aleatorio distinto del nonce y vence a los diez minutos. Es `HttpOnly; Secure; Path=/`, con `SameSite=Strict` para ventana y `SameSite=None` para permitir que llegue en el POST de navegación desde Google. Cada desafío tiene su propia cookie, de modo que otra pestaña no pisa el desafío pendiente. La cookie `__Host-suti-renovacion` es `HttpOnly; Secure; SameSite=Strict; Path=/`, sin `Domain` y con edad máxima de 30 días. La vuelta de Google debe usar el mismo host de API que emitió la cookie del desafío.

Los errores usan `{motivo}`: JSON o formulario inválido `400 pedido-invalido`, origen/cabecera/CSRF inválidos `403`, tipo no admitido `415 tipo-no-admitido`, cuerpo grande `413 cuerpo-demasiado-grande`, sesión inválida (también cookie ausente o ambigua en renovación o cierre) `401 sesion-invalida`, comprobante inválido `401 comprobante-invalido`, o `429 comprobante-invalido` con `Retry-After`. La indisponibilidad de Google devuelve `503 google-no-disponible`; la de la verificación (también si falla el almacén al consumir un nonce) devuelve `503 verificacion-no-disponible`; otros fallos de infraestructura devuelven `503 servicio-no-disponible`. Los errores no reflejan valores del pedido ni los motivos internos de verificación.

## Dependencias y almacén de desafíos

- `validarGoogle(comprobante, { consumirNonce })` devuelve `{ok: true, persona: {sub, correo?}}` o `{ok: false, motivo}`. Debe llamar y esperar `consumirNonce(nonce)` **una sola vez, solo después** de verificar la firma y las demás condiciones del comprobante. El manejador no abre una sesión sin un consumo exitoso. Usá `google-no-disponible` para fallas de Google y `verificacion-no-disponible` para fallas de infraestructura de la verificación, no para comprobantes inválidos.
- `sesiones.entrar(persona)` y `sesiones.renovar(secreto)` entregan `{pase, vence, secreto}` (`vence` conserva las unidades del servicio de sesión); `renovar` devuelve `null` para una sesión inválida. `sesiones.cerrar(secreto)` anula la familia; la ruta espera a que termine antes de borrar la cookie. `sesiones.verificar(pase)` devuelve `{ok: true, usuario, vence, via: 'google', extra?}` o `{ok: false, motivo}`. `sesiones.jwks()` debe devolver solo el JWKS público, sin material privado. Estos métodos pueden ser sincrónicos o asíncronos.
- `almacenNonces` es opcional. El almacén predeterminado vive en memoria, tiene capacidad para 4.096 desafíos, descarta los vencidos y no desaloja desafíos activos para insertar otros. Al llenarse responde `503`. Para varias instancias, inyectá un `AlmacenNonces` compartido: `guardar(nonce, {modo, vinculo, vence}, ahora)` inserta sin sobrescribir y devuelve `false` si no insertó; `consumir(nonce, modo, vinculo, ahora)` comprueba existencia, vencimiento, modo y vínculo y borra **en la misma operación atómica**. Devuelve `true` a un solo consumidor; una comparación fallida no debe borrar el desafío vigente. `vence` y `ahora` son milisegundos Unix; el desafío no es válido a partir de `vence`. El almacén debe mantener sincronizado el reloj entre instancias y tratar `vinculo` como secreto efímero.

## Límite de respuestas inválidas por conexión

`claveConexion(pedido)` es opcional, pero se necesita para activar el conteo. Debe devolver una clave opaca obtenida de información confiable del anfitrión o `undefined` cuando no se pueda determinar. La librería no usa `X-Forwarded-For`, `CF-Connecting-IP` ni otras cabeceras del cliente como fuente. El contador local de cada manejador guarda hasta 4.096 conexiones (al llenarse, descarta la entrada más antigua). En una ventana de 60 segundos desde el primer inválido, tras diez rechazos devuelve `429` con los segundos restantes en `Retry-After` solo para nuevos comprobantes inválidos. Los comprobantes válidos, el formulario/CSRF inválido y la indisponibilidad de Google o de la verificación no suman a ese contador; tampoco se consulta el estado del contador para bloquear un ingreso válido. `Retry-After` queda expuesto a JavaScript en respuestas CORS permitidas. Esto limita **respuestas a credenciales inválidas**, no es una cuota de CPU previa a la verificación: el servidor anfitrión sigue siendo responsable de los límites generales de transporte.
