# Verificar un comprobante de Google

Importá `crearVerificadorGoogle` de `@suti/ingreso/servidor`. `crearVerificadorGoogle({ cliente, consumirNonce })` devuelve `validar(comprobante, contexto?)`.
Usá una instancia por cliente de Google para compartir la caché de llaves entre pedidos.
`cliente` es el identificador público del cliente web de Google; no hace falta un secreto de Google.

El servidor de ingreso emite un nonce al azar, lo liga al cliente que lo pidió y le da cinco minutos de vigencia. El verificador exige el nonce del comprobante y solo llama al consumidor después de comprobar la firma y los demás campos. El consumidor debe comprobar el vínculo y el vencimiento y gastar el nonce en una sola operación atómica. En una ruta HTTP, `contexto.consumirNonce` reemplaza al consumidor configurado y permite ligarlo al pedido actual. Si no existe, ya venció o ya se gastó, el consumidor devuelve `false`; si falla el almacén, debe lanzar o rechazar su promesa.

El resultado válido es `{ ok: true, persona: { sub, correoVerificado, correo? } }`. Identificá a la persona por `sub`, nunca por `correo`. `correoVerificado` es `true` solo si Google firmó `email_verified: true`, incluso si no envió el correo. La propiedad `correo` solo se entrega si, además, `email` es una cadena no vacía. `sesion.extra` solo recibe el identificador interno y el booleano, nunca el correo. El verificador no conserva ni registra el correo ni el comprobante. No los escribas en el registro de la aplicación.

En un rechazo, `validar` devuelve `{ ok: false, motivo }` sin lanzar:

| Motivo | Qué significa |
| --- | --- |
| `comprobante-invalido` | Formato inválido, falta el identificador de llave o se supera el límite del comprobante. |
| `algoritmo-invalido` | El algoritmo no es `RS256`. |
| `llave-desconocida` | La colección obtenida de Google no contiene su `kid`. |
| `firma-invalida` | La firma no corresponde al contenido y a la llave indicada. |
| `emisor-invalido`, `destinatario-invalido` | El emisor o el identificador de cliente no coinciden. |
| `vencimiento-invalido` | Falta el vencimiento numérico o se cumplieron 30 segundos desde que venció. |
| `sujeto-invalido`, `nonce-invalido` | Falta la identidad o no se pudo usar el nonce. |
| `google-no-disponible` | No se pudo confirmar la llave por una falla o por la pausa entre refrescos; corresponde a HTTP 503. |
| `verificacion-no-disponible` | Falló una dependencia local o el almacén de nonces no respondió en tres segundos; corresponde a HTTP 503. |

Ninguno de los dos fallos de disponibilidad debe descontar del límite de comprobantes inválidos. Los comprobantes de una llave vigente siguen verificándose aunque otros pedidos traigan llaves desconocidas o falle una descarga de llaves.

Las llaves se obtienen únicamente de `https://www.googleapis.com/oauth2/v3/certs`. El arranque no descarga nada: la descarga se difiere hasta el primer comprobante que necesita llaves, se comparte entre los pedidos concurrentes y la reutiliza la caché (medido: crear el servidor, atender el desafío y el primer ingreso suman una sola descarga, y renovar la sesión no agrega ninguna). La caché usa `max-age` menos `Age`. **Para este JWKS público, `no-store` y la ausencia de `max-age` se tratan como `max-age=60`**, descontando `Age`. Sin `no-store`, un `no-cache` explícito exige revalidar. Un `kid` nuevo aún puede disparar una descarga para cubrir la rotación. Una ausencia confirmada se recuerda por `kid` hasta 30 segundos sin prolongarla más allá de una colección vigente.

La primera descarga exitosa no gasta cupo. Después se admiten hasta cuatro refrescos sin la llave buscada por ventana de cinco segundos. Las consultas que comparten una descarga gastan a lo sumo un lugar. Agotar la cuota es reintentable: no se declara inválido el comprobante ni se bloquean las llaves vigentes. Cada descarga y cada espera compartida tienen un plazo de tres segundos. Si la descarga falla, puede reutilizar la última llave guardada hasta seis horas después de vencer y vuelve a intentar la descarga tras cinco segundos. El verificador limita el comprobante a 16 KiB y la colección a 64 KiB y 32 llaves.

Quedan como seguimiento los informativos `R1-001` (presión sobre el cupo compartido al arrancar), `R1-002` (límite general de descargas) y `R4-002` (un almacén remoto puede consumir el nonce después de que venza la espera). Ver el registro de S2 en [`odd/tasks/suti-ingreso.md`](../odd/tasks/suti-ingreso.md).

Para probar sin red, inyectá `fetch` y `ahora` (milisegundos). El fixture `test/falso-google.mjs` retorna `cliente`, `fetch`, `comprobante()` y `respuestaLlaves()`; permite variar los claims, las firmas y los encabezados de caché.
