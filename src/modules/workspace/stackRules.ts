import type { LanguageId } from "../../shared/languageId.js";

export interface LanguageExtensionRule {
  readonly id: string;
  readonly displayName: string;
  readonly controlledLanguageId?: LanguageId;
  readonly restrictedSupportLevel?: "readonly_graph";
}

export const STACK_SCAN_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "dist",
  "build",
  "target",
  "vendor",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".next",
  ".turbo",
  ".nuxt",
  "coverage",
  ".eggs",
]);

export const EXTENSION_LANGUAGE_RULES: Readonly<Record<string, LanguageExtensionRule>> = {
  ".ts": { id: "typescript", displayName: "TypeScript", controlledLanguageId: "typescript" as LanguageId },
  ".tsx": { id: "typescript", displayName: "TypeScript", controlledLanguageId: "typescript" as LanguageId },
  ".mts": { id: "typescript", displayName: "TypeScript", controlledLanguageId: "typescript" as LanguageId },
  ".cts": { id: "typescript", displayName: "TypeScript", controlledLanguageId: "typescript" as LanguageId },
  ".js": {
    id: "javascript",
    displayName: "JavaScript",
    controlledLanguageId: "javascript" as LanguageId,
    restrictedSupportLevel: "readonly_graph",
  },
  ".jsx": { id: "javascript", displayName: "JavaScript" },
  ".mjs": {
    id: "javascript",
    displayName: "JavaScript",
    controlledLanguageId: "javascript" as LanguageId,
    restrictedSupportLevel: "readonly_graph",
  },
  ".cjs": {
    id: "javascript",
    displayName: "JavaScript",
    controlledLanguageId: "javascript" as LanguageId,
    restrictedSupportLevel: "readonly_graph",
  },
  ".py": { id: "python", displayName: "Python", controlledLanguageId: "python" as LanguageId },
  ".pyi": { id: "python", displayName: "Python", controlledLanguageId: "python" as LanguageId },
  ".go": { id: "go", displayName: "Go", controlledLanguageId: "go" as LanguageId },
  ".java": { id: "java", displayName: "Java" },
  ".kt": { id: "kotlin", displayName: "Kotlin" },
  ".rs": { id: "rust", displayName: "Rust" },
  ".cs": { id: "csharp", displayName: "C#" },
  ".cpp": { id: "cpp", displayName: "C++" },
  ".cc": { id: "cpp", displayName: "C++" },
  ".cxx": { id: "cpp", displayName: "C++" },
  ".hpp": { id: "cpp", displayName: "C++" },
  ".c": { id: "c", displayName: "C" },
  ".h": { id: "c", displayName: "C" },
  ".php": { id: "php", displayName: "PHP" },
  ".rb": { id: "ruby", displayName: "Ruby" },
  ".sql": { id: "sql", displayName: "SQL" },
  ".proto": { id: "protobuf", displayName: "Protobuf" },
  ".sh": { id: "shell", displayName: "Shell" },
  ".bash": { id: "shell", displayName: "Shell" },
  ".zsh": { id: "shell", displayName: "Shell" },
  ".ps1": { id: "shell", displayName: "Shell" },
  ".yaml": { id: "yaml", displayName: "YAML" },
  ".yml": { id: "yaml", displayName: "YAML" },
  ".json": { id: "json", displayName: "JSON" },
  ".toml": { id: "toml", displayName: "TOML" },
  ".xml": { id: "xml", displayName: "XML" },
  ".md": { id: "markdown", displayName: "Markdown" },
};

export interface DeclarativeFrameworkRule {
  readonly id: string;
  readonly name: string;
  readonly category: "framework" | "runtime" | "infra" | "build";
  readonly matchKeys: readonly string[];
}

export const NODE_DEPENDENCY_RULES: readonly DeclarativeFrameworkRule[] = [
  { id: "react", name: "React", category: "framework", matchKeys: ["react"] },
  { id: "next", name: "Next.js", category: "framework", matchKeys: ["next"] },
  { id: "vue", name: "Vue", category: "framework", matchKeys: ["vue"] },
  { id: "express", name: "Express", category: "framework", matchKeys: ["express"] },
  { id: "nestjs", name: "NestJS", category: "framework", matchKeys: ["@nestjs/core"] },
  { id: "prisma", name: "Prisma", category: "framework", matchKeys: ["prisma", "@prisma/client"] },
  { id: "vitest", name: "Vitest", category: "build", matchKeys: ["vitest"] },
  { id: "jest", name: "Jest", category: "build", matchKeys: ["jest"] },
];

export const PYTHON_DEPENDENCY_RULES: readonly DeclarativeFrameworkRule[] = [
  { id: "fastapi", name: "FastAPI", category: "framework", matchKeys: ["fastapi"] },
  { id: "django", name: "Django", category: "framework", matchKeys: ["django"] },
  { id: "flask", name: "Flask", category: "framework", matchKeys: ["flask"] },
  { id: "sqlalchemy", name: "SQLAlchemy", category: "framework", matchKeys: ["sqlalchemy"] },
  { id: "pydantic", name: "Pydantic", category: "framework", matchKeys: ["pydantic"] },
  { id: "pytest", name: "Pytest", category: "build", matchKeys: ["pytest"] },
];

export const GO_MODULE_RULES: readonly DeclarativeFrameworkRule[] = [
  { id: "gin", name: "Gin", category: "framework", matchKeys: ["github.com/gin-gonic/gin"] },
  { id: "echo", name: "Echo", category: "framework", matchKeys: ["github.com/labstack/echo"] },
  { id: "fiber", name: "Fiber", category: "framework", matchKeys: ["github.com/gofiber/fiber"] },
];
