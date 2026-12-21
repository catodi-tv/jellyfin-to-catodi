// The end-to-end check against a throwaway Jellyfin from the official image (never a live server), re-runnable:
//   bun e2e/run.ts
// Needs docker, ffmpeg and a throwaway Postgres with pgvector at TEST_DATABASE_URL (README.md).
// Generated media → Jellyfin container (catodi-jf-export-jellyfin, on localhost:8096) → seed →
// export (GET only) → on a throwaway Catodi and Catodi Music database each: the same titles and tracks, then
// `import --merge --dry-run` (expected counts, nothing written), `import --merge`, a second export and merge (all
// unchanged, every table identical). The container, its config and the databases are removed at the end; the
// files and the log stay in catodi/.artifacts/jf-export/.
import { $, SQL } from "bun";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { registry } from "../../../core/kernel/index.ts";
import { openDb } from "../../../core/kernel/db/index.ts";
import { MODULES as VIDEO } from "../../../servers/catodi/app.ts";
import { MODULES as MUSIC } from "../../../servers/music/app.ts";
import { exportState } from "../export.ts";
import { jellyfin } from "../jellyfin.ts";
import { seed } from "./seed.ts";

const CATODI = resolve(import.meta.dir, "../../..");
const OUT = join(CATODI, ".artifacts/jf-export");
const TMP = join(OUT, "tmp");
const IMAGE = "jellyfin/jellyfin:10.11.11";
const NAME = "catodi-jf-export-jellyfin";
const URL = "http://127.0.0.1:8096";
const PG_URL = process.env.TEST_DATABASE_URL ?? "postgres://catodi:catodi@127.0.0.1:55432/catodi";
/** The same server with another database. */
const pgUrl = (db: string) => Object.assign(new globalThis.URL(PG_URL), { pathname: `/${db}` }).href;
const MAP = ["--map", "/media=/srv/media"];
const pg = new SQL(PG_URL);
const fail = (msg: string): never => {
  throw new Error(msg);
};

async function cleanup() {
  await $`docker rm -f ${NAME}`.quiet().nothrow();
  for (const db of ["jf_export_video", "jf_export_music"]) await pg.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  rmSync(TMP, { recursive: true, force: true });
}

/** Every request the exporter sends, by method: it must only ever GET. */
const methods = new Set<string>();
const spy = ((url: string, init?: RequestInit) => {
  methods.add(init?.method ?? "GET");
  return fetch(url, init);
}) as typeof fetch;

async function exportTo(file: string, key: string) {
  const { state, unmatched } = await exportState(jellyfin(URL, key, spy));
  writeFileSync(file, JSON.stringify(state, null, 2));
  // Every playlist once, under its owner; the untagged track by its path; nothing left out.
  const lists = state.people.flatMap((p) => [...(p.video?.playlists ?? []), ...(p.music?.playlists ?? [])].map((l) => `${p.name}:${l.name}`));
  if (lists.sort().join() !== "Anna:Anna's mix,Robin:Morning,Robin:Movie night") fail(`playlists: ${lists.join(", ")}`);
  const song4 = state.people.find((p) => p.name === "Robin")?.music?.plays.find((x) => x.ref.some((r) => r.endsWith("04 - Song 4.flac")));
  if (song4?.ref.join() !== "path:/media/music/Test Artist/Test Album/04 - Song 4.flac") fail(`Song 4: ${song4?.ref}`);
  if (unmatched.length) fail(`left out: ${unmatched.join(", ")}`);
}

// What the seed did, as the merge must count it on the first run.
const EXPECTED = {
  catodi: { "video.play": 5, "video.myList": 3, "video.playlist": 1, "video.entry": 2 },
  // Song 4 has no MusicBrainz tags: it matches by its path, through --map. Anna's public playlist is hers alone.
  music: { "music.play": 4, "music.favourite": 3, "music.playlist": 2, "music.entry": 4 },
};
const TABLES = {
  catodi: ["person", "profile", "play_state", "play_event", "list", "list_entry", "state_merge"],
  music: ["person", "profile", "music_play", "music_taste", "music_playlist", "music_playlist_item", "state_merge"],
};

