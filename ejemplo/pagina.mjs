import { crearIngreso } from '@suti/ingreso/navegador';

export async function montarPagina(documento = document, pedir = fetch) {
  const estado = documento.getElementById('estado');
  const mostrarGoogle = documento.getElementById('mostrar-google');
  const botonGoogle = documento.getElementById('boton-google');
  const consultar = documento.getElementById('consultar');
  const cerrar = documento.getElementById('cerrar');
  const resultado = documento.getElementById('resultado');
  const respuesta = await pedir('/configuracion.json', { cache: 'no-store', redirect: 'error' });
  if (!respuesta.ok) throw new Error('No se pudo cargar la configuración del ejemplo.');
  const ingreso = crearIngreso(await respuesta.json());

  function mostrarSesion(activa) {
    estado.textContent = activa ? 'Sesión abierta.' : 'Sin sesión.';
    mostrarGoogle.hidden = activa;
    consultar.disabled = cerrar.disabled = !activa;
    resultado.textContent = '';
    if (activa) botonGoogle.replaceChildren();
  }
  ingreso.alEntrar(() => mostrarSesion(true));
  ingreso.alSalir(() => mostrarSesion(false));

  mostrarGoogle.addEventListener('click', async () => {
    mostrarGoogle.disabled = true;
    try {
      await ingreso.mostrarBoton(botonGoogle);
    } catch {
      if (!mostrarGoogle.hidden && !botonGoogle.textContent) botonGoogle.textContent = 'No se pudo mostrar el botón de Google.';
    } finally {
      mostrarGoogle.disabled = false;
    }
  });
  consultar.addEventListener('click', async () => {
    const pase = ingreso.obtenerPase();
    if (!pase) {
      resultado.textContent = 'No hay un pase vigente. Esperá a que se renueve.';
      return;
    }
    try {
      const respuesta = await pedir('/ingreso/quien-soy', {
        headers: { Authorization: `Bearer ${pase}` }, cache: 'no-store', redirect: 'error',
      });
      if (!respuesta.ok) throw new Error();
      const { usuario } = await respuesta.json();
      if (ingreso.obtenerPase() === pase) resultado.textContent = `Usuario: ${usuario}`;
    } catch {
      if (ingreso.obtenerPase() === pase) resultado.textContent = 'No se pudo consultar la sesión.';
    }
  });
  cerrar.addEventListener('click', async () => {
    try {
      await ingreso.cerrar();
    } catch {
      resultado.textContent = 'No se pudo cerrar la sesión.';
    }
  });

  mostrarSesion(false);
  await ingreso.iniciar();
  return ingreso;
}

if (typeof document !== 'undefined') {
  void montarPagina().catch(() => {
    document.getElementById('estado').textContent = 'No se pudo iniciar el ejemplo.';
  });
}
