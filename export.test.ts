// The exporter only ever GETs, and the key is only in the Authorization header. (The real check is e2e/run.ts.)
import { expect, test } from "bun:test";
import { exportState } from "./export.ts";
import { jellyfin } from "./jellyfin.ts";

test("only GET requests, the key never in a URL", async () => {
  const sent: { method: string; url: string; auth: string }[] = [];
  const stub = (async (url: string, init?: RequestInit) => {
    sent.push({ method: init?.method ?? "GET", url, auth: String((init?.headers as Record<string, string>).authorization) });
    const path = new URL(url).pathname;
    const body =
      path === "/Users"
        ? [{ Id: "u1", Name: "Anna" }]
        : path === "/Items" && url.includes("IsPlayed") && url.includes("Movie")
          ? { Items: [{ Type: "Movie", ProviderIds: { Tmdb: "603" }, UserData: { Played: true, PlayCount: 2 } }] }
          : { Items: [] };
    return Response.json(body);
  }) as typeof fetch;
  const { state } = await exportState(jellyfin("http://jf", "secretkey123", stub), new Date(), { Anna: "anna@example.org" });
  expect(state.people[0]?.email).toBe("anna@example.org");
  expect(state.people[0]?.video?.plays[0]).toMatchObject({ ref: ["tmdb:movie:603"], watched: true, playCount: 2 });
  expect(sent.length).toBeGreaterThan(5);
  expect(new Set(sent.map((s) => s.method))).toEqual(new Set(["GET"]));
  expect(sent.every((s) => !s.url.includes("secretkey123") && s.auth.includes("secretkey123"))).toBe(true);
});

test("a playlist goes to its owner only", async () => {
  const { owners } = await import("./export.ts");
  const users = [
    { Id: "admin", Policy: { IsAdministrator: true } },
    { Id: "anna", Policy: {} },
    { Id: "carla", Policy: {} },
    { Id: "admin2", Policy: { IsAdministrator: true } },
  ];
  const seen = new Map([
    ["annas", [{ userId: "admin", canDelete: true }, { userId: "anna", canDelete: true }, { userId: "carla", canDelete: false }]],
    ["admins", [{ userId: "admin2", canDelete: true }, { userId: "admin", canDelete: true }, { userId: "anna", canDelete: false }]],
    ["nobody", [{ userId: "carla", canDelete: false }, { userId: "anna", canDelete: false }]],
  ]);
  expect(Object.fromEntries(owners(users, seen))).toEqual({ annas: "anna", admins: "admin", nobody: "anna" });
});
