import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('S58: el paquete incluye el changelog y excluye los archivos de trabajo', () => {
  const { error, status, stdout, stderr } = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: new URL('../', import.meta.url), encoding: 'utf8', shell: process.platform === 'win32' },
  );
  assert.ifError(error);
  assert.equal(status, 0, stderr);
  // npm 10 (Node 20) escribe en stderr el aviso del ciclo de vida `prepare`
  // aunque npm pack corra con --ignore-scripts. Se tolera ese aviso: lo que no
  // puede haber es un error o una advertencia de npm.
  assert.ok(!/npm (error|warn)/.test(stderr), stderr);
  const [paquete] = JSON.parse(stdout);
  assert.equal(paquete.name, '@suti/ingreso');
  const rutas = paquete.files.map(({ path }) => path);
  assert.ok(rutas.includes('dist/servidor.js'));
  assert.ok(rutas.includes('dist/navegador.js'));
  assert.deepEqual(rutas.filter((ruta) => !ruta.startsWith('dist/')).sort(), [
    'CHANGELOG.md', 'LICENSE', 'README.md', 'package.json',
  ]);
});
