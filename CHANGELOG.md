# Registro de cambios

## 0.2.1

- Corrige un fallo de la 0.2.0: al remontar el botón de Google (por ejemplo, después de cerrar sesión) el contenedor quedaba vacío.

## 0.2.0

- Puerta `buscarPersonaPorCorreo(correo)` para servicios del dueño (como Suti cuentas) que solo conocen la huella HMAC de la persona: devuelve el `usuario` de su sesión, o `null` si no tiene, para después borrar con `borrarPersona(usuario)`. Requiere `claveCorreo` y un almacén con barrido de correos; sin datos personales en el registro.

## 0.1.0

- Primera versión de `@suti/ingreso`: ingreso con Google y sesión propia para Node y Cloudflare Workers.
- Se incorpora el guion `generar-llaves` para preparar las llaves de firma y los secretos de sesión.

Hasta la versión 1.0, los cambios de interfaz suben la versión menor y se anotan en este registro.
