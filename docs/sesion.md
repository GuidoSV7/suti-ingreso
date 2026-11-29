# Cuentas, sesión y verificación offline

`crearSesiones(config: ConfigSesion): Sesiones`, en `src/sesion.ts`, no recibe comprobantes de Google ni pedidos HTTP. Las rutas deben llamar a `entrar` solo después de verificar el comprobante, el `nonce` y, si corresponde, la vuelta de Google. `sub` es el identificador de Google; `correo` debe estar verificado si se pasa. El correo no identifica a la persona.

| Método | Resultado |
| --- | --- |
| `entrar({ sub, correo? }, intento?)` | `Promise<{ pase: string; vence: number; secreto: string; vinculoIntento?: string }>`; solo incluye `vinculoIntento` si recibió el desafío de ventana ya consumido. |
| `renovar(secreto)` | `{ pase, vence, secreto }` o `null` para un secreto inválido, vencido o revocado. Los errores de infraestructura no se convierten en `null`. |
| `recuperar(secreto, intento, vinculo)` | `{ pase, vence }`, `ingreso-no-confirmado` si no se comprueba el vínculo o `null` si la credencial comprobada no es válida. No emite un secreto nuevo. |
| `cerrar(secreto)` | `Promise<void>`; método legado, idempotente incluso con un secreto ausente o desconocido. |
| `confirmarCierre({pase} \| {secreto})` | `Promise<string \| null>`; devuelve la familia confirmada al revocarla o si ya estaba revocada y sigue dentro de plazo. `null` indica que la credencial no permite confirmarla. |
| `verificar(pase)` | `Promise<{ ok: true; usuario; vence; via: 'google'; extra } \| { ok: false; motivo }>` |
| `jwks()` | `Promise<{ keys: LlavePublica[] }>`; solo llaves públicas. |
| `borrarPersona(usuario)` | `Promise<void>`; borra persona y todas sus familias y huellas. |

`vence` es el vencimiento del pase en **segundos Unix**. El pase es un JWT Ed25519 de 15 minutos con `sub` (identificador interno), `via`, `iat`, `exp`, `familia` y `extra`. Para respuestas HTTP, **no enviar `secreto` como JSON**. La ruta guarda ese valor en la cookie `__Host-` con `Path=/`, `HttpOnly`, `Secure`, `SameSite=Strict` y una duración de 30 días. Al cerrar, la ruta revoca en el servidor sin modificar la cookie; revocada, queda inerte hasta que venza o la reemplace un nuevo ingreso. El navegador conserva el pase solo en memoria. Lo envía como `Authorization: Bearer` para autenticarse; para cerrar va en el JSON, porque `/cerrar` ignora esa cabecera. El control de origen, JSON, cabecera propia y CORS queda en las rutas.

## Configuración y llaves

- `almacen`: un `AlmacenSesion` (en `src/almacen.ts`). `crearSesiones` y `crearServidorIngreso` fallan con `TypeError` al construirse si `confirmarCierre` o `recuperar` faltan o no son funciones. Antes de la versión 1.0 los cambios de interfaz se exigen al arrancar, sin capa de compatibilidad.
- `firma`: `{ kid, publica, privada }`, con `CryptoKey` Ed25519 de verificación (exportable como JWK) y firma (puede no ser exportable). `kid` contiene 1–128 caracteres alfanuméricos ASCII, guion o guion bajo. No reutilizar un `kid` para otro par. `await sesiones.jwks()` valida el par y las llaves de firma al arrancar.
- `claveSub`, `claveRenovacion`: dos claves independientes de 32 bytes aleatorios. Guardarlas fuera del almacén y compartirlas, sin cambios, entre réplicas. Cambiar la primera cambia las huellas de identidad; para migrar cualquiera de ellas hace falta un plan de migración. No generarlas de nuevo al reiniciar el proceso.
- `claveCorreo`: clave AES-256-GCM opcional, independiente. Si no se configura, no se escribe correo. Si se configura, un ingreso con correo actualiza el ciphertext; un ingreso sin correo lo deja como estaba. El formato es `v1.<iv en base64url>.<ciphertext con etiqueta en base64url>`; el IV tiene 12 bytes al azar y los datos asociados son UTF-8 de `suti:correo:v1`, un byte nulo y la huella de `sub`. Apagar la opción no borra correos que ya se habían guardado.
- `reloj`: función síncrona opcional que devuelve milisegundos Unix enteros (`Date.now` por defecto). Las réplicas y los verificadores deben tener el reloj sincronizado. En una renovación, el almacén lee el reloj después de obtener exclusividad, no al llegar el pedido.
- `extra`: función opcional `(usuario: string) => DatosExtra | Promise<DatosExtra>`; se evalúa en el ingreso y se guarda su objeto JSON para esa familia, sin volver a llamarla al renovar. Por defecto, `{}`. No pasar datos privados: el contenido del pase se puede leer sin una llave.

Publicar `jwks()` en `/.well-known/jwks.json`. En otro servidor, `await crearVerificadorPases(jwks, reloj?)` (de `src/pase.ts`) importa una instantánea confiable; la función que devuelve comprueba pases sin llamadas de red ni consultas al almacén. El código de verificación es el mismo que usa `sesiones.verificar`. Los motivos son `formato`, `algoritmo`, `llave`, `firma`, `contenido` o `vencido`. Se toleran hasta 30 segundos de desfase para una emisión (`iat`) futura. No hay margen para el vencimiento (`exp`). El verificador se configura con el JWKS de este servicio, no con llaves suministradas por el portador del pase.

