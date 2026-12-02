export async function loadPluginModule(modulePath: string): Promise<unknown> {
  if (!modulePath || modulePath.trim().length === 0) {
    throw new Error("Module path must not be empty");
  }
  return import(modulePath);
}
