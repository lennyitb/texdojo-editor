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
 * Where each style puts the traffic lights (the close button's top left, in points) and how
 * tall the page's title bar is, measured on macOS 26 (scripts/corners-check.cjs): AppKit puts
 * them there when the toolbar goes on, but Electron moves them back to its own spot on the
 * next resize, so the window pins them, and the page's title bar grows to center them.
 * Unified is Finder's: 26 pt corners, lights centered in a 52 pt bar. Compact: 20 pt corners.
 */
const LAYOUT: Record<Exclude<CornerStyle, "none">, { lights: { x: number; y: number }; titlebar: number; traffic: number }> = {
  unified: { lights: { x: 19, y: 19 }, titlebar: 52, traffic: 90 },
  compact: { lights: { x: 12, y: 13 }, titlebar: 40, traffic: 70 },
};

/**
 * Gives a window the toolbar window's corners, and keeps them out of full screen, where a
 * toolbar would leave a strip above the page and the corners do not show anyway.
 */
export function applyCorners(win: BrowserWindow, style = cornerStyle()) {
  const a = cornersAddon();
  if (!a || style === "none") return;
  const l = LAYOUT[style];
  const set = (s: CornerStyle) => !win.isDestroyed() && a.setToolbar(win.getNativeWindowHandle(), s);
  if (!set(style)) return;
  win.setWindowButtonPosition(l.lights);
  win.webContents.on("dom-ready", () => void win.webContents.insertCSS(`:root { --titlebar-h: ${l.titlebar}px; --traffic-w: ${l.traffic}px; }`));
  win.on("enter-full-screen", () => set("none"));
  win.on("leave-full-screen", () => {
    set(style);
    win.setWindowButtonPosition(l.lights);
  });
}
