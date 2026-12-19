// Original benchmark `ts-side-effect-3`, faithful polyfill shape: three
// side-effect imports using the NodeNext `.js` -> `.ts` specifier, each
// targeting a pure polyfill file with NO top-level import/export.
import "./poly0.js";
import "./poly1.js";
import "./poly2.js";
