import { createOpenCodePlugin } from "harriet/adapters/opencode";

export default function registerHarrietOpenCode(ctx?: { directory?: string }) {
  return createOpenCodePlugin({
    cwd: () => ctx?.directory ?? process.cwd(),
  });
}
