// bun index.ts <server url> [out file, default user-state.json]
// The API key comes only from .local/jellyfin-api-key next to this file (mode 600), never from the command line; it
// is never printed. E-mails, if any, come from .local/emails.json ({ "<username>": "<e-mail>" }, mode 600). What has
// neither a provider ID nor a file path is left out and listed in <out>.unmatched.txt.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportState } from "./export.ts";
import { jellyfin } from "./jellyfin.ts";

export function readKey(file: string): string {
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch {
    throw new Error(`no API key at ${file} (README.md)`);
  }
  if (mode & 0o077) throw new Error(`${file} is readable by others: chmod 600 ${file}`);
  return readFileSync(file, "utf8").trim();
}

if (import.meta.main) {
  const [url, out = "user-state.json"] = process.argv.slice(2);
  try {
    if (!url || !/^https?:\/\/[^/]/.test(url)) throw new Error("usage: bun index.ts <server url> [out.json]");
    const emailFile = join(import.meta.dir, ".local/emails.json");
    const emails = existsSync(emailFile) ? JSON.parse(readKey(emailFile)) : {};
    const { state, unmatched } = await exportState(
      jellyfin(url, readKey(join(import.meta.dir, ".local/jellyfin-api-key"))),
      new Date(),
      emails,
    );
    writeFileSync(out, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(`${out}.unmatched.txt`, unmatched.map((u) => `${u}\n`).join(""), { mode: 0o600 });
    for (const p of state.people) {
      const v = p.video;
      const m = p.music;
      const entries = (l: { entries: unknown[] }[] = []) => `${l.length} (${l.reduce((a, x) => a + x.entries.length, 0)} entries)`;
      console.log(
        `${p.name}: ${v?.plays.filter((x) => x.watched).length} watched, ${v?.plays.filter((x) => !x.watched).length} in progress, ` +
          `${v?.myList.length} on My list, playlists ${entries(v?.playlists)}; music: ${m?.favourites.length} favourites, ` +
          `${m?.plays.length} played tracks, playlists ${entries(m?.playlists)}`,
      );
    }
    console.log(`With an e-mail: ${state.people.filter((p) => p.email).length} of ${state.people.length}`);
    console.log(`Left out (no provider ID, no file path): ${unmatched.length}, in ${out}.unmatched.txt`);
    console.log(`Next, on each server: import --merge ${out} --dry-run [--map /jellyfin/folder=/catodi/folder]`);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
