// A Jellyfin server's per-person data as a Catodi user-state file (../../core/backup/merge-spec.md), for
// `import --merge` on Catodi (`video`) and Catodi Music (`music`). Refs are provider keys, strongest first, then the
// file path. The file is checked with Catodi's own validator before it is returned, so it cannot drift.
import { readStateFile, STATE_FORMAT, type StateFile } from "../../core/backup/merge.ts";
import { all, type Get, type Row } from "./jellyfin.ts";

/** The source name in Catodi's merge ledger: the same on every run. */
export const SOURCE = "jellyfin";
const FIELDS = "ProviderIds,Path,DateCreated";
/** When the server has no date: a fixed old time, so every run gives the same fact. */
const NO_DATE = "2000-01-01T00:00:00.000Z";

const ids = (r: Row): Record<string, string> =>
  Object.fromEntries(Object.entries(r.ProviderIds ?? {}).flatMap(([k, v]) => (v ? [[k.toLowerCase(), String(v)]] : [])));
const refs = (...r: (string | false | null | undefined)[]) => [...new Set(r.filter((x): x is string => !!x))].slice(0, 10);
const path = (r: Row) => typeof r.Path === "string" && r.Path.startsWith("/") && `path:${r.Path}`;
const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const lastPlayed = (r: Row) => date(r.UserData?.LastPlayedDate) ?? date(r.DateCreated) ?? NO_DATE;

/** A film or show by TMDB, IMDb, TVDB. */
function titleRefs(r: Row, show: boolean) {
  const p = ids(r);
  return refs(
    p.tmdb && `tmdb:${show ? "tv" : "movie"}:${p.tmdb}`,
    p.imdb && `imdb:${p.imdb}`,
    p.tvdb && `tvdb:${show ? "series" : "movie"}:${p.tvdb}`,
  );
}
const mb = (r: Row, ...keys: string[]) => keys.map((k) => ids(r)[k] && `mbid:${ids(r)[k]}`);

/**
 * A playlist's owner. Jellyfin's playlist details need a user session (an API key gets HTTP 400), so: the person who
 * sees it and may delete it, preferring one who may not delete library content (for them that means they own it). An
 * admin who owns a list others see ties with the other admins: then the first in the server's user order (and with
 * no one who may delete it, the first who sees it), so every playlist lands exactly once.
 */
export function owners(users: Row[], seen: Map<string, { userId: string; canDelete: boolean }[]>): Map<string, string> {
  const deleter = new Set(users.filter((u) => u.Policy?.IsAdministrator || u.Policy?.EnableContentDeletion).map((u) => String(u.Id)));
  const order = users.map((u) => String(u.Id));
  const out = new Map<string, string>();
  for (const [id, by] of seen) {
    const can = by.filter((x) => x.canDelete).map((x) => x.userId);
    const viewers = by.map((x) => x.userId);
    const pick = can.find((u) => !deleter.has(u)) ?? order.find((u) => can.includes(u)) ?? order.find((u) => viewers.includes(u));
    if (pick) out.set(id, pick);
  }
  return out;
}

/**
 * The user-state file, and what is left out (no provider ID and no file path, so nothing to match it by). `emails`
 * maps a username to the person's e-mail (Jellyfin keeps none), so Catodi finds them by e-mail first.
 */
