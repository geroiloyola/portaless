# Contributing to Portaless (Guía para tu primera contribución)

> Canonical guide (v1.0.x, Portaless-Linsall). The frozen Spanish archive is [`CONTRIBUTING_es.md`](./docs/es/CONTRIBUTING_es.md).

¡Gracias por querer ayudar! No necesitas conocer todo el repositorio para aportar. Antes de empezar, revisa el estado real por módulo en [`ROADMAP.md`](./ROADMAP.md) y el [glosario en lenguaje humano](./docs/glossary.md#glosario-en-lenguaje-humano-portaless-linsall).

## Qué Pull Requests buscamos

- **Claridad y facilidad (Portaless-Linsall):** corregir pasos confusos en las 5 misiones, mejorar mensajes de error para que digan qué falta y cómo resolverlo, o corregir enlaces rotos.
- **Pruebas y correcciones acotadas:** reproducir un fallo con un test en `tests/unit/` y corregirlo con el cambio mínimo necesario.
- **Revisión de seguridad:** auditar flujos de autenticación, permisos o aislamiento siguiendo [`docs/security-review-guide.md`](./docs/security-review-guide.md) (no requiere permisos de escritura).
- **Ambigüedades de especificación:** abrir un issue de [Specification ambiguity](./.github/ISSUE_TEMPLATE/spec_ambiguity.md) si un vector o regla no queda claro.
- **Plugins externos:** construir plugins independientes importando **únicamente** `@portaless/plugin-sdk` (ver [`docs/plugin-author-guide.md`](./docs/plugin-author-guide.md)).

## Qué Pull Requests se rechazan (y por qué)

- **Romper la regla de módulos opcionales:** activar o desactivar `ENABLE_COMMERCE` o `ENABLE_TRUST_LAYER` nunca puede romper el sitio base.
- **Importar internos del core desde un plugin o meter dependencias pesadas en `src/`:** el sitio estático de satélites debe mantenerse ligero y compatible con CSP A-07.
- **Ocultar limitaciones o declarar implementado algo con `TODO` pendiente:** Portaless documenta con honestidad lo que devuelve `501` o sigue pendiente.
- **Commits sin DCO (`git commit -s`)** o cambios directos sobre archivos protegidos (`SPEC-PIN.json`, archivos congelados en `docs/archive/` o `docs/es/`).

## Ejemplo concreto de un buen primer PR

1. Abres un issue corto o eliges una mejora puntual (por ejemplo: *"Añadir ejemplo de salida esperada en un paso de `docs/first-steps.md`"* o *"Añadir test unitario para un mensaje de error de configuración"*).
2. Creas una rama desde `main`: `git checkout -b fix/mensaje-claro origin/main`.
3. Haces el cambio mínimo y corres las verificaciones locales (`npm run check:boundaries`, `npm run verify:claims`, `npm test`).
4. Haces commit firmado con DCO: `git commit -s -m "docs: agrega salida esperada en Misión 1"`.
5. Abres el Pull Request explicando **qué problema resuelve**, **cómo lo probaste** y **qué límites tiene**.

## Reglas técnicas generales

1. Abre un Issue antes de un PR grande para alinear el enfoque.
2. Todo módulo nuevo debe ser opcional por defecto.
3. Todo `TODO` resuelto debe incluir su test en `tests/unit/` o `tests/e2e/`.
4. Los plugins deben declarar sus capacidades en el manifiesto y nunca añadir acceso implícito a red, almacenamiento o datos de usuario.
5. Revisa las fronteras de licencia (Core AGPL-3.0, especificación CC BY 4.0, `@verared/*` Apache-2.0, Plugin SDK MIT) en [`docs/architecture/licensing-boundaries.md`](./docs/architecture/licensing-boundaries.md) y la sección de abajo antes de enviar código nuevo.

## Licensing, the Plugin SDK, and the DCO

Portaless has two licenses: the core (`functions/`, `src/`, every `packages/` except the SDK) is **AGPL-3.0** (`LICENSE`); the Plugin SDK (`packages/plugin-sdk`) is **MIT** (`packages/plugin-sdk/LICENSE`), so a closed-source plugin that imports it never incorporates AGPL code.

**Copyright ownership (recorded 2026-10-15).** The two commit identities in this repository's history — `geroiloyola` and `linstarkcorp` — are **the same copyright holder** (Linstark is the corporate entity behind the commercial layer; see `docs/architecture/ecosystem-boundaries.md`). This is stated explicitly because the SDK's MIT license is only clean if code moved from AGPL to MIT has a single holder, and a reviewer years later must not have to infer it. Verify against a full clone (this repository's own clone may be shallow and see only part of the history):

```sh
git log --format='%ae %an' | sort -u
git log --format='%ae' -- packages/plugin-sandbox/src/types.ts | sort -u
```

**One-way rule.** Only code whose copyright holder is the author crosses from the core (AGPL) to the SDK (MIT). The reverse direction — MIT-licensed SDK code reused inside the AGPL core — is fine: MIT is compatible with AGPL. Copying AGPL code into the MIT SDK is **not** allowed without the permission of every holder, which is what the check above establishes, file by file. The SDK re-declares its own types and catalog as its own document; equivalence with the core is guaranteed by a test on the AGPL side (`tests/unit/plugin-sdk-parity.test.ts`), not by a runtime import.

**DCO.** Contributions are accepted under the **Developer Certificate of Origin 1.1** (full text below): sign off every commit with `git commit -s` (`Signed-off-by: Name <email>`). The DCO certifies each contribution; it does **not**, by itself, authorize moving existing AGPL code to the MIT SDK — the ownership note above is what does that.

### Developer Certificate of Origin 1.1

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.

Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Code of conduct

Be respectful, specific in your bug reports, and honest about limitations when proposing a feature — this project prioritizes clearly documenting what does not work yet over pretending everything is solved.
