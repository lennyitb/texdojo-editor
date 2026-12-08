// Auto updates from the GitHub releases of lennyitb/texdojo-editor, with electron-updater.
//
// The app checks on launch and every few hours, downloads a newer release in the
// background, and installs it when the app quits (or right away from "Restart to update").
// The repository is private, so reading its releases needs a GitHub token: a fine-grained
// one with read-only Contents on this one repository, entered once in Settings and kept
// encrypted with the macOS keychain (safeStorage), never built into the app.

import { app, safeStorage } from "electron";
import { autoUpdater, type ProgressInfo, type UpdateInfo } from "electron-updater";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { UpdateState } from "../shared/types.js";

export const RELEASES = { owner: "lennyitb", repo: "texdojo-editor" } as const;

/** Every few hours while the app stays open; and once shortly after launch. */
const PERIOD_MS = 4 * 60 * 60 * 1000;
const FIRST_CHECK_MS = 8 * 1000;

const tokenFile = () => join(app.getPath("userData"), "github-token.bin");

function readToken(): string | null {
  const env = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (env) return env;
  try {
    if (!existsSync(tokenFile()) || !safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(readFileSync(tokenFile())) || null;
  } catch {
    return null;
  }
}

/** Turns electron-updater's errors (often a whole HTTP dump) into one line that says what to do. */
export function explainError(e: unknown): string {
  const text = String((e as Error)?.message ?? e);
  if (/\b401\b|Bad credentials/i.test(text)) return "GitHub refused the token: it may have expired or been revoked. Make a new one and paste it in Settings › Updates.";
  if (/\b403\b/.test(text) && /rate limit/i.test(text)) return "GitHub's rate limit was hit. The next check will try again.";
  if (/\b(403|404)\b|ERR_UPDATER_LATEST_VERSION_NOT_FOUND/.test(text)) return `No release found. Check that the token can read ${RELEASES.owner}/${RELEASES.repo} (Contents: Read-only) and that a release exists.`;
  if (/ERR_UPDATER_CHANNEL_FILE_NOT_FOUND|latest-mac\.yml/.test(text)) return "The latest release has no latest-mac.yml, so it was built before auto updates. The next release will have it.";
  if (/ERR_UPDATER_ASSET_NOT_FOUND/.test(text)) return "The latest release is missing its .zip, which updates download.";
  if (/code (signature|signing)|signature|designated requirement/i.test(text)) return "The update's code signature did not match this app's, so macOS refused it. Install that release's .dmg by hand once.";
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|net::ERR_/i.test(text)) return "Could not reach GitHub. The next check will try again.";
  const first = text.split("\n")[0].trim();
  return first.length > 200 ? `${first.slice(0, 200)}…` : first;
}

export class Updates {
  private state: UpdateState;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private push: (s: UpdateState) => void) {
    const current = app.getVersion();
    this.state = !app.isPackaged ? { phase: "disabled", current, message: "Updates only run in the packaged app." } : readToken() ? { phase: "idle", current } : { phase: "no-token", current };

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = { info: (m) => console.log("[update]", m), warn: (m) => console.warn("[update]", m), error: (m) => console.error("[update]", m), debug: () => {} };

    autoUpdater.on("checking-for-update", () => this.set({ phase: "checking" }));
    autoUpdater.on("update-not-available", () => this.set({ phase: "none", checkedAt: Date.now() }));
    autoUpdater.on("update-available", (i: UpdateInfo) => this.set({ phase: "downloading", version: i.version, percent: 0, checkedAt: Date.now() }));
    autoUpdater.on("download-progress", (p: ProgressInfo) => this.set({ phase: "downloading", percent: Math.round(p.percent) }));
    autoUpdater.on("update-downloaded", (i: UpdateInfo) => this.set({ phase: "ready", version: i.version, percent: 100 }));
    autoUpdater.on("error", (e) => this.set({ phase: "error", message: explainError(e), checkedAt: Date.now() }));
  }

  get(): UpdateState {
    return this.state;
  }

  private set(p: Partial<UpdateState>) {
    const next: UpdateState = { ...this.state, ...p };
    if (p.phase && p.phase !== "error" && !p.message) delete next.message;
    this.state = next;
    this.push(next);
  }

  /** Points electron-updater at the releases with the token, or reports that it is missing. */
  private feed(): boolean {
    const token = readToken();
    if (!token) {
      this.set({ phase: "no-token" });
      return false;
    }
    autoUpdater.setFeedURL({ provider: "github", owner: RELEASES.owner, repo: RELEASES.repo, private: true, token, releaseType: "release" });
    return true;
  }

  /** Starts the launch check and the periodic ones. */
  start() {
    if (!app.isPackaged) return;
    setTimeout(() => this.check(), FIRST_CHECK_MS);
    this.timer = setInterval(() => this.check(), PERIOD_MS);
    this.timer.unref?.();
  }

  async check(): Promise<UpdateState> {
    if (!app.isPackaged) return this.state;
    if (this.state.phase === "ready" || this.busy) return this.state;
    if (!this.feed()) return this.state;
    this.busy = true;
    try {
      await autoUpdater.checkForUpdates();
    } catch (e) {
      this.set({ phase: "error", message: explainError(e), checkedAt: Date.now() });
    } finally {
      this.busy = false;
    }
    return this.state;
  }

  /** Saves the token (encrypted with the keychain), or removes it when empty, then checks. */
  async setToken(token: string): Promise<UpdateState> {
    const t = token.trim();
    if (!t) {
      rmSync(tokenFile(), { force: true });
      this.set({ phase: app.isPackaged ? "no-token" : "disabled" });
      return this.state;
    }
    if (!/^(github_pat_|ghp_)[A-Za-z0-9_]+$/.test(t)) throw new Error("That does not look like a GitHub token (they start with github_pat_).");
    if (!safeStorage.isEncryptionAvailable()) throw new Error("The keychain is not available, so the token can't be stored safely.");
    mkdirSync(dirname(tokenFile()), { recursive: true });
    writeFileSync(tokenFile(), safeStorage.encryptString(t));
    if (!app.isPackaged) return this.state;
    this.set({ phase: "idle" });
    return this.check();
  }

  hasToken(): boolean {
    return !!readToken();
  }

  /** Quits and installs the downloaded update, then reopens the app. Unsaved work is saved first by the caller. */
  install() {
    if (this.state.phase !== "ready") return;
    autoUpdater.quitAndInstall();
  }
}
