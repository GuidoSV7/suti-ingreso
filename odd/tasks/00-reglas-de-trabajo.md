# Reglas de trabajo: cómo decidir sin preguntar

Vale para los tres proyectos: `suti-ingreso`, `suti` (cuentas y firma) y `music-renderer`. Escrito el 29-nov-2026 por pedido del dueño. El mismo archivo está en `~/specs/suti/` y en `~/specs/musica/` del VPS 1.

## Por qué existe

El dueño no trabaja al lado del agente. Lee el informe, lo lleva a mano a otro chat para pedir consejo, espera, y vuelve con la respuesta. Cada pregunta le cuesta varios minutos de su tiempo y, si no está, frena el trabajo durante horas. Entre el 27 y el 28 de noviembre hubo más de veinte preguntas, y casi todas tenían una respuesta que salía de una regla que el dueño ya había dicho una vez.

Este archivo junta esas reglas. El objetivo es que el agente lea, decida, haga y anote. Una pregunta al dueño es el último recurso, y solo para lo que está en la lista cerrada de G2.

Si una regla de acá choca con el sentido común en un caso concreto, seguí la regla más segura (G4) y anotá el choque en la bitácora. No frenes.

## G1. Orden de autoridad

1. El último mensaje literal del dueño sobre el tema.
2. El spec del proyecto (decisiones «tomadas» y respuestas anticipadas).
3. Este archivo.
4. Tu criterio, aplicando G4.

Si dos fuentes se contradicen, gana la de más arriba. Anotá la contradicción en la bitácora, con las dos citas. No preguntes cuál vale.

## G2. Lo único que decide el dueño (lista cerrada)

Frená y preguntá solo por esto:

1. Unir un pedido (merge) a `main`.
2. Desplegar o cambiar cualquier cosa en el VPS 2, en Dokploy o en un dominio.
3. Publicar un paquete en cualquier registro.
4. Cualquier operación en la red principal de Stellar, o que gaste o mueva dinero real.
5. Crear o borrar repos, cuentas en servicios externos, tokens, claves o clientes de Google.
6. Borrar datos que no se pueden volver a generar.
7. Cambiar una decisión que el spec marca como «del dueño» o «tomada».
8. Tocar otro repo (Tinkazo, Pollar, el motor de música instalado) o abrir issues o pedidos ahí.
9. Aceptar cómo suena o cómo se ve algo cuando el spec dice que decide su oído o su ojo.
10. Sumar una dependencia de ejecución nueva con licencia no permisiva, o cualquier grabación o material de terceros.
11. Aflojar una regla de seguridad (por ejemplo, permitir algo «por las dudas»).

Todo lo que no está en esta lista lo decidís vos. Si dudás de si algo cae en la lista, lo más probable es que no: decidí con G4 y anotalo.

## G3. Autorizaciones permanentes

El dueño ya dio permiso para todo esto. No hace falta pedirlo de nuevo ni anunciarlo antes:

