# Ingreso en el navegador

Importá `crearIngreso` de `@suti/ingreso/navegador`. Si servís módulos ES sin empaquetador, usá un mapa de importación que resuelva ese nombre a la URL del módulo, como en el [ejemplo](../ejemplo/). `crearIngreso` no llama al servidor ni carga Google por sí sola. Usá una instancia por página para la sesión y un contenedor dedicado al botón.

```html
<div id="boton-google"></div>
<button id="cerrar" type="button">Cerrar sesión</button>
<p id="estado" role="status"></p>
<script type="module">
  import { crearIngreso } from '@suti/ingreso/navegador';

  const ingreso = crearIngreso({ clienteGoogle: 'TU_CLIENTE.apps.googleusercontent.com' });
  const boton = document.querySelector('#boton-google');
  const cerrar = document.querySelector('#cerrar');
  const estado = document.querySelector('#estado');

  async function mostrar() {
    try {
      await ingreso.mostrarBoton(boton);
    } catch (error) {
      estado.textContent = error.message;
    }
  }

  ingreso.alEntrar(() => { estado.textContent = 'Sesión abierta'; });
  ingreso.alSalir(() => { estado.textContent = 'Sesión cerrada'; });
  if (!(await ingreso.iniciar())) await mostrar();

  cerrar.addEventListener('click', async () => {
    cerrar.disabled = true;
    try {
      await ingreso.cerrar();
      await mostrar();
    } catch (error) {
      estado.textContent = error.message;
    } finally {
      cerrar.disabled = false;
    }
  });

  async function pedirPerfil() {
    const pase = ingreso.obtenerPase();
    if (!pase) return null;
    return fetch('/api/perfil', { headers: { Authorization: `Bearer ${pase}` } });
  }
</script>
```

## API

| Función | Comportamiento |
| --- | --- |
| `crearIngreso({ clienteGoogle, prefijo?, modo? })` | El `prefijo` es `/ingreso` por defecto; admite una ruta o una URL HTTP(S) sin consulta ni fragmento. `modo` puede ser `'ventana'` o `'redireccion'`; si se omite, usa redirección en iPhone y ventana en los demás. |
| `mostrarBoton(contenedor)` | Carga Google Identity Services (GIS) solo cuando se llama, pide un desafío y monta el botón oficial, sin One Tap. Puede rechazar si no logra preparar el botón. Detecta los navegadores internos conocidos de Instagram, Facebook y TikTok por el agente de usuario; en esos casos no pide el desafío ni carga Google y muestra «Abrí el enlace en el navegador del teléfono.». |
| `iniciar()` | Intenta recuperar la sesión a partir de la cookie, también al volver de la redirección. Después de invalidarse o durante un sondeo, consulta a las otras pestañas solo por el enfriamiento. Si debe esperar, libera la cola y el candado y vuelve a preguntar al recuperar el turno, antes de consultar la cookie con `{}`. Puede reutilizar un pase compartido de otra pestaña bajo las condiciones de «Renovación, fallos y pestañas»; tras una invalidación consulta la cookie propia, sin adoptar avisos anteriores a la revalidación ni la respuesta de una recuperación en curso. Devuelve una promesa con el pase vigente o `null`. Si el pedido falla de forma transitoria, la promesa puede devolver `null` antes de que los reintentos recuperen la sesión. |
| `obtenerPase()` | Devuelve de forma síncrona el pase vigente o `null`. Consultalo justo antes de cada pedido y no lo copies a almacenamiento. |
| `alEntrar(fn)` y `alSalir(fn)` | Avisan al empezar y terminar una sesión, no en cada renovación ni al vencer el pase durante un corte. `fn` recibe el pase en `alEntrar` y no recibe argumentos en `alSalir`. Cada registro devuelve una función para desuscribirse. |
| `cerrar()` | Espera la renovación o el ingreso local ya enviado y pide al servidor que revoque la familia original. Solo confirma el cierre con `{ "estado": "cerrado", "familia": "…" }` para esa familia, o con un aviso de otra pestaña que haya confirmado el cierre de la misma familia. Conserva un pase de otra familia, incluso si llegó mientras se cerraba la anterior. Si no se confirma, rechaza con «No se pudo cerrar la sesión.» sin anunciar la salida ni quitar el pase. |
| `disponer()` | Al desmontar la integración, quita el botón, vacía el pase y los avisos de esta instancia, cierra el canal y cancela esperas y pedidos locales. No cierra la sesión en el servidor. |

GIS tiene una configuración por página. Volvé a llamar a `mostrarBoton` después de un rechazo explícito o para pedir un desafío nuevo si pasaron cinco minutos. Si se confirma el cierre de la familia actual y el botón estaba montado, la librería cancela sus callbacks que todavía no enviaron el pedido y vuelve a pedir un desafío.

