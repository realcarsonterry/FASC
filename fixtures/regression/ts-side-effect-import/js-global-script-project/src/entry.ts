// Original benchmark `ts-side-effect-1`, faithful polyfill shape: a single
// side-effect import using the NodeNext `.js` -> `.ts` specifier, targeting a
// pure polyfill file that has NO top-level import/export.
import "./poly0.js";
