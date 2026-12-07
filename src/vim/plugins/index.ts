import type { VimEngine } from "../engine.js";
import { installCommentary } from "./commentary.js";
import { installEasymotion } from "./easymotion.js";
import { installLatexObjects } from "./latex.js";
import { installSneak } from "./sneak.js";
import { installSurround } from "./surround.js";
import { installMacKeys } from "../mac.js";

export { installCommentary, installEasymotion, installLatexObjects, installSneak, installSurround };

/** The plugin set the editor ships with. Order matters: sneak takes normal-mode S. */
export function installPlugins(e: VimEngine, o: { commentstring?: string } = {}) {
  installLatexObjects(e);
  installCommentary(e, { commentstring: o.commentstring ?? "%%s" });
  installSurround(e);
  installSneak(e);
  installEasymotion(e);
  installMacKeys(e);
}
