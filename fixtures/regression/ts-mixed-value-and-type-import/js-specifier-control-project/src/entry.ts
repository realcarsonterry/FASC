// Anti-misdiagnosis control: only the value import, still using the NodeNext
// `.js` -> `.ts` specifier. Exactly one runtime edge must be produced.
import { value } from "./target.js";

export const entry = value;
