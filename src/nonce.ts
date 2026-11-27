export type ModoIngreso = 'ventana' | 'redireccion';

export interface DesafioNonce {
  readonly modo: ModoIngreso;
  readonly vinculo: string;
  readonly vence: number;
}

export interface AlmacenNonces {
  /** Inserta sin sobrescribir. Un almacén compartido aplica el cupo por conexión en la misma operación. */
  guardar(nonce: string, desafio: DesafioNonce, ahora: number, conexion?: string): boolean | Promise<boolean>;
  /** Compara y borra en una sola operación. Un rechazo no borra un desafío vigente. */
  consumir(nonce: string, modo: ModoIngreso, vinculo: string, ahora: number): boolean | Promise<boolean>;
}

export function crearAlmacenNoncesMemoria(capacidad = 16_384): AlmacenNonces {
  if (!Number.isSafeInteger(capacidad) || capacidad < 1) throw new RangeError('Capacidad de nonces inválida');
  const desafios = new Map<string, DesafioNonce & { conexion?: string }>();
  const porConexion = new Map<string, number>();
  function borrar(nonce: string, conexion?: string) {
    desafios.delete(nonce);
    if (conexion === undefined) return;
    const restantes = (porConexion.get(conexion) ?? 0) - 1;
    if (restantes > 0) porConexion.set(conexion, restantes);
    else porConexion.delete(conexion);
  }
  let proximoVencimiento = Infinity;
  return {
    guardar(nonce, desafio, ahora, conexion) {
      if (ahora >= proximoVencimiento) {
        proximoVencimiento = Infinity;
        for (const [clave, pendiente] of desafios) {
          if (ahora >= pendiente.vence) borrar(clave, pendiente.conexion);
          else proximoVencimiento = Math.min(proximoVencimiento, pendiente.vence);
        }
      }
      if (desafios.size >= capacidad || desafios.has(nonce) || ahora >= desafio.vence) return false;
      if (conexion) {
        const pendientes = porConexion.get(conexion) ?? 0;
        if (pendientes >= 512) return false;
        porConexion.set(conexion, pendientes + 1);
      }
      desafios.set(nonce, { ...desafio, conexion: conexion || undefined });
      proximoVencimiento = Math.min(proximoVencimiento, desafio.vence);
      return true;
    },
    consumir(nonce, modo, vinculo, ahora) {
      const desafio = desafios.get(nonce);
      if (!desafio) return false;
      if (ahora >= desafio.vence) {
        borrar(nonce, desafio.conexion);
        return false;
      }
      if (desafio.modo !== modo || desafio.vinculo !== vinculo) return false;
      borrar(nonce, desafio.conexion);
      return true;
    },
  };
}
