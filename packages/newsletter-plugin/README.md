# @portaless/newsletter-plugin

Plugin oficial de **Newsletter soberano** para Portaless.

## Características

- **Sin acoplamiento a SDKs comerciales**: formateo puro y entrega vía `fetch` estándar hacia **Resend**, **Postmark** o cualquier **webhook HTTP/SMTP propio**.
- **Doble opt-in**: los suscriptores permanecen en estado `pending` hasta confirmar mediante un token opaco cuyo hash SHA-256 se almacena en DB.
- **Baja en 1 clic (`List-Unsubscribe`)**: cada envío incluye cabeceras `List-Unsubscribe` y `List-Unsubscribe-Post: List-Unsubscribe=One-Click` y un enlace único de baja inmediata.
- **Fail-closed en credenciales**: la `apiKey` del proveedor se cifra en reposo con AES-GCM (`deployment_credentials`) y nunca se devuelve en respuestas `GET`.
