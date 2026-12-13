// Which GitHub release an installed app updates to, on the stable or the test channel.
//
// Stable follows full releases only. Test follows full releases and prereleases (tags
// like v0.3.0-beta.1, which the release workflow publishes as GitHub prereleases), and
// takes whichever version is highest, so a test install also moves on to a stable release
// once it is newer than the last test build.

import semver from "semver";

export type UpdateChannel = "stable" | "test";

export interface ReleaseLike {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

/** The highest-versioned release the channel may install, or undefined when there is none. */
export function pickRelease<R extends ReleaseLike>(releases: R[], channel: UpdateChannel): R | undefined {
  let best: R | undefined;
  let bestVersion: string | null = null;
  for (const r of releases) {
    if (r.draft) continue;
    const v = semver.valid(semver.clean(r.tag_name) ?? r.tag_name.replace(/^v/, ""));
    if (!v) continue;
    // Stable skips prereleases, whether GitHub marks them or only the version says so.
    if (channel === "stable" && (r.prerelease || semver.prerelease(v))) continue;
    if (!bestVersion || semver.gt(v, bestVersion)) {
      best = r;
      bestVersion = v;
    }
  }
  return best;
}
