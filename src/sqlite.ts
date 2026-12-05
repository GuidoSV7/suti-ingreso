import { datosRenovacion, decidirRenovacion, familiaCerrable, PLAZO_RENOVACION_MS } from './almacen.js';
import type { AlmacenSesion, CorreoBuscado, CorreoGuardado, DatosRenovacion, FamiliaNueva, OperacionRenovacion, ResultadoRecuperacion } from './almacen.js';

type ParametroSQLite = string | number | null;
type PendienteSQLite<T> = T | Promise<T>;

const Ocupado = /database(?: table)? is locked/;
/** Tope total de la espera asíncrona: el mismo que tenía el busy_timeout de arranque. */
const PlazoEsperaMs = 5_000;
/** Pausa entre reintentos: acá respira el bucle de eventos mientras otra conexión libera la base. */
const PausaReintentoMs = 20;

function esOcupado(error: unknown): boolean {
  return error instanceof Error && Ocupado.test(error.message);
}

/**
 * Un intento que encuentra la base ocupada vuelve a tentarse de forma asíncrona, sin bloquear el bucle de
 * eventos (R4-003). En la primera tentativa sin contención devuelve el valor síncrono, como siempre.
 */
function reintentar<T>(operacion: () => T): PendienteSQLite<T> {
  try {
    return operacion();
  } catch (error) {
    if (!esOcupado(error)) throw error;
    const vence = Date.now() + PlazoEsperaMs;
    const primero = error;
    return (async () => {
      while (Date.now() < vence) {
        await new Promise((seguir) => { setTimeout(seguir, PausaReintentoMs); });
        try {
          return operacion();
        } catch (otro) {
          if (!esOcupado(otro)) throw otro;
        }
      }
      throw primero;
    })();
  }
}

/** Encadena la extracción del resultado para las dos formas del intento reintentado. */
function alResolver<T, R>(valor: PendienteSQLite<T>, extraer: (dato: T) => R): R | Promise<R> {
  return valor instanceof Promise ? valor.then(extraer) : extraer(valor);
}

/** Subconjunto síncrono de DatabaseSync (node:sqlite) y better-sqlite3. */
export interface ConexionSQLite {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parametros: ParametroSQLite[]): unknown;
    /** Lista todas las filas del resultado; la usa listarCorreos para el barrido por correo. */
    all(...parametros: ParametroSQLite[]): unknown[];
    run(...parametros: ParametroSQLite[]): { changes: number | bigint };
  };
}

type EnteroSQLite = number | bigint;
type FilaFamilia = Pick<FamiliaNueva, 'familia' | 'usuario'> & { vence: EnteroSQLite };
type FilaRenovacion = FilaFamilia & {
  extra: string;
  revocada: EnteroSQLite;
  retirado: EnteroSQLite | null;
  kid: string | null;
};

