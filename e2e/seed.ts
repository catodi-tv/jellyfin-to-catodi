// Seeds the throwaway test Jellyfin (e2e/run.ts only; any method is fine here, the exporter itself only GETs):
// wizard, an API key, two people, the three libraries, then watched, in-progress and favourite items and playlists.
//   seed(url) → the API key
const CLIENT = 'MediaBrowser Client="jf-seed", Device="seed", DeviceId="jf-seed", Version="1"';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function seed(url: string): Promise<string> {
  let token = "";
  // biome-ignore lint/suspicious/noExplicitAny: test scaffolding
  const api = async (method: string, path: string, body?: unknown): Promise<any> => {
    for (let i = 0; ; i++) {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: { "content-type": "application/json", authorization: token ? `${CLIENT}, Token="${token}"` : CLIENT },
        body: body === undefined ? undefined : JSON.stringify(body),
      }).catch(() => null);
      if ((!res || res.status === 503) && i < 90) {
        await sleep(2000); // still starting
        continue;
      }
      if (!res?.ok) throw new Error(`${method} ${path}: HTTP ${res?.status} ${await res?.text()}`);
      const text = await res.text();
      return text ? JSON.parse(text) : {};
    }
  };

  await api("POST", "/Startup/Configuration", { UICulture: "en-US", MetadataCountryCode: "US", PreferredMetadataLanguage: "en" });
  await api("GET", "/Startup/User");
  await api("POST", "/Startup/User", { Name: "Robin", Password: "test-only" });
  await api("POST", "/Startup/Complete");
  token = (await api("POST", "/Users/AuthenticateByName", { Username: "Robin", Pw: "test-only" })).AccessToken;
  await api("POST", "/Auth/Keys?app=jf-export-test");
  const key = ((await api("GET", "/Auth/Keys")).Items as { AppName: string; AccessToken: string }[]).find(
    (k) => k.AppName === "jf-export-test",
  )?.AccessToken as string;

  const users: Record<string, string> = { Robin: (await api("GET", "/Users"))[0].Id };
  users.Anna = (await api("POST", "/Users/New", { Name: "Anna", Password: "test-only" })).Id;

  const local = (types: string[]) => ({
    LibraryOptions: { TypeOptions: types.map((Type) => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) },
  });
  for (const [name, type, path, types] of [
    ["Films", "movies", "/media/movies", ["Movie"]],
    ["Shows", "tvshows", "/media/tv", ["Series", "Season", "Episode"]],
    ["Music", "music", "/media/music", ["MusicArtist", "MusicAlbum", "Audio"]],
  ] as const)
    await api(
      "POST",
      `/Library/VirtualFolders?name=${name}&collectionType=${type}&paths=${encodeURIComponent(path)}&refreshLibrary=false`,
      local([...types]),
    );
  await api("POST", "/Library/Refresh");
  type Item = { Id: string; Name: string };
  const list = async (types: string) =>
    (await api("GET", `/Items?userId=${users.Robin}&recursive=true&includeItemTypes=${types}`)).Items as Item[];
  for (let i = 0; (await list("Movie,Episode,Audio")).length < 9; i++) {
    if (i > 90) throw new Error("the scan did not find the 9 media files");
    await sleep(2000);
  }
  await sleep(3000);
  const all = await list("Movie,Series,Episode,Audio,MusicAlbum");
  const id = (name: string) => {
    const hit = all.find((x) => x.Name === name);
    if (!hit) throw new Error(`no item ${name}: ${all.map((x) => x.Name).join(", ")}`);
    return hit.Id;
  };
  const artist = ((await api("GET", `/Artists?userId=${users.Robin}`)).Items as Item[]).find((a) => a.Name === "Test Artist")?.Id;
  const ep = (n: number) => all.find((x) => x.Name.includes(`S01E0${n}`) || x.Name === `Episode ${n}`)?.Id ?? id(`Episode ${n}`);

  const played = (u: string, item: string) => api("POST", `/UserPlayedItems/${item}?userId=${users[u]}`);
  const resume = (u: string, item: string, s: number) =>
    api("POST", `/UserItems/${item}/UserData?userId=${users[u]}`, { PlaybackPositionTicks: s * 1e7 });
  const fav = (u: string, item: string) => api("POST", `/UserFavoriteItems/${item}?userId=${users[u]}`);
  const playlist = (u: string, Name: string, MediaType: string, Ids: string[], IsPublic = false) =>
    api("POST", "/Playlists", { Name, Ids, UserId: users[u], MediaType, IsPublic });

  await played("Robin", id("The Matrix"));
  await played("Robin", ep(1));
  await resume("Robin", ep(2), 300);
  await fav("Robin", id("The Matrix"));
  await fav("Robin", id("Test Show"));
  await played("Robin", id("Song 1"));
  await played("Robin", id("Song 2"));
  await fav("Robin", id("Song 1"));
  await fav("Robin", id("Test Album"));
  if (artist) await fav("Robin", artist);
  await playlist("Robin", "Movie night", "Video", [id("The Matrix"), ep(3)]);
  await playlist("Robin", "Morning", "Audio", [id("Song 3"), id("Song 1"), id("Song 3")]);
  await played("Anna", id("Big Buck Bunny"));
  await resume("Anna", id("The Matrix"), 1200);
  await fav("Anna", id("Big Buck Bunny"));
  await played("Robin", id("Song 4")); // no MusicBrainz tags: by its file only
  await played("Anna", id("Song 3"));
  // Anna's public playlist: Robin sees it too, but it is Anna's and must land once.
  await playlist("Anna", "Anna's mix", "Audio", [id("Song 4"), id("Song 2")], true);
  return key;
}
