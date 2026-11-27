const UMBRAL = 10;
const VENTANA_MS = 60_000;
const MAX_CONEXIONES = 4_096;

/** Devuelve los segundos de Retry-After solo para un rechazo por encima del umbral. */
export function crearLimiteInvalidos() {
  const conexiones = new Map<string, { total: number; vence: number }>();
  return (clave: string | undefined, ahora: number): number | undefined => {
    if (!clave || clave.length > 256) return;
    let cuenta = conexiones.get(clave);
    if (!cuenta || ahora >= cuenta.vence) {
      conexiones.delete(clave);
      if (conexiones.size >= MAX_CONEXIONES) {
        const masAntigua = conexiones.keys().next();
        if (!masAntigua.done) conexiones.delete(masAntigua.value);
      }
      cuenta = { total: 0, vence: ahora + VENTANA_MS };
      conexiones.set(clave, cuenta);
    }
    if (cuenta.total >= UMBRAL) return Math.max(1, Math.ceil((cuenta.vence - ahora) / 1_000));
    cuenta.total++;
  };
}
