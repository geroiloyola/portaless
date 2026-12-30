// M-18 (v2.3.4) — shim ambiente mínimo para `npm run typecheck` (tsconfig.check.json).
//
// El repo no depende de @types/node (cero dependencias nuevas en M-18) y el
// código legacy .mjs/.ts usa globales de Node (process, Buffer) y módulos
// node:* sin tipos. Este shim declara esos símbolos como `any` para que el
// typecheck de contraste cubra src/lib/ y scripts/ sin romper el build actual.
// No sustituye a @types/node: es deliberadamente permisivo.

declare module "node:*";

declare var process: any;
declare var Buffer: any;
declare var global: any;
declare var __dirname: string;
declare var __filename: string;

type Buffer = any;
type NodeJS_Timeout = any;