/** The same library on Catodi's side, under /srv/media (the merge maps /media there). */
async function library(s: Awaited<ReturnType<typeof openDb>>["sql"], server: "catodi" | "music") {
  await s`INSERT INTO person (id, name, language, email, created_at) VALUES ('us_01kav9ft00b9d5mpjtb9d5mpjt', 'Robin', 'en', NULL, now())`;
  await s`INSERT INTO profile (id, person_id, name, kids_max_age, audio_languages, subtitle_languages, subtitle_mode, chips, created_at)
    VALUES ('pr_01kav9ft00b9d5mpjtb9d5mpjt', 'us_01kav9ft00b9d5mpjtb9d5mpjt', 'Robin', NULL, '["en"]', '[]', 'off', '[]', now())`;
  await s`INSERT INTO identity (person_id, kind, subject, created_at) VALUES ('us_01kav9ft00b9d5mpjtb9d5mpjt', 'password', '', now())`;
  await s`INSERT INTO library (id, name, created_at) VALUES ('lb_1', 'Media', now())`;
  const file = (id: string, path: string, item: string | null) =>
    s`INSERT INTO media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, item_id, added_at, seen_at)
      VALUES (${id}, 'lb_1', ${path}, 1, now(), 1, ${id}, ${id}, ${item}, now(), now())`;
  if (server === "catodi") {
    // The Matrix by its TMDB key, Big Buck Bunny by the IMDb ID the enrich stored, the show by its TMDB ID.
    await s`INSERT INTO title (id, kind, added_at) VALUES ('ti_matrix', 'movie', now()), ('ti_bbb', 'movie', now()), ('ti_got', 'series', now())`;
    await s`INSERT INTO id_key (kind, key, id) VALUES ('ti', 'tmdb:movie:603', 'ti_matrix')`;
    await s`INSERT INTO external_id (owner, source, value) VALUES ('ti_bbb', 'imdb', 'tt1254207'), ('ti_got', 'tmdb', 'tv:900002')`;
    await s`INSERT INTO season (id, title_id, number) VALUES ('se_1', 'ti_got', 1)`;
    await s`INSERT INTO item (id, title_id, season_id, kind, number, added_at) VALUES
      ('it_matrix', 'ti_matrix', NULL, 'movie', NULL, now()), ('it_bbb', 'ti_bbb', NULL, 'movie', NULL, now()),
      ('it_e1', 'ti_got', 'se_1', 'episode', 1, now()), ('it_e2', 'ti_got', 'se_1', 'episode', 2, now()),
      ('it_e3', 'ti_got', 'se_1', 'episode', 3, now())`;
    await file("mf_1", "/srv/media/movies/The Matrix (1999) [tmdbid-603]/The Matrix (1999).mkv", "it_matrix");
  } else {
    await s`INSERT INTO artist (id, name, sort_name, mbid, search) VALUES ('ar_1', 'Test Artist', 'Test Artist', NULL, 'test artist')`;
    await s`INSERT INTO album (id, title, sort_title, added_at, mbid, search)
      VALUES ('al_1', 'Test Album', 'Test Album', now(), '22222222-2222-4222-8222-222222222222', 'test album')`;
    for (const n of [1, 2, 3, 4]) {
      const path = `/srv/media/music/Test Artist/Test Album/0${n} - Song ${n}.flac`;
      await file(`mf_${n}`, path, null);
      // Songs 3 and 4 have no MusicBrainz ID here: they match by their file.
      const mbid = n >= 3 ? null : `1111111${n}-1111-4111-8111-111111111111`;
      await s`INSERT INTO track (id, file_id, album_id, title, sort_title, duration_ms, codec, lossless, sample_rate, read_path,
        read_size, read_mtime, rules, mbid, album_tags, untagged, search) VALUES (${`tr_${n}`}, ${`mf_${n}`}, 'al_1', ${`Song ${n}`},
        ${`Song ${n}`}, 30000, 'flac', true, 44100, ${path}, 1, now(), 'r', ${mbid}, '{}', '{}', ${`song ${n}`})`;
    }
  }
}

/** The CLI's report lines → counts per kind. */
function counts(out: string) {
  const r: Record<string, { new: number; unchanged: number; kept: number; unresolved: number }> = {};
  for (const m of out.matchAll(/^(\w+\.\w+): (\d+) new, (\d+) unchanged, (\d+) kept \(Catodi newer\), (\d+) unresolved/gm))
    r[m[1] as string] = { new: +(m[2] as string), unchanged: +(m[3] as string), kept: +(m[4] as string), unresolved: +(m[5] as string) };
  return r;
}

