import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { link, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

async function guardarLlaves(archivo, contenido) {
  const padre = await realpath(dirname(archivo));
  const directorio = await mkdtemp(join(padre, '.suti-llaves-'));
  const temporal = join(directorio, 'llaves.json');
  let temporalCreado = false;
  let limpiezaCompleta = true;
  const marcarLimpiezaIncompleta = () => { limpiezaCompleta = false; };
  try {
    const salida = await open(temporal, 'wx', 0o600);
    temporalCreado = true;
    try {
      await salida.writeFile(contenido);
    } catch (error) {
      await salida.close().catch(() => {});
      throw error;
    }
    await salida.close();
    // Publicar solo el archivo completo; el enlace falla si el destino existe.
    await link(temporal, archivo);
  } finally {
    // No ocultar un error previo ni tocar el destino, aunque ya esté publicado.
    if (temporalCreado) await unlink(temporal).catch(marcarLimpiezaIncompleta);
    await rmdir(directorio).catch(marcarLimpiezaIncompleta);
  }
  return limpiezaCompleta;
}

const [archivo, ...sobrantes] = process.argv.slice(2);

if (!archivo || sobrantes.length) {
  console.error('Uso: npm run --silent generar-llaves -- <archivo>');
  process.exitCode = 1;
} else {
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const kid = randomUUID();
    const publica = publicKey.export({ format: 'jwk' });
    const llaves = {
      firma: { kid, publica, privada: privateKey.export({ format: 'jwk' }) },
      claveSub: randomBytes(32).toString('base64url'),
      claveRenovacion: randomBytes(32).toString('base64url'),
      claveCorreo: randomBytes(32).toString('base64url'),
    };

    // Solo en este proceso: la máscara no debe quitar permisos al dueño.
    process.umask(0o077);
    const limpiezaCompleta = await guardarLlaves(archivo, `${JSON.stringify(llaves, null, 2)}\n`);
    if (!limpiezaCompleta) throw new Error('No se pudo limpiar el temporal.');
    console.log(JSON.stringify({ kid, publica }));
  } catch (error) {
    // Evitar que los mensajes de Node incluyan rutas u otros detalles del archivo.
    console.error(error.code === 'EEXIST'
      ? 'El archivo de llaves ya existe; no se modificó.'
      : 'No se pudo crear el archivo de llaves.');
    process.exitCode = 1;
  }
}
