# suti-ingreso

Librería para entrar con Google y tener una sesión propia, sin depender de un proveedor de cuentas. Es la pieza pública de Suti.

- **Parte de servidor:** verifica el comprobante de Google, registra a la persona, emite una sesión propia y deja que otros servidores la comprueben solos.
- **Parte de navegador:** el botón oficial de Google y el manejo de la sesión.

Corre en Node 20 o más nuevo y en Cloudflare Workers. No sabe nada de Stellar.

## Estado

Sin código todavía. La tarea está en [`odd/tasks/suti-ingreso.md`](odd/tasks/suti-ingreso.md).

## Instalar

El paquete se llama `@suti/ingreso` y se publica en el registro propio de Suti. Mientras no haya versiones publicadas, se instala desde una etiqueta de este repo.

## Licencia

MIT. Ver [`LICENSE`](LICENSE).
