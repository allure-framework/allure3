import type { PluginInstance } from "../api.js";

export const assertUniquePluginIds = (plugins: readonly PluginInstance[]) => {
  const ids = new Set<string>();
  for (const { id } of plugins) {
    if (ids.has(id)) {
      throw new Error(`Duplicate plugin ID "${id}". Use distinct plugin keys and specify the module with "import".`);
    }
    ids.add(id);
  }
};
