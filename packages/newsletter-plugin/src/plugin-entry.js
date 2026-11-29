// packages/newsletter-plugin/src/plugin-entry.js
// Ejecutado dentro del sandbox aislado de Portaless cuando se invoca vía plugin runtime.

async function run() {
  switch (payload?.action) {
    case "listProviders":
      return ["resend", "postmark", "webhook"];
    default:
      throw new Error(`Acción desconocida en newsletter-plugin: ${payload?.action}`);
  }
}

run();
