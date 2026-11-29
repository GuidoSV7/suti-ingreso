import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crearAlmacenMemoria, crearSesiones } from '@suti/ingreso/servidor';

test('S52: descifrar conserva exactamente los bytes del correo, incluido U+FEFF inicial', async () => {
  const { publicKey: publica, privateKey: privada } = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
  const sesiones = crearSesiones({ firma: { kid: 'unicode', publica, privada }, almacen: crearAlmacenMemoria(),
    claveSub: new Uint8Array(32), claveRenovacion: new Uint8Array(32), claveCorreo: new Uint8Array(32) });
  for (const correo of ['\uFEFFbuzón@example.invalid', 'buzón\uFEFF@example.invalid']) {
    const { pase } = await sesiones.entrar({ sub: 'identidad-falsa', correo, correoVerificado: true });
    const verificado = await sesiones.verificar(pase);
    assert.equal(verificado.ok, true);
    assert.equal(typeof sesiones.correoDe, 'function');
    const exportado = await sesiones.correoDe(verificado.usuario);
    assert.equal(exportado, correo);
    assert.deepEqual(Buffer.from(exportado, 'utf8'), Buffer.from(correo, 'utf8'));
  }
});
