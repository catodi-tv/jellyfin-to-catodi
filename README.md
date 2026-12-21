# jellyfin-to-catodi

Takes what the people of your household did on a [Jellyfin](https://jellyfin.org) server along to
[Catodi](https://github.com/catodi-tv/catodi) (films and series) and Catodi Music. It writes one file that both servers
can merge, also when they are already in use, and as often as you like while the servers run side by side.

It only reads from Jellyfin: every request is a GET. The API key is sent only in a header and is never printed.

## What moves

| From Jellyfin | To |
|---|---|
| People (names; e-mails if you add them, see step 3) | People in both apps. Someone who is already there (same e-mail, else same name) is used, not made twice |
| Watched films and episodes, play counts, the last play, resume points | Catodi |
| Favourite films and series | My list in Catodi (it has no favourites) |
| Playlists | Films and episodes to a Catodi playlist, tracks to a Catodi Music playlist, once each, for their owner |
| Favourite tracks, albums and artists | Favourites in Catodi Music |
| Played tracks with their counts | Listening history in Catodi Music |

**What does not move:** passwords, media files, libraries, posters and other metadata, collections, server settings,
parental limits, favourite episodes, seasons and people, and when each single play happened (only the last one is known).

Films, episodes and tracks are matched by their provider IDs (TMDB, IMDb, TVDB, MusicBrainz), then by file path.

## What it needs

- [git](https://git-scm.com) and [Bun](https://bun.sh) 1.4 or newer on any computer that reaches Jellyfin (Linux, macOS
  or WSL). Tested with Jellyfin 10.11.
- A Jellyfin API key, made by an administrator.
- Catodi or Catodi Music running, its libraries scanned.

## Steps

**1. Get the tool.** It uses Catodi's own code to check the file it writes, so it runs only inside a Catodi checkout,
in the folder `.local/jellyfin-to-catodi`:

```sh
git clone https://github.com/catodi-tv/catodi.git
cd catodi
bun install
git clone https://github.com/catodi-tv/jellyfin-to-catodi.git .local/jellyfin-to-catodi
cd .local/jellyfin-to-catodi
```

**2. Store the API key.** Make one in Jellyfin (Dashboard → API Keys), then paste it here; it is not shown (bash or zsh):

```sh
mkdir -p .local
printf 'API key: '; read -rs k; (umask 077; printf '%s\n' "$k" > .local/jellyfin-api-key); unset k; echo
```

**3. Optional: e-mails.** Jellyfin keeps none. With them Catodi finds people by e-mail first, and a person it creates can
sign in through your sign-in proxy at once. Write `.local/emails.json` and run `chmod 600 .local/emails.json`:

```json
{ "anna": "anna@example.org" }
```

The names are the Jellyfin user names, spelled exactly as there.

**4. Export.** Use the address you open Jellyfin with:

```sh
bun index.ts http://jellyfin.example:8096 user-state.json
```

It prints the counts per person. `user-state.json.unmatched.txt` lists what was left out because it has neither a provider ID
nor a file path. Both files say what people watched: keep them private.

**5. Dry run.** Copy `user-state.json` into the folder with Catodi's `compose.yaml` and run there:

```sh
docker compose exec -T catodi bun cli.js import --merge /dev/stdin --dry-run \
  --map /data/movies=/media/movies --map /data/tv=/media/series < user-state.json
```

Nothing is written; the report is exactly what the real run would do. `--map` says where a folder of Jellyfin's is on
Catodi's side (both as the servers see them, inside their containers): repeat it per folder, leave it out when the
paths are the same. Paths of a Jellyfin on Windows are not used; there only provider IDs match.

In the report, `new` is what gets written, `kept` is where Catodi already has something newer, and `unresolved` waits for a
film or track that is not in the library yet.

**6. Import into Catodi.** The same without `--dry-run`:

```sh
docker compose exec -T catodi bun cli.js import --merge /dev/stdin \
  --map /data/movies=/media/movies --map /data/tv=/media/series < user-state.json
```

**7. Import into Catodi Music.** The same file; each server takes its part. In the folder with `compose.music.yaml`, first
with `--dry-run`, then without:

```sh
docker compose -f compose.music.yaml exec -T catodi-music bun cli.js import --merge /dev/stdin --dry-run \
  --map /data/music=/media/music < user-state.json
```

**8. Let new people in.** The report names everyone who has no way to sign in yet. Make each a recovery link in Admin →
People; it signs them in and lets them set a password.

## Run it again

Repeat steps 4 to 7 whenever you like, with the same `--map`. Only what changed on Jellyfin since is added: nothing is
imported twice, and nothing is ever removed or unwatched in Catodi. Something you deleted in Catodi stays deleted.
For a newer Catodi, run `git pull && bun install` in the `catodi` folder and `git pull` here.

When you are done, delete the API key in Jellyfin, `.local/` in this folder and the exported files. The rules in full are in Catodi's
[merge spec](https://github.com/catodi-tv/catodi/blob/main/core/backup/merge-spec.md).

## Working on it

```sh
bun test          # the exporter only sends GET, the key is never in a URL
bun e2e/run.ts    # everything, against a throwaway Jellyfin
```

The end-to-end check needs Docker, ffmpeg, a free port 8096 and a throwaway Postgres:

```sh
docker run -d --rm --name j2c-test-pg -p 127.0.0.1:55432:5432 \
  -e POSTGRES_USER=catodi -e POSTGRES_PASSWORD=catodi -e POSTGRES_DB=catodi pgvector/pgvector:pg17
```

(or another one in `TEST_DATABASE_URL`). It generates tiny media files, starts and fills a Jellyfin, exports, merges into
an empty Catodi and Catodi Music database, does it all a second time and checks that nothing changes.

## Licence

[AGPL-3.0-or-later](LICENSE), like Catodi. Not affiliated with the Jellyfin project.
