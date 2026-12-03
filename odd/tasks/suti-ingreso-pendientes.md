# Pendientes de `suti-ingreso`

No modifican las decisiones sobre la 0.1.0. Los puntos operativos y las pruebas que faltan para la entrega se siguen en `suti-ingreso.md`.

| Origen | Archivo o área | Pendiente | Cuándo |
| --- | --- | --- | --- |
| Sesión `R4-002` | `src/sesion.ts`, almacenes | La renovación se guarda antes de firmar el pase; un fallo entre los dos pasos puede perder la respuesta. | Primero después de la 0.1.0. |
| Sesión `R1-001` | `src/sqlite.ts` | Acotar el crecimiento de huellas de familias activas. | Con `depurar`. |
| Sesión `R3-002` | `test/sqlite.test.mjs` | Trasladar el flag de SQLite al proceso hijo cuando Node lo requiera. | Al tocar esas pruebas. |
| Sesión `R4-003`, navegador `R3-002` | `src/sqlite.ts` | Una espera síncrona bajo contención puede bloquear el bucle de eventos. | Después de la 0.1.0. |
| Google `R1-001`, `R1-002` | `src/google.ts` | Medir la presión sobre el cupo de descargas al arrancar. | Después de la 0.1.0. |
| Google `R4-002` | `src/nonce.ts` | Un almacén remoto podría consumir el desafío después del plazo. | Al incorporar el primer almacén remoto. |
| Rutas `R4-002` | `docs/rutas.md` | Documentar el límite de admisión del anfitrión, separado del de la librería. | Hecho: «Límite de respuestas inválidas por conexión» en `docs/rutas.md` ya separa la responsabilidad del anfitrión (comprobado 2026-12-03). |
| `S43` | `test/sqlite.test.mjs` | Agregar una prueba de contención real del cierre entre dos conexiones. | Antes de la 0.1.0 si entra en un corte chico. |
| Registro spec `S8`/`S15` | Configuración de Verdaccio desplegada | El despliegue activo (`compose-override-...-registro-1`) usa la config por defecto: `@*/*` tiene `proxy: npmjs` (S8: nuestro grupo no debe proxyfear a npm) y `unpublish: $authenticated` (S15: no se debera borrar una versión publica). Corregir en el repo de config del registro y desplegar es del dueno (G2.2). | Despues de publicar la 0.1.0; no bloquea el lanzamiento. |
| `review-c59995430c8a2c75` `R2-003` | `src/navegador.ts` | Hacer observable el fallo al remontar el botón sin confundirlo con una cancelación esperada. | Al tocar el remontaje; no agregar una API de avisos no pedida en T17. |
| `review-ff54c16e6910c428` `R3-002` | `test/generar-llaves.test.mjs` | Verificar el lanzamiento de npm y los permisos en Windows, o explicitar una suite solo POSIX. | Al ampliar la matriz a Windows. |
| `review-e5df7428bc6ed359` `R2-002`, `R3-002` | `docs/sesion.md`, prueba del guion | Los avisos se emitieron sobre la versión inicial: la guía final cubre el temporal que deja una colisión y la prueba ordena las entradas. | Sin acción en este corte aprobado. |
| `review-eebc30d31d8c25a1` `R2-001`, `R2-002` | `docs/sesion.md`, `test/contrato-publico.test.mjs` | Aclarar que el correo no implica verificación y comparar la API pública sin exigir identidad del módulo. | Al tocar esos archivos. |
| `review-eebc30d31d8c25a1` `R4-001` | `src/pase.ts` | Si conviven builds previos, actualizar verificadores antes que emisores y no volver a un emisor que no entienda familias nuevas. | Antes de una actualización que mezcle builds. |
| `review-65b423eedf43d618` `R1-001` | `.dockerignore` | Limitar a archivos TypeScript la excepción de `src/`; no guardar archivos locales de configuración ni credenciales en ese árbol. | Antes de reutilizar la imagen con configuraciones locales. |
| `review-65b423eedf43d618` `R2-001`, `R3-001` | `test/ejemplo.test.mjs` | Dar al certificado efímero margen suficiente respecto del reloj real. | Al tocar la prueba TLS. |
| `review-65b423eedf43d618` `R2-002`, `R3-002` | `test/ejemplo-contenedor.test.mjs` | Distinguir arranque explícito y `CMD` por defecto; aclarar qué instalación de Compose necesita la prueba. | Al ampliar las comprobaciones de imagen. |
| `review-65b423eedf43d618` `R4-001` | `ejemplo/compose.yaml` | Definir un supervisor o una política de reinicio; el almacén en memoria no conserva sesiones al reiniciar. | Antes de usar el ejemplo como servicio permanente. |
