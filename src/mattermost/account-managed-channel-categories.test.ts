import { expect, test, vi } from "vitest";
import {
  Configuration,
  FetchError,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { readManagedChannelCategories } from "./account-managed-channel-categories.ts";

const team = "t".repeat(26);
const other = "o".repeat(26);
const channel = "c".repeat(26);
const flag = "FeatureFlagManagedChannelCategories";
const origin = "https://chat.example.test/mm";
const settings = `${origin}/api/v4/config/client?format=old`;
const path = (teamId: string) =>
  `${origin}/api/v4/teams/${teamId}/channels/managed_categories`;

function fixture(...responses: Response[]) {
  const fetchApi = vi.fn<typeof fetch>();
  for (const response of responses) fetchApi.mockResolvedValueOnce(response);
  fetchApi.mockRejectedValue(Error("Unexpected transport operation"));
  const config = new Configuration({
    basePath: origin,
    accessToken: "fixture-member",
    fetchApi,
  });
  return { config, fetchApi };
}

const enabled = () => Response.json({ [flag]: "true" });

test.each([undefined, "false"])(
  "a missing or disabled flag (%s) needs only the signed config",
  async (value) => {
    const { config, fetchApi } = fixture(Response.json({ [flag]: value }));
    await expect(readManagedChannelCategories(config, team)).resolves.toEqual({
      kind: "unavailable",
      teamId: team,
    });
    expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([settings]);
  },
);

test.each([true, null, "enabled", "TRUE"])(
  "refuses an invalid feature flag %j",
  async (value) => {
    const { config, fetchApi } = fixture(Response.json({ [flag]: value }));
    await expect(
      readManagedChannelCategories(config, team),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchApi).toHaveBeenCalledTimes(1);
  },
);

test.each([{}, { [channel]: "  Студия 🧸\n", ["d".repeat(26)]: "" }])(
  "reads one map of the selected team over GET and preserves the names",
  async (map) => {
    const { config, fetchApi } = fixture(enabled(), Response.json(map));
    await expect(readManagedChannelCategories(config, team)).resolves.toEqual({
      kind: "available",
      teamId: team,
      assignments: new Map(Object.entries(map)),
    });
    expect(
      fetchApi.mock.calls.map(([url, options]) => [
        url,
        options?.method,
        new Headers(options?.headers).get("Authorization"),
      ]),
    ).toEqual([
      [settings, "GET", "Bearer fixture-member"],
      [path(team), "GET", "Bearer fixture-member"],
    ]);
  },
);

test("a licensed route response with api.license_error confirms unavailability", async () => {
  const { config, fetchApi } = fixture(
    enabled(),
    Response.json(
      { id: "api.license_error", status_code: 501 },
      { status: 501 },
    ),
  );
  await expect(readManagedChannelCategories(config, team)).resolves.toEqual({
    kind: "unavailable",
    teamId: team,
  });
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    settings,
    path(team),
  ]);
});

test.each([
  [401, 401, "api.context.session_expired.app_error"],
  [403, 403, "api.context.permissions.app_error"],
  [404, 404, "api.context.404.app_error"],
  [501, 501, "gateway.not_implemented"],
  [501, 200, "api.license_error"],
] as const)(
  "preserves unmatched HTTP failure %s/%s/%s",
  async (status, code, id) => {
    const body = { status_code: code, id };
    const { config, fetchApi } = fixture(
      enabled(),
      Response.json(body, { status }),
    );
    const error: unknown = await readManagedChannelCategories(
      config,
      team,
    ).catch((reason) => reason);
    expect(error).toBeInstanceOf(ResponseError);
    if (!(error instanceof ResponseError))
      throw Error("Expected a response error");
    expect(error.response.status).toBe(status);
    expect(await error.response.json()).toEqual(body);
    expect(fetchApi).toHaveBeenCalledTimes(2);
  },
);

test("preserves an opaque gateway failure and rejects a network failure", async () => {
  const plain = fixture(enabled(), new Response("proxy", { status: 501 }));
  const error: unknown = await readManagedChannelCategories(
    plain.config,
    team,
  ).catch((reason) => reason);
  if (!(error instanceof ResponseError))
    throw Error("Expected a response error");
  expect(await error.response.text()).toBe("proxy");
  const network = fixture(enabled());
  network.fetchApi.mockRejectedValueOnce(TypeError("network"));
  await expect(
    readManagedChannelCategories(network.config, team),
  ).rejects.toBeInstanceOf(FetchError);
});

test("a license-looking error in the configuration call stays a failure", async () => {
  const { config, fetchApi } = fixture(
    Response.json(
      { id: "api.license_error", status_code: 501 },
      { status: 501 },
    ),
  );
  await expect(
    readManagedChannelCategories(config, team),
  ).rejects.toBeInstanceOf(ResponseError);
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test.each(
  [
    null,
    [],
    "text",
    { short: "Studio" },
    { [channel]: null },
    { [channel]: { display_name: "Studio" } },
  ].map((body) => [body]),
)("rejects the invalid assignment response %j", async (body) => {
  const { config } = fixture(enabled(), Response.json(body));
  await expect(
    readManagedChannelCategories(config, team),
  ).rejects.toBeInstanceOf(TypeError);
});

test("fails a malformed success without returning a map", async () => {
  const { config } = fixture(enabled(), new Response("{broken"));
  await expect(
    readManagedChannelCategories(config, team),
  ).rejects.toBeInstanceOf(SyntaxError);
});

test("a failed reread cannot pass off the previously read map as fresh", async () => {
  const { config, fetchApi } = fixture(
    enabled(),
    Response.json({ [channel]: "Assigned" }),
    enabled(),
    Response.json({ id: "forbidden", status_code: 403 }, { status: 403 }),
  );
  const previous = await readManagedChannelCategories(config, team);
  await expect(
    readManagedChannelCategories(config, team),
  ).rejects.toMatchObject({
    response: { status: 403 },
  });
  expect(previous).toEqual({
    kind: "available",
    teamId: team,
    assignments: new Map([[channel, "Assigned"]]),
  });
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    settings,
    path(team),
    settings,
    path(team),
  ]);
});

test("rejects an invalid team and a pre-aborted opening without transport", async () => {
  const { config, fetchApi } = fixture();
  await expect(
    readManagedChannelCategories(config, "x/y"),
  ).rejects.toBeInstanceOf(TypeError);
  const signal = AbortSignal.abort(Error("Opening closed"));
  await expect(readManagedChannelCategories(config, team, signal)).rejects.toBe(
    signal.reason,
  );
  expect(fetchApi).not.toHaveBeenCalled();
});

test("drops a late map from the old team and keeps the new team's scope", async () => {
  const { config, fetchApi } = fixture(enabled());
  let finish!: (response: Response) => void;
  fetchApi.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const old = new AbortController();
  const pending = readManagedChannelCategories(config, team, old.signal);
  await vi.waitFor(() => expect(fetchApi).toHaveBeenCalledTimes(2));
  old.abort(Error("Team changed"));
  fetchApi
    .mockResolvedValueOnce(enabled())
    .mockResolvedValueOnce(Response.json({ [channel]: "New team" }));
  await expect(readManagedChannelCategories(config, other)).resolves.toEqual({
    kind: "available",
    teamId: other,
    assignments: new Map([[channel, "New team"]]),
  });
  finish(Response.json({ [channel]: "Old team" }));
  await expect(pending).rejects.toBe(old.signal.reason);
  expect(fetchApi.mock.calls.map(([url]) => url)).toEqual([
    settings,
    path(team),
    settings,
    path(other),
  ]);
});