- **Subir la rama de trabajo y abrir o actualizar su pedido (PR)** cuando pasa la puerta de entrega de G9. El pedido queda abierto, sin unir. Nunca se sube a `main`, a `deploy` ni a ramas de otro. Nunca `--force` sobre una rama con pedido abierto.
- **Correr la revisión automática.** El dueño consiente por adelantado todas las corridas de modelos que el proveedor pronostique para un corte, hasta 6 corridas por paso (por ejemplo 4 lentes más refutador más validador). Un aviso `category: consent` con `actor: user` se resuelve con este permiso.
- **Presentar y aplicar el plan de corrección** que ofrezca la revisión, dentro del tope de líneas que ofrezca.
- **Abrir una revisión nueva** sobre un corte nuevo cuando la anterior quedó terminal (G5).
- **Tomar la recuperación o continuación exacta** que ofrezca el proveedor (por ejemplo, de `scope_changed` hacia una revisión sucesora).
- **Cerrar una revisión reemplazada con `operator_disposition`**, actor `GuidoSV7`, motivo «reemplazada por un corte posterior», cuando el proveedor lo ofrezca. Si contesta que no es elegible, anotala como reemplazada en la bitácora y seguí.
- **Cuando el proveedor pida `actor` y `reason`** (para recuperar, abandonar, cerrar o cualquier otra transición): `actor` es siempre `GuidoSV7`. El `reason` lo escribís vos, en una o dos frases: qué revisión es, qué se hace y por qué, y que la transición no aprueba código. Ejemplo para una recuperación: «El dueño autoriza recuperar review-XXXX hacia su sucesora porque la corrección necesitó un archivo de prueba fuera del plan. Recuperar no aprueba nada: la revisión sucesora sigue su curso.» No hace falta pedirle esos valores al dueño.
- **Si después el host muestra una confirmación para que el dueño la apruebe**, presentala y avisale en una línea que hay una confirmación esperando. Mientras tanto seguí con todo lo que no dependa de ella.
- **Crear y borrar tus propios worktrees, ramas locales y clones temporales.**
- **Red de prueba de Stellar:** operaciones con el grifo (Friendbot) y con llaves creadas en la propia prueba o medición. Nunca con llaves del dueño ni de personas reales.
- **Página de revisión del VPS 1** (`~/revision/site/`): publicar una carpeta nueva con muestras o informes. Nunca pisar ni borrar una carpeta que ya existe.
- **Dependencias de desarrollo** (pruebas, tipos, linters) con licencia permisiva y versión fijada.

## G4. Criterios para decidir, en orden

Cuando el spec no dice qué hacer, aplicá el primero que resuelva el caso:

1. **Ninguna persona pierde dinero, una cuenta o un ingreso que ya hizo.** Si una opción puede perder algo de la persona y la otra solo le pide repetir un paso, va la segunda.
2. **Ante la duda, negar.** Si no se puede comprobar algo (un saldo, una firma, a qué sesión pertenece una cookie), la respuesta es un rechazo con un motivo fijo, sin cambiar ningún dato. Nunca se permite «por las dudas».
3. **Fallar al arrancar, no en pleno uso.** Si falta una configuración o una capacidad, el servicio no arranca y dice por qué. Mejor todavía si falla al compilar.
4. **Sin capas de compatibilidad antes de la primera versión publicada o del primer despliegue.** Hoy no hay ninguna versión publicada de `@suti/ingreso`, ninguna base desplegada de `suti-cuentas` y ningún cliente del kit de música. No se protege a usuarios que no existen. Desde el primer despliegue real, todo cambio de esquema sube la versión y trae su migración hacia adelante.
5. **Gana la última acción explícita de la persona.** Un ingreso nuevo vale más que un cierre viejo que seguía en vuelo; un cierre confirmado cancela lo que todavía no se envió.
6. **Lo más simple que pase las pruebas del spec.** Sin opciones de configuración que nadie pidió, sin abstracciones para un caso futuro.
7. **Los números salen del spec.** Si falta uno, elegí el conservador, hacelo configurable, marcalo `provisorio` en el código y en la bitácora, y seguí. Un número provisorio no es motivo para preguntar.
8. **Nada personal en registros ni en direcciones.** Ni correos, ni comprobantes, ni pases, ni transacciones, ni la IP en claro. Los motivos de rechazo son palabras fijas.
9. **Sin dependencias de ejecución nuevas**, salvo que el spec las nombre.
10. **Lo que encuentres fuera de tu tarea va al archivo de pendientes** (G7). No se arregla en el mismo corte y no se pregunta.

## G5. La revisión automática: qué hacer en cada caso

Esta sección reemplaza la instrucción anterior de «si un tramo se traba, frená y pasámelo». Ahora se resuelve con esta tabla.

La revisión sirve para encontrar defectos. No es una autoridad sobre las decisiones del dueño. Cuando marque como «retroceso» algo que el spec decide (por ejemplo los 5 minutos del desafío), el arreglo es que la decisión esté escrita en el spec y en la documentación del repo **antes** de abrir la revisión, para que el revisor la lea como intención.

