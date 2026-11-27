# Ingreso en el navegador

Serví `dist/navegador.js` como módulo ES. `crearIngreso` no llama al servidor ni carga Google por sí sola. Usá una instancia por página para la sesión y un contenedor dedicado al botón.

```html
<div id="boton-google"></div>
<button id="cerrar" type="button">Cerrar sesión</button>
<p id="estado" role="status"></p>
<script type="module">
  import { crearIngreso } from './navegador.js';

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
| `iniciar()` | Intenta recuperar la sesión a partir de la cookie, también al volver de la redirección. Devuelve una promesa con el pase vigente o `null`. Si el primer pedido falla de forma transitoria, la promesa puede devolver `null` antes de que los reintentos recuperen la sesión. |
| `obtenerPase()` | Devuelve de forma síncrona el pase vigente o `null`. Consultalo justo antes de cada pedido y no lo copies a almacenamiento. |
| `alEntrar(fn)` y `alSalir(fn)` | Avisan al empezar y terminar una sesión, no en cada renovación ni al vencer el pase durante un corte. `fn` recibe el pase en `alEntrar` y no recibe argumentos en `alSalir`. Cada registro devuelve una función para desuscribirse. |
| `cerrar()` | Pide al servidor que revoque la sesión y quite la cookie. Espera cualquier renovación o ingreso local ya enviado antes de cerrar. Un error transitorio no anuncia la salida. Un `204` o una sesión definitivamente inválida, incluso si los confirma otra pestaña, quitan el pase y anuncian una sola salida. Si la confirmación es remota, se cancelan los reintentos; un pedido local ya enviado se deja terminar sin aplicar su resultado. Sin confirmación, otro rechazo definitivo de ese pedido hace que `cerrar()` rechace sin quitar el pase. |
| `disponer()` | Al desmontar la integración, quita el botón, vacía el pase y los avisos de esta instancia, cierra el canal y cancela esperas y pedidos locales. No cierra la sesión en el servidor. |

GIS tiene una configuración por página. Volvé a llamar a `mostrarBoton` para montar el botón después de cerrar, después de un ingreso en ventana rechazado o para pedir un desafío nuevo si pasaron cinco minutos. Si Google entrega el comprobante en ventana, la librería lo manda al servidor como JSON; nunca lo usa como pase. En redirección, registrá como URI de retorno exacta la URL absoluta de `<prefijo>/redireccion`: Google manda allí el formulario. El servidor verifica la protección CSRF de Google y vuelve a la página; llamá a `iniciar()` al cargar, sin buscar comprobantes ni pases en la URL.

## Renovación, fallos y pestañas

- La renovación comienza antes de vencer el pase. Ante límites o errores de red respeta `Retry-After` (segundos o fecha HTTP), si está disponible. Sin él, la espera crece de 1 a 30 segundos. Un pase que venció ya no se devuelve, pero el cliente no anuncia la salida hasta la confirmación de cierre o un `401` con `{ "motivo": "sesion-invalida" }`.
- Cuando Web Locks y BroadcastChannel están disponibles, las pestañas del mismo origen y con el mismo prefijo normalizado coordinan los pedidos que cambian la sesión. Antes de renovar esperan hasta 100 ms por un resultado de otra pestaña, incluso si el lock ya está libre. Un pase compartido se puede reutilizar solo antes de su próxima renovación; al arrancar, además, el resultado debe tener como máximo un segundo. El segundo de frescura solo se aplica al pase: una espera por `Retry-After` conserva su plazo al abrir una pestaña nueva. Un aviso de cierre confirmado sigue valiendo si llega después de un error transitorio de renovación. Si falta coordinación o no llega un resultado a tiempo, el cliente consulta al servidor, cuya gracia cubre renovaciones concurrentes. Sin canal, las otras pestañas detectan la revocación al renovar.
- No se guarda ningún pase ni comprobante en almacenamiento del navegador. El canal de sesión comparte el pase vigente únicamente entre contextos del mismo origen; no es una barrera contra otros scripts que ya se ejecutan en ese origen. La cookie de renovación la administra el servidor y la página no la lee.
- Los pedidos al servidor usan `credentials: 'include'`, JSON y `X-Suti-Ingreso: 1`. Si el prefijo apunta a otro origen, el servidor debe permitir el origen exacto con CORS y credenciales, y exponer `Retry-After`. La URL debe ser compatible con la cookie `SameSite=Strict`: permitir CORS no habilita una cookie entre sitios distintos.