/** La conexión es del llamador: no usar dentro de otra transacción y cerrarla cuando termine. */
export function crearAlmacenSQLite(db: ConexionSQLite): AlmacenSesion {
  function transaccion<T>(operacion: () => T): PendienteSQLite<T> {
    const inicio = reintentar(() => { db.exec('BEGIN IMMEDIATE'); });
    const cuerpo = (): PendienteSQLite<T> => {
      try {
        const resultado = operacion();
        return reintentar(() => { db.exec('COMMIT'); return resultado; });
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    };
    return inicio instanceof Promise ? inicio.then(cuerpo) : cuerpo();
  }

  /** El esquema se crea solo al arrancar (G4.3): ahí la espera por otra conexión sigue la síncrona de siempre, acotada por el busy_timeout. */
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS suti_personas (
      usuario TEXT NOT NULL PRIMARY KEY,
      huella_sub TEXT NOT NULL UNIQUE,
      correo_cifrado TEXT
    );
    CREATE TABLE IF NOT EXISTS suti_familias (
      familia TEXT NOT NULL PRIMARY KEY,
      usuario TEXT NOT NULL REFERENCES suti_personas(usuario) ON DELETE CASCADE,
      extra TEXT NOT NULL,
      vence INTEGER NOT NULL,
      revocada INTEGER NOT NULL DEFAULT 0 CHECK (revocada IN (0, 1))
    );
    CREATE INDEX IF NOT EXISTS suti_familias_usuario ON suti_familias(usuario);
    CREATE INDEX IF NOT EXISTS suti_familias_vence ON suti_familias(vence);
    CREATE TABLE IF NOT EXISTS suti_renovaciones (
      huella TEXT NOT NULL PRIMARY KEY,
      familia TEXT NOT NULL REFERENCES suti_familias(familia) ON DELETE CASCADE,
      retirado INTEGER,
      kid TEXT,
      CHECK ((retirado IS NULL) = (kid IS NULL))
    );
    CREATE INDEX IF NOT EXISTS suti_renovaciones_familia ON suti_renovaciones(familia);
    CREATE UNIQUE INDEX IF NOT EXISTS suti_renovaciones_activa ON suti_renovaciones(familia) WHERE retirado IS NULL;
  `);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  db.exec('COMMIT');
  // A partir de acá ninguna espera es síncrona: la contención falla al instante y vuelve a tentarse asíncrona.
  db.exec('PRAGMA busy_timeout = 0;');

  const guardarPersona = db.prepare(`
    INSERT INTO suti_personas (usuario, huella_sub, correo_cifrado) VALUES (?, ?, ?)
    ON CONFLICT(huella_sub) DO UPDATE SET correo_cifrado = COALESCE(excluded.correo_cifrado, suti_personas.correo_cifrado)
    RETURNING usuario
  `);
  const leerCorreo = db.prepare(`
    SELECT huella_sub AS huellaSub, correo_cifrado AS correoCifrado FROM suti_personas
    WHERE usuario = ? AND correo_cifrado IS NOT NULL
  `);
  const listarCorreos = db.prepare(`
    SELECT usuario, huella_sub AS huellaSub, correo_cifrado AS correoCifrado FROM suti_personas
    WHERE correo_cifrado IS NOT NULL
  `);
  const crearFamilia = db.prepare(`
    INSERT INTO suti_familias (familia, usuario, extra, vence)
    SELECT ?, usuario, ?, ? FROM suti_personas WHERE usuario = ?
  `);
  const insertarHuella = db.prepare('INSERT INTO suti_renovaciones (huella, familia) VALUES (?, ?)');
  const leerHuella = db.prepare(`
    SELECT f.familia, f.usuario, f.extra, f.vence, f.revocada, r.retirado, r.kid
    FROM suti_renovaciones r JOIN suti_familias f ON r.familia = f.familia WHERE r.huella = ?
  `);
  const retirar = db.prepare('UPDATE suti_renovaciones SET retirado = ?, kid = ? WHERE huella = ?');
  const extender = db.prepare('UPDATE suti_familias SET vence = ? WHERE familia = ?');
  const leerFamilia = db.prepare('SELECT familia, usuario, vence FROM suti_familias WHERE familia = ?');
  const revocar = db.prepare(`
    UPDATE suti_familias SET revocada = 1
    WHERE familia = COALESCE(?, (SELECT familia FROM suti_renovaciones WHERE huella = ?))
  `);
  const borrar = db.prepare('DELETE FROM suti_personas WHERE usuario = ?');
  const depurar = db.prepare('DELETE FROM suti_familias WHERE vence <= ?');

  function renovar(huella: string, operacion: OperacionRenovacion, reloj: () => number, kid: string): PendienteSQLite<ResultadoRecuperacion<DatosRenovacion>> {
    return transaccion(() => {
      const leida = leerHuella.get(huella) as FilaRenovacion | undefined;
      if ('familia' in operacion && leida?.familia !== operacion.familia) return 'ingreso-no-confirmado';
      if (!leida) return null;
      const fila = {
        ...leida,
        vence: Number(leida.vence),
        revocada: Number(leida.revocada) === 1,
        retirado: leida.retirado === null ? null : Number(leida.retirado),
      };
      const ahora = reloj();
      switch (decidirRenovacion(fila, ahora, 'familia' in operacion && operacion.reconsulta === true)) {
        case 'rechazar': return null;
        case 'repetir': return 'familia' in operacion ? 'renovacion-en-gracia' : datosRenovacion(fila, fila.kid!, fila.retirado!);
        case 'revocar': revocar.run(fila.familia, null); return null;
        case 'girar':
          if ('sucesora' in operacion) {
            retirar.run(ahora, kid, huella);
            insertarHuella.run(operacion.sucesora, fila.familia);
            extender.run(ahora + PLAZO_RENOVACION_MS, fila.familia);
          }
          return datosRenovacion(fila, kid, ahora);
      }
    });
  }

  const contarCambios = (resultado: { changes: number | bigint }) => Number(resultado.changes);

  return {
    guardarPersona(persona) {
      const fila = reintentar(() => guardarPersona.get(persona.usuario, persona.huellaSub, persona.correoCifrado ?? null) as { usuario: string });
      return alResolver(fila, (dato) => dato.usuario);
    },
    leerCorreo(usuario) { return (leerCorreo.get(usuario) as CorreoGuardado | undefined) ?? null; },
    listarCorreos() { return reintentar(() => listarCorreos.all() as CorreoBuscado[]); },
    crearFamilia(familia, huella) {
      return transaccion(() => {
        const resultado = crearFamilia.run(familia.familia, familia.extra, familia.vence, familia.usuario);
        if (Number(resultado.changes) === 0) return false;
        insertarHuella.run(huella, familia.familia);
        return true;
      });
    },
    rotar(huella, sucesora, reloj, kid) {
      return alResolver(renovar(huella, { sucesora }, reloj, kid), (datos) => typeof datos === 'string' ? null : datos);
    },
    recuperar(huella, familia, reloj, kid, reconsulta = false) { return renovar(huella, { familia, reconsulta }, reloj, kid); },
    cerrar(huella) { return reintentar(() => { revocar.run(null, huella); }); },
    confirmarCierre(objetivo, reloj) {
      return transaccion(() => {
        const fila = ('huella' in objetivo
          ? leerHuella.get(objetivo.huella) : leerFamilia.get(objetivo.familia)) as FilaFamilia | undefined;
        if (!fila || !familiaCerrable({ usuario: fila.usuario, vence: Number(fila.vence) }, objetivo, reloj())) return null;
        revocar.run(fila.familia, null);
        return fila.familia;
      });
    },
    borrarPersona(usuario) { reintentar(() => { borrar.run(usuario); }); },
    depurar(ahora) { return alResolver(reintentar(() => depurar.run(ahora)), contarCambios); },
  };
}
