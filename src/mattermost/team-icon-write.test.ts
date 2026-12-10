import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { Configuration, TeamsApi } from "../../vendor/mattermost/index.js";
import {
  chooseTeamIcon,
  readTeamIconVersion,
  removeTeamIcon,
} from "./team-icon-write.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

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
    )
    .mockResolvedValueOnce(
      Response.json({ ...team, last_team_icon_update: null }),
    );
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBe(0);
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBe(
    1577934245000,
  );
  await expect(readTeamIconVersion(teams, teamId, signal)).resolves.toBeNull();
  await expect(readTeamIconVersion(teams, teamId, signal)).rejects.toThrow(
    TypeError,
  );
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
        {
          id: "api.team.remove_team_icon.get_team.app_error",
          status_code: 400,
        },
        { status: 400 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "api.team.remove_team_icon.get_team.app_error",
          status_code: 404,
        },
        { status: 400 },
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
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toMatchObject({
    kind: "refused",
    refusal: {
      status: 400,
      code: "api.team.remove_team_icon.get_team.app_error",
    },
  });
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toEqual({
    kind: "unconfirmed",
  });
  await expect(removeTeamIcon(teams, teamId, signal)).resolves.toEqual({
    kind: "unconfirmed",
  });
  expect(fetchApi).toHaveBeenCalledTimes(6);
  for (const [url, init] of fetchApi.mock.calls) {
    expect(url).toBe(`${address}/image`);
    expect(init?.method).toBe("DELETE");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer signed-account",
    );
  }
});

test("cancels the owned native picker when the team settings close", async () => {
  const native = vi.mocked(invoke);
  const controller = new AbortController();
  let dismissed!: (reason: unknown) => void;
  const chooser = new Promise((_, reject) => {
    dismissed = reject;
  });
  native.mockImplementation(async (command) => {
    if (command === "prepare_rest_request") return 23;
    if (command === "choose_team_icon") return chooser;
    if (command === "cancel_rest_request") return dismissed("cancelled");
    throw Error(`Unexpected native command ${command}`);
  });
  const result = chooseTeamIcon(17, teamId, "65536", controller.signal);
  await vi.waitFor(() =>
    expect(native).toHaveBeenCalledWith("choose_team_icon", {
      connection: 17,
      exchange: 23,
      teamId,
      maxFileBytes: "65536",
    }),
  );
  const reason = new Error("Team settings closed");
  const observed = expect(result).rejects.toBe(reason);
  controller.abort(reason);
  await observed;
  expect(native).toHaveBeenLastCalledWith("cancel_rest_request", {
    connection: 17,
    exchange: 23,
  });
  expect(native).toHaveBeenCalledTimes(3);
});
