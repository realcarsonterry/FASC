// Specifier-independence evidence: the same global-script polyfill target as
// js-global-script-project, but imported with the explicit `.ts` specifier form
// used by the task 01 fixtures. If this also yields 0 edges, the defect is NOT
// caused by the `.js` -> `.ts` specifier mapping.
import "./poly0.ts";
