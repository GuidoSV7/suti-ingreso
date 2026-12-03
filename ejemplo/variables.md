# Variables del ejemplo

## Contenedor detrás del proxy HTTPS

Usá un archivo fuera del repositorio con los valores públicos de configuración y pasalo a Compose con `--env-file`. Ejemplo de formato (reemplazá ambos valores; no son valores de producción):

```dotenv
GOOGLE_CLIENT_ID=REEMPLAZAR.apps.googleusercontent.com
SUTI_ORIGEN=https://ingreso.example
```

| Variable | Valor |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Obligatoria. ID **público** del cliente web de Google, sin secreto de cliente. |
| `SUTI_ORIGEN` | Obligatoria. Origen público HTTPS, sin ruta ni barra final. Debe ser el mismo para la página y la API. |
| `SUTI_PUERTO` | Opcional. Puerto HTTP de loopback del mismo host; por defecto `8080`. El proxy debe apuntar al mismo puerto. |
| `SUTI_MODO` | Opcional. `ventana` o `redireccion`. Para la selección automática, omitila; no la dejes vacía. |
| `SUTI_DETRAS_DE_PROXY` | El compose fija `1`; no hace falta incluirla en el archivo. Solo se confía en el último valor de `X-Forwarded-For`, que debe escribir el [único proxy confiable](README.md#proxy-https-en-el-mismo-host). |

El contenedor no necesita secretos montados. Genera las llaves de sesión en memoria al iniciar, no guarda el correo y pierde las cuentas de ejemplo y las sesiones al reiniciar. No agregues secretos ni como variables, argumentos de build o archivos de la imagen. El certificado y la clave privada TLS son del **proxy**: mantenelos fuera del repo y, si el proxy corre en un contenedor, montalos solo allí como secretos o archivos de solo lectura.

## TLS directo fuera de Compose

En el [arranque manual](README.md#2-compilar-y-arrancar) con TLS en Node, no definas `SUTI_DETRAS_DE_PROXY`. Configurá `SUTI_TLS_CERT` y `SUTI_TLS_KEY` con rutas a la cadena completa y la clave privada en archivos fuera del repo, con lectura limitada al proceso que los necesita. En ese modo `SUTI_PUERTO` vale `8443` por defecto. El compose no pasa ni monta esos archivos.
