import {
  existsSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const directoryLink = process.platform === "win32" ? "junction" : "dir";

const profilePrefix = ".codebit-profile-";

function linkEntries(source: string, target: string, omitted: string[]) {
  mkdirSync(target, { recursive: true });
  if (!existsSync(source)) return;
  for (const name of readdirSync(source)) {
    if (omitted.includes(name.toLowerCase()) || name.startsWith(profilePrefix))
      continue;
    const original = join(source, name);
    const child = relative(original, target);
    if (
      child === "" ||
      (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`))
    )
      continue;
    const path = join(target, name);
    const stat = statSync(original, { throwIfNoEntry: false });
    if (stat?.isDirectory()) symlinkSync(original, path, directoryLink);
    else if (stat?.isFile()) {
      try {
        linkSync(original, path);
      } catch {
        symlinkSync(original, path);
      }
    }
  }
}

// Give this process its own customization directory while sharing the CLI's
// existing authentication, settings, skills and conversation storage.
export function prepareAntigravityProfile(source: string, target: string) {
  const appData = join(source, "antigravity-cli");
  mkdirSync(appData, { recursive: true });
  // Keep file links and the CLI's relative --app-data-dir on the same drive,
  // even if Codebit's data directory was moved to another drive.
  const profile = isAbsolute(relative(source, target))
    ? mkdtempSync(join(source, profilePrefix))
    : target;
  try {
    linkEntries(source, profile, ["config", "antigravity-cli"]);
    const original = join(source, "config");
    const config = join(profile, "config");
    linkEntries(original, config, ["plugins", "plugins.json"]);
    const plugins = join(original, "plugins");
    const manifest = join(original, "plugins.json");
    // The CLI's plugin scan skips directory junctions. Point its discovery
    // manifest at the user's plugins and inherit their existing manifest.
    writeFileSync(
      join(config, "plugins.json"),
      JSON.stringify({
        entries: [
          ...(profile === target
            ? []
            : [{ path: join(target, "config", "plugins", "codebit") }]),
          ...(existsSync(plugins)
            ? [{ path: plugins, exclude: ["codebit"] }]
            : []),
        ],
        inherits: existsSync(manifest) ? [{ path: manifest }] : [],
      }),
    );
    return { profile, appData };
  } catch (error) {
    if (profile !== target) rmSync(profile, { recursive: true, force: true });
    throw error;
  }
}

const legacyLinks = new Map<string, { cwd: string; refs: number }>();

// The CLI merges stored workspaces into session/load and can retain a deleted
// Codebit plugin as the command CWD. Keep that recorded UUID usable for the
// lifetime of the resumed process by pointing it at the real workspace.
export function linkLegacyWorkspace(
  storedCwd: unknown,
  profile: string,
  cwd: string,
) {
  if (typeof storedCwd !== "string") return;
  let path: string;
  try {
    const uri = /^\/[a-z]:\//i.test(storedCwd)
      ? `file://${storedCwd}`
      : storedCwd;
    path = uri.startsWith("file:") ? fileURLToPath(uri) : uri;
  } catch {
    return;
  }
  if (!isAbsolute(path)) return;
  const root = dirname(profile);
  const name = relative(root, path);
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(name)) return;
  path = join(root, name);
  let link = legacyLinks.get(path);
  if (!link) {
    if (existsSync(path)) return;
    symlinkSync(cwd, path, directoryLink);
    link = { cwd, refs: 0 };
    legacyLinks.set(path, link);
  }
  if (relative(link.cwd, cwd) !== "") return;
  link.refs++;
  return {
    path,
    release: () => {
      if (--link.refs) return;
      legacyLinks.delete(path);
      try {
        if (relative(readlinkSync(path), cwd) === "") unlinkSync(path);
      } catch {}
    },
  };
}
