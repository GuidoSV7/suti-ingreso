using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(name = "suti", worker = (
    compatibilityDate = "2025-09-01",
    modules = [
      (name = "prueba.mjs", esModule = embed "prueba.mjs"),
      (name = "dist/servidor.js", esModule = embed "../../dist/servidor.js"),
      (name = "dist/google.js", esModule = embed "../../dist/google.js"),
      (name = "dist/rutas.js", esModule = embed "../../dist/rutas.js"),
      (name = "dist/nonce.js", esModule = embed "../../dist/nonce.js"),
      (name = "dist/limites.js", esModule = embed "../../dist/limites.js"),
      (name = "dist/sesion.js", esModule = embed "../../dist/sesion.js"),
      (name = "dist/almacen.js", esModule = embed "../../dist/almacen.js"),
      (name = "dist/sqlite.js", esModule = embed "../../dist/sqlite.js"),
      (name = "dist/cripto-sesion.js", esModule = embed "../../dist/cripto-sesion.js"),
      (name = "dist/pase.js", esModule = embed "../../dist/pase.js"),
    ],
  ))],
);