- **Ventana:** la librería manda el comprobante como JSON una sola vez. Tiene 30 segundos para recibir y leer la respuesta. Si la entrega es incierta, consulta `/renovar` con `{"intento":"<nonce>"}`. El servidor solo devuelve el pase de esa sesión, sin girar la cookie. Si la página ya tiene un pase más nuevo de esa familia o confirmó un ingreso posterior, conserva ese pase y no vuelve a anunciar la entrada.
  - Cada sondeo tiene cinco segundos, incluida la lectura del cuerpo. Ante un corte, un `429` o un `503`, reintenta con el mismo desafío, respetando `Retry-After`, sin ocupar la cola ni el candado entre intentos. Un `429` del sondeo impone la misma espera a todos los pedidos posteriores a `/renovar`, también los de otro intento o de otra pestaña que pueda coordinarse. Ese plazo no bloquea `/ventana`.
  - Solo un `409` con `{ "motivo": "renovacion-en-gracia" }` permite una segunda consulta en el mismo turno, con el mismo desafío y `reconsulta: true`. El navegador envía la cookie sucesora si ya llegó; la segunda consulta no revoca una cookie que sigue retirada. Si el enfriamiento impide hacerla en ese turno, no se programa para después. Si no confirma el ingreso, o el primer sondeo devuelve otro `409` o un `401`, se pide otro desafío sin borrar un pase vigente ni anunciar una salida. No hay una tercera consulta ni una renovación ordinaria como alternativa.
  - El cierre confirmado o `disponer()` detienen los reintentos. Un `429` del pedido de ingreso (no del sondeo) no consulta la cookie y demora cualquier remontaje hasta el `Retry-After`.
- **Redirección:** registrá como URI de retorno exacta la URL absoluta de `<prefijo>/redireccion`. Google navega allí y envía el formulario; la app no controla ese POST. El servidor verifica la protección CSRF y tiene 30 segundos desde que recibe el pedido. Si vence el plazo y puede responder, vuelve con un `303` sin cookie nueva. Llamá a `iniciar()` al cargar la app, también si tenés que reabrirla: solo se recupera la sesión si el navegador recibió la cookie. No recargues el POST ni busques comprobantes o pases en la URL.

## Renovación, fallos y pestañas

- La renovación comienza antes de vencer el pase. Cada renovación y cada intento de cierre tienen un plazo de cinco segundos para recibir y leer la respuesta; agotarlo no invalida la sesión. Ante límites o errores de red respeta `Retry-After` (segundos o fecha HTTP), si está disponible. Sin él, la espera crece de 1 a 30 segundos. Un pase que venció ya no se devuelve, pero el cliente no anuncia la salida hasta la confirmación de cierre o un `401` con `{ "motivo": "sesion-invalida" }` en una renovación ordinaria.
- Si el navegador conoce el pase original, lo manda en el JSON de todos los intentos de cierre, aunque haya vencido. Leer su familia solo permite distinguir sesiones: el servidor comprueba la firma. Si no conoce un pase, manda `{}` una sola vez para usar la cookie de ese pedido; no reintenta ante un fallo transitorio porque la cookie podría corresponder ya a otra familia. El servidor no borra la cookie revocada: queda inerte hasta vencer o hasta que la reemplace otro ingreso.
- Cuando Web Locks y BroadcastChannel están disponibles, las pestañas del mismo origen y con el mismo prefijo normalizado coordinan los pedidos que cambian la sesión. Antes de renovar esperan hasta 100 ms por un resultado de otra pestaña, incluso si el lock ya está libre. Un pase compartido se puede reutilizar solo antes de su próxima renovación; al arrancar, además, el resultado debe tener como máximo un segundo. El segundo de frescura solo se aplica al pase: una espera por `Retry-After` conserva su plazo al abrir una pestaña nueva. Un aviso de cierre confirmado sigue valiendo si llega después de un error transitorio de renovación. Una pestaña que lo recibe descarta los pases demorados de esa familia, incluso si todavía no tenía un pase. El aviso no descarta un ingreso que ya se envió y que devuelve un pase de otra familia. Si falta coordinación o no llega un resultado a tiempo, el cliente consulta al servidor, cuya gracia cubre renovaciones concurrentes. Sin canal, las otras pestañas detectan la revocación al renovar.
- No se guarda ningún pase ni comprobante en almacenamiento del navegador. El canal de sesión comparte el pase vigente únicamente entre contextos del mismo origen; no es una barrera contra otros scripts que ya se ejecutan en ese origen. La cookie de renovación la administra el servidor y la página no la lee.
- Los pedidos al servidor usan `credentials: 'include'`, JSON y `X-Suti-Ingreso: 1`. Si el prefijo apunta a otro origen, el servidor debe permitir el origen exacto con CORS y credenciales, y exponer `Retry-After`. La URL debe ser compatible con la cookie `SameSite=Strict`: permitir CORS no habilita una cookie entre sitios distintos.