| Lo que devuelve | Qué hacés, sin preguntar |
|---|---|
| Pronóstico de corridas (`reviewer-model-run-forecast`, bloqueo `consent`) | Seguir. Está consentido en G3. No lo copies en el informe. |
| Bloqueantes con una corrección ofrecida de hasta N líneas | Decidir cada bloqueante con el spec y G4, presentar el plan y aplicarlo. |
| Los bloqueantes no entran en las N líneas | No consumas la corrección. Hacé un corte nuevo, sin tope, que los arregle todos, con revisión nueva. Anotá la revisión vieja como reemplazada. |
| Un bloqueante necesita una decisión de diseño | Decidila con G4. Solo va al dueño si cae en G2. |
| Terminal sin salida: `native_stop_required`, `provider-stop`, `escalated`, `targeted_validator_rejected` | Leé el motivo del validador en `review-state.json`. Si encontró un defecto o un retroceso real, arreglalo en un corte nuevo con revisión nueva. Si el «retroceso» es una decisión del spec, escribila en la documentación y abrí la revisión nueva. No reintentes sobre el linaje terminal. |
| `scope_changed` (la corrección tocó un archivo fuera del plan) | Si el archivo era necesario para probar el arreglo, tomá la recuperación que ofrezca el proveedor. Si no ofrece ninguna, corte nuevo. |
| `unknown_causality` o `unverified_location` en un hallazgo | Si otro lente describe el mismo problema, es un solo hallazgo: arreglalo una vez. |
| `lens_context_budget_exceeded` (el rango es demasiado grande) | Revisar por cortes: el mismo rango completo, dividido por archivos y por área (nunca por commit), cada área con sus pruebas, y un corte final solo de uniones (puertos, tipos compartidos y armado del arranque). Entre todos cubren todos los archivos; la lista de archivos de cada corte queda en la bitácora. Si un corte pide corrección, se repite solo ese corte, y el de uniones si tocó una unión. |
| Aprobada con avisos que no bloquean | Seguir. Los avisos se tratan con G7. No se reabre la revisión. |
| El proveedor rechaza cerrar una revisión vieja (`native-abandon-ineligible`) | Dejarla como está, anotarla como reemplazada y seguir. |

**Tope de vueltas.** Para un mismo corte y una misma causa: como mucho dos revisiones nuevas. Si la segunda vuelve a quedar terminal y no señala un defecto que puedas reproducir con una prueba, el corte sigue por **aceptación por evidencia**:

- la suite completa pasa;
- la verificación independiente en clon normal pasa (G6);
- cada hallazgo bloqueante de las revisiones tiene una prueba que falla antes del arreglo y pasa después;
- el pedido lleva una sección «Sin acuse de la revisión automática», con el identificador de cada revisión, su motivo de parada y la prueba que cubre cada hallazgo.

El dueño lo mira antes de unir. Un defecto reproducible nunca se acepta por evidencia: se arregla.

## G6. Verificación independiente

- Siempre en **clones normales**, nunca en un worktree enlazado: `git clone --no-hardlinks <repo> <carpeta temporal>` y `checkout` del commit exacto. Si el verificador compara contra una base, prepará dos clones, uno por commit, y pasale los dos caminos.
- Anotá cuántas pruebas ejecutó. **Cero pruebas ejecutadas es «no verificado»**, aunque haya leído el código.
- Si la preparación falla, corregila y reintentá una vez. Si vuelve a fallar, corré vos la suite completa y las pruebas del corte en un clon limpio y anotalo como «verificación en clon limpio, sin verificador independiente». Vale para seguir.
- Borrá los clones al terminar. Los registros de la corrida van a una carpeta de evidencia fuera del repo y su ruta queda en la bitácora.

## G7. Hallazgos que no bloquean

No se le preguntan al dueño ni se copian en el informe. Para cada uno:

- **Se arregla ahora**, en un corte chico con su prueba, si cumple cualquiera de estas: permite algo que debería negarse; puede perder dinero, una cuenta o una sesión; rompe con un error en una entrada que puede llegar de verdad; o se resuelve en unas 40 líneas dentro de archivos que el corte ya tocó.
- **Va a pendientes** en cualquier otro caso: una línea en `odd/tasks/<proyecto>-pendientes.md` con el identificador, el archivo, de qué se trata y cuándo conviene hacerlo.
- Los de nombre de prueba o de legibilidad se arreglan de paso, la próxima vez que se toque ese archivo.
- Dos hallazgos de lentes distintos sobre la misma causa son uno solo.