Al rotar la llave, publicar primero el nuevo `kid` y distribuir el par a las réplicas; `anteriores` admite llaves adicionales con o sin privada. Cambiar `firma` al nuevo par una vez que las réplicas y los consumidores conozcan la llave. Mantener la pública vieja al menos 15 minutos desde el último pase que firmó, y la privada vieja en todas las réplicas que atiendan renovaciones hasta que terminen todas las gracias de 10 segundos de esa llave. La privada permite reconstruir exactamente el mismo pase de la primera respuesta en ese intervalo. Para aceptar cierres con pases ya vencidos, conservar la llave pública anterior en `anteriores` durante los 30 días siguientes al último pase que firmó. La publicación no incluye ninguna privada.

## Almacenes y renovación

`crearAlmacenMemoria()` (en `src/almacen.ts`) es para pruebas o una sola instancia sin persistencia. `crearAlmacenSQLite(conexion)` (en `src/sqlite.ts`) usa una conexión síncrona inyectada: `node:sqlite` (`DatabaseSync`, Node 22.5+ según flags del runtime) o un driver compatible como `better-sqlite3` instalado por el proyecto en Node 20. La librería no importa módulos Node ni instala un driver. El adaptador activa claves foráneas y fija un tiempo de espera de escritura de 5 segundos; no se debe usar desde otra transacción ni cambiar esos ajustes durante su uso. La conexión pertenece al llamador, que la cierra al apagar la aplicación.

```js
import { DatabaseSync } from 'node:sqlite';
import { crearAlmacenSQLite } from './dist/sqlite.js';

const conexion = new DatabaseSync('sesiones.sqlite');
const almacen = crearAlmacenSQLite(conexion);
// Compartir el archivo entre conexiones del mismo servicio; crearSesiones({ almacen, ...config }).
// Después de detener los pedidos: conexion.close().
```

En Workers, usar un `AlmacenSesion` propio. Por ejemplo, un Durable Object puede ser dueño de cada conjunto de datos, aplicar unicidad en SQL y ejecutar cada transición en `transactionSync`. No trasladar `BEGIN IMMEDIATE` al API de Durable Objects ni dividir una transición en varios pedidos a D1. La interfaz admite operaciones síncronas o promesas, pero cada método debe ser atómico entre instancias que comparten estado. `guardarPersona` resuelve la unicidad de la huella de `sub`; `crearFamilia` inserta la primera huella solo si aún existe la persona; `rotar(huella, sucesora, reloj, kid)` consulta y modifica la huella y su familia como una sola operación. Debe llamar a `reloj()` dentro de esa operación, una vez obtenida la exclusividad; si el almacén vive en otro proceso, el reloj equivalente debe leerse allí, no enviar una hora calculada antes de la transacción. En un giro nuevo, la misma lectura determina el vencimiento de la renovación, el inicio de la gracia y la emisión del pase; un reintento conserva la emisión original. `cerrar`, `confirmarCierre` y `borrarPersona` también deben serializarse con el giro, de modo que nunca se reactive una familia cerrada o borrada. No hay trabajo criptográfico ni esperas asíncronas dentro de la transacción SQL.

El almacén debe implementar `confirmarCierre(objetivo, reloj)`: por `{huella}` busca la familia de una huella conocida, incluso retirada; por `{familia, usuario, hasta}` busca esa familia y exige el usuario firmado y `ahora < hasta`. En ambos casos, dentro de la misma operación comprueba `ahora < vence` con `reloj()` bajo exclusividad, revoca y devuelve el identificador de la fila, aun si ya estaba revocada. Devuelve `null` sin mutar si no hay una fila elegible. `cerrar` no reemplaza esta operación. El servicio verifica la firma y los campos antes de llamar al almacén y fija `hasta = iat * 1000 + 30 días`, sin afectar la renovación ni permitir autenticación con pases vencidos.

Para recuperar una entrada en ventana, se autentican la familia y el desafío consumido con HMAC-SHA-256 sobre `claveRenovacion`, en un dominio distinto al de la rotación. El vínculo se emite solo al abrir la familia. Tras verificarlo, `recuperar(huella, familia, reloj, kid)` comprueba en una sola operación atómica que la huella pertenece a esa familia, antes de aplicar cualquier regla que pueda revocarla. Si no coincide, devuelve `ingreso-no-confirmado` sin mutar. Usa el mismo reloj bajo exclusividad, la misma vigencia, la misma gracia y la misma revocación por reutilización que `rotar`. Para una huella activa devuelve los datos para firmar un pase sin retirar la huella ni extender el plazo; para una retirada dentro de la gracia devuelve los datos del giro original. No hay cambios de esquema ni un nuevo secreto que guardar.

La primera credencial de renovación tiene 256 bits al azar; la siguiente se deriva de la anterior con HMAC-SHA-256 y un dominio separado. El almacén recibe las huellas SHA-256 y los datos para reconstruir el pase (identidad, familia, `extra`, `kid` e instante del giro), nunca una credencial de renovación ni un pase firmado. Un giro inicia un nuevo plazo de 30 días. Un reintento del secreto retirado antes de los 10 segundos devuelve exactamente la respuesta original del giro sin extender el plazo, aun si hubo otro giro durante la gracia. A partir de los 10 segundos, repetir una huella retirada revoca toda la familia. Se pueden conservar varias familias por persona, sin que revocar una afecte las otras.

Programar `almacen.depurar(reloj())` para eliminar físicamente familias vencidas y sus huellas. No quitar antes las huellas retiradas: detectan reutilización hasta que vence la familia. Cerrar o borrar bloquea renovaciones, pero **no invalida offline** un pase ya emitido: sigue verificando hasta su vencimiento.
