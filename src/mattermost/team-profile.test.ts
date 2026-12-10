import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import { patchTeamProfile, readTeamProfile } from "./team-profile.ts";

const id = "t".repeat(26);
const signal = new AbortController().signal;
const path = `https://mm.example.test/chat/api/v4/teams/${id}`;
const team = {
  id,
  display_name: "New name",
  description: "",
  delete_at: 0,
  invite_id: "i".repeat(26),
};

function fixture() {
  const fetchApi = vi.fn<NonNullable<Configuration["fetchApi"]>>();
  const api = new TeamsApi(
    new Configuration({
      basePath: "https://mm.example.test/chat",
      accessToken: "account-token",
      fetchApi,
    }),
  );
  return { api, fetchApi };
}

test("reads only the requested active team's public profile fields", async () => {
  const { api, fetchApi } = fixture();
  fetchApi
    .mockResolvedValueOnce(Response.json(team))
    .mockResolvedValueOnce(Response.json({ ...team, delete_at: 100 }))
    .mockResolvedValueOnce(Response.json({ ...team, id: "s".repeat(26) }));
  await expect(readTeamProfile(api, id, signal)).resolves.toEqual({
    displayName: "New name",
    description: "",
  });
  expect(fetchApi.mock.calls[0]?.[0]).toBe(path);
  await expect(readTeamProfile(api, id, signal)).resolves.toBeNull();
  await expect(readTeamProfile(api, id, signal)).rejects.toThrow(TypeError);
});

test("clears the description through the signed partial request", async () => {
  const { api, fetchApi } = fixture();
  fetchApi.mockResolvedValueOnce(Response.json(team));
  const fields = { description: "", inviteId: "x".repeat(26) };
  await expect(patchTeamProfile(api, id, fields, signal)).resolves.toEqual({
    kind: "applied",
    profile: { displayName: "New name", description: "" },
  });
  const [url, init] = fetchApi.mock.calls[0];
  expect(url).toBe(`${path}/patch`);
  expect(init?.method).toBe("PUT");
  expect(new Headers(init?.headers).get("Authorization")).toBe(
    "Bearer account-token",
  );
  expect(JSON.parse(String(init?.body))).toEqual({ description: "" });
  expect(fetchApi).toHaveBeenCalledOnce();
});

test("keeps a write without an exact response unconfirmed and reports a signed refusal", async () => {
  const { api, fetchApi } = fixture();
  fetchApi
    .mockResolvedValueOnce(Response.json({ ...team, id: "s".repeat(26) }))
    .mockResolvedValueOnce(
      Response.json(
        { id: "api.context.permissions.app_error", status_code: 403 },
        { status: 403 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { id: "api.context.request_timeout.app_error" },
        { status: 408 },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(
    patchTeamProfile(api, id, { displayName: "Name" }, signal),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(
    patchTeamProfile(api, id, { displayName: "Name" }, signal),
  ).resolves.toMatchObject({ kind: "refused", refusal: { status: 403 } });
  await expect(
    patchTeamProfile(api, id, { displayName: "Name" }, signal),
  ).resolves.toEqual({ kind: "unconfirmed" });
  await expect(
    patchTeamProfile(api, id, { displayName: "Name" }, signal),
  ).resolves.toEqual({ kind: "unauthorized" });
  expect(fetchApi).toHaveBeenCalledTimes(4);
});

test("rejects empty or oversized writes and cancelled requests before dispatch", async () => {
  const { api, fetchApi } = fixture();
  for (const fields of [
    {},
    { displayName: " " },
    { displayName: "я".repeat(65) },
    { description: "я".repeat(128) },
  ]) {
    await expect(patchTeamProfile(api, id, fields, signal)).rejects.toThrow(
      TypeError,
    );
  }
  const cancelled = AbortSignal.abort();
  await expect(
    patchTeamProfile(api, id, { description: "" }, cancelled),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchApi).not.toHaveBeenCalled();
});
