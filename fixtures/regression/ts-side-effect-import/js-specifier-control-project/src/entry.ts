// Anti-misdiagnosis control: the same NodeNext `.js` -> `.ts` specifier form,
// but with a named import. If this edge is missing too, the failure is generic
// `.js` specifier module resolution, not side-effect import extraction.
import { named } from "./named.js";

export const entry = named;
