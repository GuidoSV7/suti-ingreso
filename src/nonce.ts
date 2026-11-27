export type ModoIngreso = 'ventana' | 'redireccion';

export interface DesafioNonce {
  readonly modo: ModoIngreso;
  readonly vinculo: string;
  readonly vence: number;
}

export interface AlmacenNonces {
  /** Inserta sin sobrescribir, aun con pedidos concurrentes. */
  guardar(nonce: string, desafio: DesafioNonce, ahora: number): boolean | Promise<boolean>;
  /** Compara y borra en una sola operación. Un rechazo no borra un desafío vigente. */
  consumir(nonce: string, modo: ModoIngreso, vinculo: string, ahora: number): boolean | Promise<boolean>;
}

export function crearAlmacenNoncesMemoria(capacidad = 4_096): AlmacenNonces {
  if (!Number.isSafeInteger(capacidad) || capacidad < 1) throw new RangeError('Capacidad de nonces inválida');
  const desafios = new Map<string, DesafioNonce>();
  let proximoVencimiento = Infinity;
  return {
    guardar(nonce, desafio, ahora) {
      if (ahora >= proximoVencimiento) {
        proximoVencimiento = Infinity;
        for (const [clave, pendiente] of desafios) {
          if (ahora >= pendiente.vence) desafios.delete(clave);
          else proximoVencimiento = Math.min(proximoVencimiento, pendiente.vence);
        }
      }
      if (desafios.size >= capacidad || desafios.has(nonce) || ahora >= desafio.vence) return false;
      desafios.set(nonce, { ...desafio });
      proximoVencimiento = Math.min(proximoVencimiento, desafio.vence);
      return true;
    },
    consumir(nonce, modo, vinculo, ahora) {
      const desafio = desafios.get(nonce);
      if (!desafio) return false;
      if (ahora >= desafio.vence) {
        desafios.delete(nonce);
        return false;
      }
      if (desafio.modo !== modo || desafio.vinculo !== vinculo) return false;
      return desafios.delete(nonce);
    },
  };
}
