import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import { readTeamIconVersion, removeTeamIcon } from "./team-icon-write.ts";

const teamId = "t".repeat(26);
const address = `https://chat.example.test/install/api/v4/teams/${teamId}`;
const signal = new AbortController().signal;

function fixture() {
  const fetchApi = vi.fn<NonNullable<Configuration["fetchApi"]>>();
  const teams = new TeamsApi(
    new Configuration({
      basePath: "https://chat.example.test/install",
      accessToken: "signed-account",
      fetchApi,
    }),
  );
  return { teams, fetchApi };
}

test("distinguishes a removed icon from an archived team and an invalid version", async () => {
  const { teams, fetchApi } = fixture();
  const team = { id: teamId, delete_at: 0 };
  fetchApi
    .mockResolvedValueOnce(Response.json(team))
    .mockResolvedValueOnce(
      Response.json({ ...team, last_team_icon_update: 1577934245000 }),
    )
    .mockResolvedValueOnce(Response.json({ ...team, delete_at: 1 }))
    .mockResolvedValueOnce(
      Response.json({ ...team, last_team_icon_update: "unexpected" }),
    );
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBe(0);
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBe(
    1577934245000,
  );
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBeNull();
  await expect(readTeamIconVersion(teams, teamId, signal)).rejects.toThrow(
    TypeError,
  );
  for (const [url, init] of fetchApi.mock.calls) {
    expect(url).toBe(address);
    expect(init?.method).toBe("GET");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer signed-account",
    );
  }
});

test("removes only the selected icon and distinguishes refusal from an unconfirmed write", async () => {
  const { teams, fetchApi } = fixture();
  fetchApi
    .mockResolvedValueOnce(Response.json({ status: "OK" }))
    .mockResolvedValueOnce(Response.json({ status: "pending" }))
    .mockResolvedValueOnce(
      Response.json(
        { id: "api.context.permissions.app_error", status_code: 403 },
        { status: 403 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        { id: "api.team.team_icon.update.app_error", status_code: 400 },
        { status: 400 },
      ),
    );
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toEqual({
    kind: "applied",
  });
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toEqual({
    kind: "unconfirmed",
  });
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toMatchObject({
    kind: "refused",
    refusal: { status: 403 },
  });
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toEqual({
    kind: "unconfirmed",
  });
  expect(fetchApi).toHaveBeenCalledTimes(4);
  for (const [url, init] of fetchApi.mock.calls) {
    expect(url).toBe(`${address}/image`);
    expect(init?.method).toBe("DELETE");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer signed-account",
    );
  }
});