export async function exportState(
  get: Get,
  now = new Date(),
  emails: Record<string, string | null> = {},
): Promise<{ state: StateFile; unmatched: string[] }> {
  const unmatched = new Set<string>();
  const known = (r: Row, ref: string[]) => {
    if (!ref.length) unmatched.add(`${r.Type} ${r.Path ?? r.Name}`);
    return ref;
  };
  const trackRefs = (r: Row) => known(r, refs(...mb(r, "musicbrainzrecording", "musicbrainztrack"), path(r)));
  const shows = new Map<string, Promise<Row | undefined>>();
  const show = (id: string) => {
    if (!shows.has(id)) shows.set(id, get("/Items", { ids: id, fields: FIELDS }).then((p) => p.Items?.[0]));
    return shows.get(id) as Promise<Row | undefined>;
  };
  /** A film or an episode (an episode by its show and number, or by TMDB's episode ID). */
  const itemRefs = async (r: Row) => known(r, await videoRefs(r));
  const videoRefs = async (r: Row) => {
    if (r.Type === "Movie") return refs(...titleRefs(r, false), path(r));
    if (r.Type !== "Episode") return [];
    const s = r.ParentIndexNumber;
    const e = r.IndexNumber;
    const series = Number.isInteger(s) && Number.isInteger(e) && r.SeriesId ? await show(r.SeriesId) : undefined;
    return refs(
      ...(series ? titleRefs(series, true).map((t) => `${t}:s${s}e${e}`) : []),
      ids(r).tmdb && `tmdb:episode:${ids(r).tmdb}`,
      path(r),
    );
  };

  const users: Row[] = await get("/Users");
  // Who sees which playlist: a public or shared one shows up for many people but is exported once, for its owner.
  const seen = new Map<string, { userId: string; canDelete: boolean }[]>();
  for (const u of users)
    for (const p of await all(get, "/Items", { userId: String(u.Id), recursive: true, includeItemTypes: "Playlist", fields: "CanDelete" }))
      seen.set(String(p.Id), [...(seen.get(String(p.Id)) ?? []), { userId: String(u.Id), canDelete: p.CanDelete === true }]);
  const owner = owners(users, seen);

  const people: Row[] = [];
  for (const u of users) {
    const userId = String(u.Id);
    const items = (includeItemTypes: string, filters: string) =>
      all(get, "/Items", { userId, recursive: true, includeItemTypes, filters, fields: FIELDS, enableUserData: true });
    const video = { plays: [] as Row[], myList: [] as Row[], playlists: [] as Row[] };
    const music = { plays: [] as Row[], favourites: [] as Row[], ratings: [], follows: [], playlists: [] as Row[] };

    // Watch state: one fact per first ref (two copies of a film: the watched one, else the first).
    const plays = new Map<string, Row>();
    for (const r of [...(await items("Movie,Episode", "IsPlayed")), ...(await items("Movie,Episode", "IsResumable"))]) {
      const ref = await itemRefs(r);
      const ud = r.UserData ?? {};
      if (!ref.length || plays.get(ref[0] as string)?.watched) continue;
      const at = lastPlayed(r);
      plays.set(ref[0] as string, {
        ref,
        watched: ud.Played === true,
        ...(ud.Played ? { watchedAt: at } : {}),
        playCount: Number(ud.PlayCount) || 0,
        positionSeconds: ud.Played ? 0 : Math.round(Number(ud.PlaybackPositionTicks ?? 0) / 1e7),
        updatedAt: at,
      });
    }
    video.plays = [...plays.values()];

    // Favourites: films and shows to My list (Catodi Video has no favourites), music to Catodi Music's favourites.
    const onList = new Set<string>();
    for (const r of await items("Movie,Series", "IsFavorite")) {
      const ref = known(r, r.Type === "Series" ? titleRefs(r, true) : refs(...titleRefs(r, false), path(r)));
      if (!ref.length || onList.has(ref[0] as string)) continue;
      onList.add(ref[0] as string);
      video.myList.push({ ref });
    }
    for (const r of await items("Audio", "IsFavorite"))
      if (trackRefs(r).length) music.favourites.push({ kind: "track", ref: trackRefs(r) });
    for (const r of await items("MusicAlbum", "IsFavorite")) {
      // An album has no file of its own: one of its tracks stands for it.
      const [t] = (await get("/Items", { userId, parentId: r.Id, recursive: true, includeItemTypes: "Audio", fields: "Path", limit: 1 })).Items ?? [];
      const ref = known(r, refs(...mb(r, "musicbrainzalbum"), t && path(t)));
      if (ref.length) music.favourites.push({ kind: "album", ref });
    }
    for (const r of (await get("/Artists", { userId, filters: "IsFavorite", fields: FIELDS })).Items ?? [])
      music.favourites.push({ kind: "artist", ref: refs(...mb(r, "musicbrainzartist"), r.Name && `name:${r.Name}`) });

    // Played tracks: Catodi Music turns a count of n into n listens at the last play.
    for (const r of await items("Audio", "IsPlayed"))
      if (trackRefs(r).length)
        music.plays.push({ ref: trackRefs(r), playCount: Math.max(1, Number(r.UserData?.PlayCount) || 1), lastPlayedAt: lastPlayed(r) });

    // The person's own playlists: films and episodes to a video playlist, tracks to a music one, keyed by the ID.
    for (const p of await all(get, "/Items", { userId, recursive: true, includeItemTypes: "Playlist" })) {
      if (owner.get(String(p.Id)) !== userId) continue;
      const v: { ref: string[] }[] = [];
      const m: { ref: string[] }[] = [];
      for (const e of await all(get, `/Playlists/${p.Id}/Items`, { userId, fields: FIELDS })) {
        if (e.Type === "Audio") {
          if (trackRefs(e).length) m.push({ ref: trackRefs(e) });
          continue;
        }
        const ref = await itemRefs(e);
        if (ref.length && !v.some((x) => x.ref[0] === ref[0])) v.push({ ref }); // a video list holds an item once
      }
      const name = String(p.Name ?? "Playlist").trim().slice(0, 60) || "Playlist";
      if (v.length) video.playlists.push({ key: String(p.Id), name, entries: v.slice(0, 5000) });
      if (m.length) music.playlists.push({ key: String(p.Id), name, entries: m.slice(0, 5000) });
    }
    const email = emails[String(u.Name)];
    people.push({ key: userId, name: String(u.Name).trim().slice(0, 40), ...(email ? { email } : {}), video, music });
  }
  const state = readStateFile({ format: STATE_FORMAT, version: 1, source: SOURCE, exportedAt: now.toISOString(), people });
  return { state, unmatched: [...unmatched].sort() };
}
