// Original benchmark `ts-value-and-type`: the same module imported twice, once
// for a value and once for a type, using the NodeNext `.js` -> `.ts` specifier.
import { value } from "./target.js";
import type { Shape } from "./target.js";

export const entry: Shape = { id: value };
