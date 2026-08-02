import { ToolMetadata } from "./metadata.js";

export class ToolRegistry {
  private tools = new Map<string, ToolMetadata>();

  register(meta: ToolMetadata): void {
    this.tools.set(meta.name, meta);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolMetadata {
    const t = this.tools.get(name);
    if (!t) throw new Error(`unknown tool: ${name}`);
    return t;
  }

  all(): ToolMetadata[] {
    return [...this.tools.values()];
  }
}
