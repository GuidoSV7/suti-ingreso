# suti-ingreso

`@suti/ingreso` conecta el botón oficial de Google con una sesión propia. Corre en Node 20 o posterior y Cloudflare Workers. Usa Web Crypto y no depende de Google para verificar cada pedido de una sesión ya abierta.

## Probá el ejemplo

1. Instalá las dependencias de desarrollo con `npm ci`.
2. Para correr sin un cliente de Google, ejecutá `npm test`. La suite firma sus propios comprobantes y sirve sus propias llaves; no llama a Google.
3. Para usar el botón real, seguí [la configuración HTTPS y del cliente web](ejemplo/README.md). Registrá el origen del ejemplo y la URL exacta de vuelta, terminada en `/ingreso/redireccion`.

## Montá la biblioteca

- **Servidor:** importá `crearServidorIngreso` de `@suti/ingreso/servidor`. Pasale `google: { cliente }`, `sesion` con el almacén y las llaves, `origenes` y `paginaRedireccion`. Devuelve `atender(request)` y `sesiones`. Montá el manejador bajo `/ingreso` (o tu `prefijo`) y en `/.well-known/jwks.json`. Mantené una instancia por configuración, no una por pedido. Ver [rutas y cookies](docs/rutas.md) y [almacenes y llaves](docs/sesion.md).
- **Navegador:** importá `crearIngreso` de `@suti/ingreso/navegador`. El pase queda en memoria; el secreto de renovación solo viaja en una cookie `HttpOnly`. Ver [botón, avisos y autorización](docs/navegador.md).
- **Otros servidores:** descargá el JWKS de una fuente de confianza; `await crearVerificadorPases(jwks)` prepara un verificador offline. Refrescá la instantánea antes de rotar la llave. Cerrar bloquea renovaciones, pero un pase ya emitido puede seguir comprobándose offline hasta su vencimiento de 15 minutos.

Para producción, generá y guardá las claves de la sesión fuera del almacén, usá HTTPS y elegí un almacén persistente. El correo no se guarda salvo que habilites su cifrado. Las réplicas necesitan un almacén de desafíos compartido y atómico. El ejemplo en memoria pierde sesiones al reiniciar; no es una configuración de producción.

## Paquete y pruebas

El paquete ESM es `@suti/ingreso`. Mientras no exista una versión del paquete en el registro propio, instalalo desde una etiqueta que exista en GitHub: `npm install github:GuidoSV7/suti-ingreso#<etiqueta>`. No se necesita instalar TypeScript como dependencia de ejecución.

- `npm test`: comprobantes firmados, sesión, SQLite (en Node con `node:sqlite`), rutas y navegador con APIs simuladas. La carga simula 150 personas en cinco minutos desde la misma conexión, mezcladas con comprobantes inválidos.
- `npm exec --yes --package=workerd -- npm run test:worker`: verificación local del runtime de Workers, sin desplegar ni llamar a Google.

La matriz con Google real en Chrome de escritorio, Chrome de Android y Safari de iPhone queda pendiente hasta crear el cliente web. Los requisitos están en [`odd/tasks/suti-ingreso.md`](odd/tasks/suti-ingreso.md). Para el verificador se consultó, sin copiar código, [el PR de referencia de Tinkazo](https://github.com/nema1502/tinkazo/pull/302).

Licencia [MIT](LICENSE).