async function server(name: "catodi" | "music", files: [string, string], log: (s: string) => void) {
  const db = `jf_export_${name === "catodi" ? "video" : "music"}`;
  await pg.unsafe(`CREATE DATABASE ${db}`);
  const url = pgUrl(db);
  const migrations = join(CATODI, "servers", name, "migrations");
  const d = await openDb(url, registry(name === "catodi" ? VIDEO : MUSIC).schema, { max: 1, migrations });
  await library(d.sql, name);
  const snapshot = async () =>
    Object.fromEntries(
      await Promise.all(
        TABLES[name].map(async (t) => [
          t,
          (await d.sql.unsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0],
        ]),
      ),
    );
  const merge = async (file: string, dry: boolean) => {
    const env = { ...process.env, DATABASE_URL: url, CATODI_MIGRATIONS: migrations };
    const p = await $`bun ${join(CATODI, "servers", name, "cli.ts")} import --merge ${file} ${dry ? ["--dry-run"] : []} ${MAP}`
      .env(env)
      .quiet();
    const text = p.stdout.toString();
    log(`--- ${name}: import --merge ${file.split("/").pop()}${dry ? " --dry-run" : ""}\n${text}`);
    return counts(text);
  };
  try {
    const empty = await snapshot();
    const dry = await merge(files[0], true);
    for (const [kind, n] of Object.entries(EXPECTED[name]))
      if (dry[kind]?.new !== n || dry[kind]?.unresolved) fail(`${name} dry run ${kind}: ${JSON.stringify(dry[kind])}, expected ${n} new`);
    if (JSON.stringify(await snapshot()) !== JSON.stringify(empty)) fail(`${name}: the dry run wrote something`);
    const first = await merge(files[0], false);
    if (JSON.stringify(first) !== JSON.stringify(dry)) fail(`${name}: the real run differs from its dry run`);
    const after = await snapshot();
    const again = await merge(files[1], false);
    for (const [kind, n] of Object.entries(again))
      if (n.new || n.kept || n.unresolved) fail(`${name} second run ${kind}: ${JSON.stringify(n)}`);
    if (JSON.stringify(await snapshot()) !== JSON.stringify(after)) fail(`${name}: the second run changed rows`);
    const rows = Object.fromEntries(Object.entries(after).map(([t, v]) => [t, (v as { n: number }).n]));
    log(`${name} OK: dry run ${JSON.stringify(Object.fromEntries(Object.entries(dry).map(([k, v]) => [k, v.new])))}; rows ${JSON.stringify(rows)}; second run all unchanged`);
  } finally {
    await d.close();
  }
}

const lines: string[] = [];
const log = (s: string) => {
  lines.push(s);
  console.log(s);
};
try {
  await cleanup();
  mkdirSync(join(TMP, "config"), { recursive: true });
  mkdirSync(join(TMP, "cache"), { recursive: true });
  await $`${join(import.meta.dir, "media.sh")} ${join(OUT, "media")}`;
  // Inside a container (a dev container with the host's Docker) localhost is this container's own network.
  const net = existsSync("/.dockerenv")
    ? ["--network", `container:${(await $`hostname`.text()).trim()}`]
    : ["-p", "127.0.0.1:8096:8096"];
  const uid = `${process.getuid?.()}:${process.getgid?.()}`;
  await $`docker run -d --name ${NAME} ${net} --user ${uid} -v ${TMP}/config:/config -v ${TMP}/cache:/cache -v ${OUT}/media:/media:ro ${IMAGE}`.quiet();
  const key = await seed(URL);
  const files: [string, string] = [join(OUT, "user-state.json"), join(OUT, "user-state-2.json")];
  await exportTo(files[0], key);
  await exportTo(files[1], key);
  if ([...methods].join() !== "GET") fail(`the exporter sent ${[...methods].join(", ")}`);
  log(`exporter: only GET (${IMAGE})`);
  await server("catodi", files, log);
  await server("music", files, log);
  log("PASS");
} catch (e) {
  log(`FAIL: ${(e as Error).message} ${(e as { stderr?: Buffer }).stderr?.toString() ?? ""}`);
  process.exitCode = 1;
} finally {
  await $`docker logs ${NAME}`.quiet().nothrow().then((p) => writeFileSync(join(OUT, "jellyfin.log"), p.stdout.toString() + p.stderr.toString()));
  writeFileSync(join(OUT, "run.log"), `${lines.join("\n")}\n`);
  await cleanup();
  await pg.close();
}
