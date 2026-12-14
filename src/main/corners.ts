// macOS 26's large window corners for Electron windows (see native/corners.mm for why an addon).
import type { BrowserWindow } from "electron";
import { join } from "node:path";

export type CornerStyle = "unified" | "compact" | "none";

interface Addon {
  setToolbar(handle: Buffer, style: CornerStyle): boolean;
  trafficLights(handle: Buffer): { x: number; y: number; width: number; height: number } | undefined;
  cornerRadius(handle: Buffer): number;
}

let addon: Addon | null | undefined;

/** The addon, or null where it is missing (not macOS, or built without Xcode's tools). */
export function cornersAddon(): Addon | null {
  if (addon !== undefined) return addon;
  addon = null;
  if (process.platform !== "darwin") return addon;
  try {
    // dist/native/corners.node, next to dist/main.cjs; packaged apps load it from app.asar.unpacked
    const file = join(__dirname, "native", "corners.node").replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
    const m = { exports: {} as Addon };
    process.dlopen(m, file);
    addon = m.exports;
  } catch (e) {
    console.warn("window corners addon not loaded:", (e as Error).message);
  }
  return addon;
}

/** Which corners windows get: TEXDOJO_CORNERS overrides, for trying the others. */
export function cornerStyle(): CornerStyle {
  const s = process.env.TEXDOJO_CORNERS;
  return s === "compact" || s === "none" ? s : "unified";
}

/**
 * Gives a window the toolbar window's corners, and keeps them out of full screen, where a
 * toolbar would leave a strip above the page and the corners do not show anyway.
 */
export function applyCorners(win: BrowserWindow, style = cornerStyle()) {
  const a = cornersAddon();
  if (!a || style === "none") return;
  const set = (s: CornerStyle) => !win.isDestroyed() && a.setToolbar(win.getNativeWindowHandle(), s);
  set(style);
  win.on("enter-full-screen", () => set("none"));
  win.on("leave-full-screen", () => set(style));
}
