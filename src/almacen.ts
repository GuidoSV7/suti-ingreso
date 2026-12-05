export const PLAZO_RENOVACION_MS = 30 * 86_400_000;
export const GRACIA_RENOVACION_MS = 10_000;

type Pendiente<T> = T | Promise<T>;

export interface PersonaGuardada {
  usuario: string;
  huellaSub: string;
  correoCifrado?: string;
}

export type CorreoGuardado = Pick<PersonaGuardada, 'huellaSub'> & { correoCifrado: string };

/** Persona con correo guardado y su usuario; lo devuelve listarCorreos para la búsqueda por correo. */
export type CorreoBuscado = CorreoGuardado & Pick<PersonaGuardada, 'usuario'>;

export interface FamiliaNueva {
  familia: string;
  usuario: string;
  /** JSON del objeto extra, fijo para esta familia; «null» representa su ausencia. */
  extra: string;
  /** Vencimiento de la renovación, en milisegundos Unix. */
  vence: number;
}

export interface DatosRenovacion {
  familia: string;
  usuario: string;
  extra: string;
  kid: string;
  /** Instante del giro original, en milisegundos Unix. */
  emitido: number;
}

export type ObjetivoCierre = { huella: string } | { familia: string; usuario: string; hasta: number };
/** null: familia confirmada pero inválida; renovacion-en-gracia: huella retirada de la familia comprobada. */
export type ResultadoRecuperacion<T> = T | null | 'ingreso-no-confirmado' | 'renovacion-en-gracia';
export type OperacionRenovacion = { sucesora: string } | { familia: string; reconsulta: boolean };

/** Cada operación es atómica, también entre instancias que comparten datos. */
export interface AlmacenSesion {
  /** Crea por huella única o devuelve el usuario existente; actualiza solo si hay correo cifrado. */
  guardarPersona(propuesta: PersonaGuardada): Pendiente<string>;
  /** Devuelve el correo cifrado y su huella asociada, o null. Requerido si se configura claveCorreo. */
  leerCorreo?(usuario: string): Pendiente<CorreoGuardado | null>;
  /** Lista, con usuario, todas las personas que tienen correo cifrado guardado. Opcional: lo habilita buscarPersonaPorCorreo del servicio de sesión. */
  listarCorreos?(): Pendiente<CorreoBuscado[]>;
  /** Inserta familia y primera huella juntas; devuelve false si ya no existe el usuario. */
  crearFamilia(familia: FamiliaNueva, huella: string): Pendiente<boolean>;
  /** Gira, repite o revoca. Lee el reloj síncrono dentro de la operación, después de obtener exclusividad. Nunca recibe el secreto. */
  rotar(huella: string, sucesora: string, reloj: () => number, kid: string): Pendiente<DatosRenovacion | null>;
  /** Exige familia y huella activa sin girar. La reconsulta tampoco revoca huellas retiradas. */
  recuperar(huella: string, familia: string, reloj: () => number, kid: string, reconsulta?: boolean): Pendiente<ResultadoRecuperacion<DatosRenovacion>>;
  /** Revoca la familia de cualquier huella conocida, incluso retirada. Es idempotente. */
  cerrar(huella: string): Pendiente<void>;
  /** Confirma solo una familia vigente, aun si ya fue revocada. Lee el reloj bajo exclusividad. */
  confirmarCierre(objetivo: ObjetivoCierre, reloj: () => number): Pendiente<string | null>;
  borrarPersona(usuario: string): Pendiente<void>;
  /** Quita familias vencidas y sus huellas, no las personas. Devuelve cuántas familias quitó. */
  depurar(ahora: number): Pendiente<number>;
}

export function decidirRenovacion(
  estado: { vence: number; revocada: boolean; retirado: number | null }, ahora: number, reconsulta = false,
): 'rechazar' | 'girar' | 'repetir' | 'revocar' {
  if (estado.revocada || ahora >= estado.vence) return 'rechazar';
  if (estado.retirado === null) return 'girar';
  if (ahora - estado.retirado < GRACIA_RENOVACION_MS) return 'repetir';
  return reconsulta ? 'rechazar' : 'revocar';
}

export function familiaCerrable(
  { usuario, vence }: Pick<FamiliaNueva, 'usuario' | 'vence'>, objetivo: ObjetivoCierre, ahora: number,
): boolean {
  return ahora < vence && ('huella' in objetivo || usuario === objetivo.usuario && ahora < objetivo.hasta);
}

export function datosRenovacion({ familia, usuario, extra }: FamiliaNueva, kid: string, emitido: number): DatosRenovacion {
  return { familia, usuario, extra, kid, emitido };
}

