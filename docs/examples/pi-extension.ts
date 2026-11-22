import { createPiExtension, type PiApi } from "harriet/adapters/pi";

export default function register(pi: PiApi) {
  createPiExtension(pi, {
    cwd: () => process.cwd(),
  });
}
