import { z } from "zod";
import type { GraphView } from "../../languages/contracts/public.js";

export const GRAPH_VIEW_VALUES = ["facts", "files", "runtime", "packages"] as const satisfies readonly GraphView[];

export const graphViewSchema = z.enum(GRAPH_VIEW_VALUES);

export const unknownsLimitSchema = z.number().int().min(0).max(5000);
