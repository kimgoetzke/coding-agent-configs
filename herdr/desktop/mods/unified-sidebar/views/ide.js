import { appHome, readTextFile, shared, openOverlay } from "herdr";

// Shared preferences outlive an uninstall. Check the optional mod on each view's init.
export async function hasIDEIntegration() {
  try {
    return (await readTextFile(`${appHome()}/mods/ide-integration/mod.json`)) != null;
  } catch { return false; }
}

export function ideNames(installed) {
  const entries = installed && shared("ide-integration.v1");
  return Array.isArray(entries)
    ? entries.filter(e => e?.enabled === true && typeof e.name === "string" && e.name && e.executable && Array.isArray(e.args)).map(e => e.name)
    : [];
}

export function idePopup(cwd, options = {}) {
  openOverlay({ mod: "ide-integration", kind: "popup", width: 254, height: 340,
    props: { target: { cwd }, ...options } });
}