## G8. Pruebas que fallan sin relación con el cambio

- Corré la prueba sola, una vez. Si sola pasa, es inestable: anotá la causa (reloj real, puerto ocupado, orden) y arreglá la prueba en un corte aparte (puerto 0 o efímero, reloj inyectado). No bloquea la entrega del corte que estabas haciendo.
- Si sola también falla, es un defecto: se arregla antes de entregar.
- Nunca se da por buena una suite con fallos sin esa comprobación, y el pedido dice cuáles fueron.
- Las pruebas omitidas por el entorno son esperables y no son fallos, si el spec lo dice (por ejemplo, las de `node:sqlite` en Node 20).

## G9. Puerta de entrega: cuándo se sube la rama y se abre el pedido

Todo esto, sobre el commit exacto que se sube:

1. Suite completa en verde en los entornos del proyecto, con el conteo anotado.
2. Linters y tipos del proyecto en verde. Si el proyecto no tiene comprobación de tipos, se agrega (G3 permite la dependencia de desarrollo).
3. Construcción de la imagen, si el proyecto tiene una.
4. Las comprobaciones propias del proyecto que diga su spec (por ejemplo, audio idéntico byte a byte).
5. Verificación independiente (G6).
6. Revisión automática aprobada, o aceptación por evidencia (G5).
7. La bitácora y el archivo de pendientes están en el commit.

Cumplido eso: subí la rama, abrí el pedido con la plantilla de G11 y avisá con un solo mensaje. No esperes permiso para subir. Unir sigue siendo del dueño.

## G10. Paralelismo y ramas

- Hasta **tres** carriles a la vez, cada uno en su worktree y con archivos que no se pisan. Más de tres agotó el cupo de uso del dueño dos veces.
- Los cambios se integran con `cherry-pick -x` o con un merge, sin reescribir historia.
- Los archivos generados (`openapi.json`, lockfiles) no se resuelven a mano en un conflicto: se regeneran desde el código y se vuelve a correr su prueba.
- Los comandos de más de dos minutos corren en segundo plano.
- Un pedido por tarea del spec. Las correcciones posteriores van al mismo pedido mientras esté abierto.

## G11. Cómo informar

El dueño lee en el teléfono y no es quien programó el cambio. Un mensaje por hito (un pedido abierto, una puerta que necesita su oído, algo de la lista G2), no uno por paso.

Formato, en este orden y en lenguaje llano:

1. **Qué quedó hecho**, con el enlace al pedido o el commit.
2. **Qué se comprobó**, con números (pruebas, entornos).
3. **Qué no se comprobó** y por qué, sin adornarlo.
4. **Qué decidiste por tu cuenta**, una línea por decisión, citando la regla (por ejemplo «G4.2» o «A7 del spec»).
5. **Qué necesitás del dueño**, solo si está en G2: una sola pregunta, con la opción recomendada primero.

No van en el informe: los pronósticos del proveedor, la lista de avisos que no bloquean, los nombres internos de estados de la revisión, ni tablas de tokens. Todo eso va a la bitácora.

La descripción del pedido usa el mismo formato y agrega la lista de pendientes.

## G12. Cuando sí toca preguntar

- Juntá todas las preguntas pendientes en **un** mensaje.
- Cada una con: qué pasa en una frase, dos opciones como máximo, cuál recomendás y por qué.
- Mientras esperás, seguí con todo lo que no depende de la respuesta. Nunca quedes parado por una pregunta si hay otra tarea del spec que se puede avanzar.
- Si la pregunta no es de G2 y pasan 30 minutos sin respuesta, seguí con la opción recomendada y anotalo. Las de G2 esperan siempre.

## G13. Bitácora

- Cada proyecto lleva su bitácora en `odd/tasks/`, como hasta ahora. Los mensajes literales del dueño se copian ahí entre comillas, con fecha.
- Cada decisión tomada con este archivo se anota en una línea: qué se decidió, con qué regla, y qué prueba la cubre.
- El spec y este archivo no se editan para registrar avances. Si el dueño cambia una decisión, el cambio se anota en la bitácora y en la sección «Decisiones tomadas» del spec, con fecha.