export function crearAlmacenMemoria(): AlmacenSesion {
  type Familia = FamiliaNueva & { revocada: boolean; huellas: Set<string> };
  type Huella = { familia: Familia; giro: DatosRenovacion | null };
  const personas = new Map<string, PersonaGuardada>();
  const porSub = new Map<string, string>();
  const familias = new Map<string, Familia>();
  const huellas = new Map<string, Huella>();

  function revocar(familia: Familia): string {
    familia.revocada = true;
    return familia.familia;
  }

  function renovar(huella: string, operacion: OperacionRenovacion, reloj: () => number, kid: string): ResultadoRecuperacion<DatosRenovacion> {
    const anterior = huellas.get(huella);
    if ('familia' in operacion && anterior?.familia.familia !== operacion.familia) return 'ingreso-no-confirmado';
    if (!anterior) return null;
    const ahora = reloj();
    const { familia, giro } = anterior;
    switch (decidirRenovacion({ ...familia, retirado: giro?.emitido ?? null }, ahora, 'familia' in operacion && operacion.reconsulta === true)) {
      case 'rechazar': return null;
      case 'repetir': return 'familia' in operacion ? 'renovacion-en-gracia' : { ...giro! };
      case 'revocar': revocar(familia); return null;
      case 'girar': {
        const datos = datosRenovacion(familia, kid, ahora);
        if ('sucesora' in operacion) {
          const { sucesora } = operacion;
          if (huellas.has(sucesora)) throw new Error('Huella repetida');
          anterior.giro = datos;
          familia.vence = ahora + PLAZO_RENOVACION_MS;
          familia.huellas.add(sucesora);
          huellas.set(sucesora, { familia, giro: null });
        }
        return { ...datos };
      }
    }
  }

  function quitarFamilia(familia: Familia) {
    for (const huella of familia.huellas) huellas.delete(huella);
    familias.delete(familia.familia);
  }

  return {
    guardarPersona(propuesta) {
      const anterior = porSub.get(propuesta.huellaSub);
      if (anterior !== undefined) {
        if (propuesta.correoCifrado !== undefined) personas.get(anterior)!.correoCifrado = propuesta.correoCifrado;
        return anterior;
      }
      if (personas.has(propuesta.usuario)) throw new Error('Identificador de persona repetido');
      personas.set(propuesta.usuario, { ...propuesta });
      porSub.set(propuesta.huellaSub, propuesta.usuario);
      return propuesta.usuario;
    },
    leerCorreo(usuario) {
      const persona = personas.get(usuario);
      if (persona?.correoCifrado === undefined) return null;
      return { huellaSub: persona.huellaSub, correoCifrado: persona.correoCifrado };
    },
    listarCorreos() {
      const encontrados: CorreoBuscado[] = [];
      for (const { usuario, huellaSub, correoCifrado } of personas.values()) {
        if (correoCifrado !== undefined) encontrados.push({ usuario, huellaSub, correoCifrado });
      }
      return encontrados;
    },
    crearFamilia(nueva, huella) {
      if (!personas.has(nueva.usuario)) return false;
      if (familias.has(nueva.familia) || huellas.has(huella)) throw new Error('Familia o huella repetida');
      const familia: Familia = { ...nueva, revocada: false, huellas: new Set([huella]) };
      familias.set(familia.familia, familia);
      huellas.set(huella, { familia, giro: null });
      return true;
    },
    rotar(huella, sucesora, reloj, kid) {
      const datos = renovar(huella, { sucesora }, reloj, kid);
      return typeof datos === 'string' ? null : datos;
    },
    recuperar(huella, familia, reloj, kid, reconsulta = false) { return renovar(huella, { familia, reconsulta }, reloj, kid); },
    cerrar(huella) {
      const registro = huellas.get(huella);
      if (registro) revocar(registro.familia);
    },
    confirmarCierre(objetivo, reloj) {
      const familia = 'huella' in objetivo ? huellas.get(objetivo.huella)?.familia : familias.get(objetivo.familia);
      return familia && familiaCerrable(familia, objetivo, reloj()) ? revocar(familia) : null;
    },
    borrarPersona(usuario) {
      const persona = personas.get(usuario);
      if (!persona) return;
      for (const familia of familias.values()) {
        if (familia.usuario === usuario) quitarFamilia(familia);
      }
      personas.delete(usuario);
      porSub.delete(persona.huellaSub);
    },
    depurar(ahora) {
      let quitadas = 0;
      for (const familia of familias.values()) {
        if (ahora >= familia.vence) {
          quitarFamilia(familia);
          quitadas++;
        }
      }
      return quitadas;
    },
  };
}
