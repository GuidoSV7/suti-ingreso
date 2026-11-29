import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const [archivo, ...sobrantes] = process.argv.slice(2);

if (!archivo || sobrantes.length) {
  console.error('Uso: npm run generar-llaves -- <archivo>');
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
    await writeFile(archivo, `${JSON.stringify(llaves, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ kid, publica }));
  } catch (error) {
    // Evitar que los mensajes de Node incluyan rutas u otros detalles del archivo.
    console.error(error.code === 'EEXIST'
      ? 'El archivo de llaves ya existe; no se modificó.'
      : 'No se pudo crear el archivo de llaves.');
    process.exitCode = 1;
  }
}
