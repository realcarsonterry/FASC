// Pure side-effect polyfill: no top-level import or export, so under
// NodeNext + "type": "module" TypeScript classifies this file as a global
// script rather than an ES module. Real polyfills look exactly like this.
const globalScope = globalThis as unknown as Record<string, unknown>;
globalScope["fascPolyfill0"] = true;
