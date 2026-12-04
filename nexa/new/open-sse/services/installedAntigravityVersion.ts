import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";

export function versionFromAntigravityPlist(text: string): string | null {
  if (text.length > 65536 || new TextEncoder().encode(text).byteLength > 65536) return null;
  const version = text.match(
    /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/
  )?.[1];
  return version && /^\d+\.\d+\.\d+$/.test(version.trim()) ? version.trim() : null;
}

/** Read only the official installed app metadata; never rewrite or launch the app. */
export function readInstalledAntigravityIdeVersion(
  options: {
    platform?: string;
    home?: string;
    readText?: (filename: string) => string;
  } = {}
): string | null {
  if ((options.platform ?? process.platform) !== "darwin") return null;
  const read =
    options.readText ??
    ((filename: string) => {
      if (statSync(filename).size > 65536) throw new Error("Oversized app metadata");
      return readFileSync(filename, "utf8");
    });
  const home = options.home ?? homedir();
  const roots = ["/Applications", ...(home ? [`${home.replace(/\/+$/, "")}/Applications`] : [])];
  for (const root of roots) {
    try {
      const version = versionFromAntigravityPlist(
        read(`${root}/Antigravity.app/Contents/Info.plist`)
      );
      if (version) return version;
    } catch {
      /* An absent app keeps the existing release-feed fallback. */
    }
  }
  return null;
}
