import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('S58: el paquete incluye el changelog y excluye los archivos de trabajo', () => {
  const rutas = inventario(new URL('../', import.meta.url));
  assert.ok(rutas.includes('dist/servidor.js'));
  assert.ok(rutas.includes('dist/navegador.js'));
  assert.deepEqual(rutas.filter((ruta) => !ruta.startsWith('dist/')).sort(), [
    'CHANGELOG.md', 'LICENSE', 'README.md', 'package.json',
  ]);
});

function inventario(cwd) {
  const { error, status, stdout, stderr } = spawnSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd, encoding: 'utf8', shell: process.platform === 'win32' },
  );
  assert.ifError(error);
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  const [paquete] = JSON.parse(stdout);
  assert.equal(paquete.name, '@suti/ingreso');
  return paquete.files.map(({ path }) => path);
}

test('S58: npm no incluye archivos locales ajenos a la compilación', async (t) => {
  const temporal = await mkdtemp(join(tmpdir(), 'suti-paquete-'));
  t.after(() => rm(temporal, { recursive: true, force: true }));
  const raiz = new URL('../', import.meta.url);
  for (const entrada of ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md', 'dist']) {
    await cp(new URL(entrada, raiz), join(temporal, entrada), { recursive: true });
  }
  const canarios = ['dist/canario-local.json', 'dist/canario-local.js'];
  for (const ruta of canarios) await writeFile(join(temporal, ruta), 'marcador sintético\n', { flag: 'wx', mode: 0o600 });
  const rutas = inventario(temporal);
  const manifiesto = JSON.parse(await readFile(join(temporal, 'package.json'), 'utf8'));
  for (const { import: modulo, types } of Object.values(manifiesto.exports)) {
    assert.ok(rutas.includes(modulo.slice(2)), modulo);
    assert.ok(rutas.includes(types.slice(2)), types);
  }
  assert.deepEqual(rutas.filter((ruta) => canarios.includes(ruta)), []);
  for (const ruta of canarios) assert.equal(await readFile(join(temporal, ruta), 'utf8'), 'marcador sintético\n');
});
