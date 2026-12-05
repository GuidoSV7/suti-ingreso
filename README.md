# suti-ingreso

`@suti/ingreso` conecta el botón oficial de Google con una sesión propia. Corre en Node 20 o posterior y Cloudflare Workers. Usa Web Crypto y no depende de Google para verificar cada pedido de una sesión ya abierta.

## Probá el ejemplo

1. Instalá las dependencias de desarrollo con `npm ci`.
2. Para correr sin un cliente de Google, ejecutá `npm test`. La suite firma sus propios comprobantes y sirve sus propias llaves; no llama a Google.
3. Para usar el botón real, seguí [la configuración HTTPS y del cliente web](ejemplo/README.md). Registrá el origen del ejemplo y la URL exacta de vuelta, terminada en `/ingreso/redireccion`.

## Montá la biblioteca

- **Servidor:** importá `crearServidorIngreso` de `@suti/ingreso/servidor`. Pasale `google: { cliente }`, `sesion` con el almacén y las llaves, `origenes`, `paginaRedireccion` y `claveConexion`. `claveConexion` es obligatoria al construirse: una función que clasifica cada pedido a partir de metadatos confiables del anfitrión, o uno de los resolvedores listos (`claveConexionCloudflare` o `crearClaveConexionXForwardedFor(n)`), según el despliegue. Solo `claveConexion: false` desactiva los cupos por conexión y vale únicamente para pruebas o desarrollo local, nunca en producción. Devuelve `atender(request)` y `sesiones`. Montá el manejador bajo `/ingreso` (o tu `prefijo`) y en `/.well-known/jwks.json`. Mantené una instancia por configuración, no una por pedido. Ver [rutas y cookies](docs/rutas.md) y [almacenes y llaves](docs/sesion.md).
- **Navegador:** importá `crearIngreso` de `@suti/ingreso/navegador`. El pase queda en memoria; el secreto de renovación solo viaja en una cookie `HttpOnly`. Ver [botón, avisos y autorización](docs/navegador.md).
- **Otros servidores:** importá `crearVerificadorPases` de `@suti/ingreso/servidor`. Descargá el JWKS de una fuente de confianza; `await crearVerificadorPases(jwks)` prepara un verificador offline. Refrescá la instantánea antes de rotar la llave. Cerrar bloquea renovaciones, pero un pase ya emitido puede seguir comprobándose offline hasta su vencimiento de 15 minutos.

La raíz `@suti/ingreso` ofrece la misma API que `@suti/ingreso/servidor`, incluidos `crearAlmacenMemoria`, `crearAlmacenSQLite`, `claveConexionCloudflare` y `crearClaveConexionXForwardedFor`. Para producción, guardá las claves de la sesión fuera del almacén, usá HTTPS y elegí un almacén persistente. Las réplicas necesitan un almacén de desafíos compartido y atómico. El ejemplo en memoria pierde sesiones al reiniciar; no es una configuración de producción.

### Datos del ingreso y forma del pase

En `sesion.extra`, podés configurar `extra(usuario, { correoVerificado })` para devolver un objeto JSON, incluso de forma asíncrona. `usuario` es el identificador interno. `correoVerificado` solo es `true` si Google firmó `email_verified: true`; la función nunca recibe el correo. El objeto se fija al ingresar y no se vuelve a calcular al renovar. Por ejemplo:

```ts
import type { ConfigSesion } from '@suti/ingreso/servidor';

const extra: ConfigSesion['extra'] = (_usuario, { correoVerificado }) => ({ correoVerificado });
// Pasá extra en la opción sesion de crearServidorIngreso.
```

El pase es un JWT compacto Ed25519. La cabecera contiene `alg: "EdDSA"`, `kid` y `typ: "JWT"`; el cuerpo contiene `sub` (identificador interno), `via`, `iat`, `exp` (segundos Unix), `familia` y `extra`. Si no configuraste `extra` o la función devuelve `undefined`, el JWT no lleva ese campo; un objeto vacío explícito sí se incluye. Al verificar un pase sin `extra`, `crearVerificadorPases` y `sesiones.verificar` devuelven `extra: {}`. El contenido del JWT no es privado: no agregues el correo al pase. Cambiar esta forma requiere subir la versión menor en la serie 0.x y anotarlo en `CHANGELOG.md`.

El correo solo se guarda cifrado si configurás `sesion.claveCorreo`. En ese caso, `sesiones.correoDe(usuario)` devuelve el correo descifrado o `null` si no hay uno que se pueda descifrar. Sin clave, el método no existe. No hay una ruta HTTP ni se escribe el correo en el registro; reservá esta función para operaciones autorizadas en el servidor, como una exportación de administrador. Si usás un almacén propio con `claveCorreo`, este debe implementar `leerCorreo(usuario)` para devolver `{ huellaSub, correoCifrado }` o `null`.

### Depurar el almacén

La librería no programa la depuración en segundo plano. En el anfitrión, llamá a `almacen.depurar(reloj())` una vez por hora con el mismo reloj de sesión (milisegundos Unix). Quita las familias vencidas y sus huellas, no las personas. Si usás un temporizador, cancelalo al apagar el servidor, como hace el ejemplo.

## Paquete y pruebas

El paquete ESM es `@suti/ingreso`. Mientras no exista una versión del paquete en el registro propio, instalalo desde una etiqueta que exista en GitHub: `npm install github:GuidoSV7/suti-ingreso#<etiqueta>`. No se necesita instalar TypeScript como dependencia de ejecución.

- `npm test`: comprobantes firmados, sesión, SQLite (en Node con `node:sqlite`), rutas y navegador con APIs simuladas. La carga simula 150 personas en cinco minutos desde la misma conexión, mezcladas con comprobantes inválidos.
- `npm exec --yes --package=workerd -- npm run test:worker`: verificación local del runtime de Workers, sin desplegar ni llamar a Google.

La matriz con Google real en Chrome de escritorio, Chrome de Android y Safari de iPhone queda pendiente hasta crear el cliente web. Los requisitos están en [`odd/tasks/suti-ingreso.md`](odd/tasks/suti-ingreso.md). Para el verificador se consultó, sin copiar código, [el PR de referencia de Tinkazo](https://github.com/nema1502/tinkazo/pull/302).

Licencia [MIT](LICENSE).
