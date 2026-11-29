// @vitest-environment node
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { accountSidebarCategories } from "./account-sidebar-categories.ts";

const userId = "u".repeat(26),
  teamId = "t".repeat(26),
  a = "a".repeat(26),
  b = "b".repeat(26),
  category = "k".repeat(26);
const wire = {
  id: category,
  user_id: userId,
  team_id: teamId,
  display_name: "Review",
  type: "custom",
  channel_ids: [b],
};
function fixture() {
  const fetchApi = vi.fn<typeof fetch>();
  const account = accountSidebarCategories(
    new Configuration({ basePath: "https://example.test/mm", fetchApi }),
    userId,
    (operation, signal) => operation(signal ?? new AbortController().signal),
  );
  return { fetchApi, account };
}
test("binds ownership and keeps the server’s accepted channel list", async () => {
  const { fetchApi, account } = fixture();
  fetchApi
    .mockResolvedValueOnce(Response.json(wire))
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    account.createCustomCategory(teamId, "Review", [a, b, a]),
  ).resolves.toEqual({ id: category, channelIds: [b] });
  await account.removeCustomCategory(teamId, category);
  const [[create, post], [remove, del]] = fetchApi.mock.calls;
  expect(String(create)).toBe(
    `https://example.test/mm/api/v4/users/me/teams/${teamId}/channels/categories`,
  );
  expect(post?.method).toBe("POST");
  expect(JSON.parse(String(post?.body))).toEqual({
    user_id: userId,
    team_id: teamId,
    display_name: "Review",
    channel_ids: [a, b],
  });
  expect(String(remove)).toBe(`${create}/${category}`);
  expect(del?.method).toBe("DELETE");
  expect(del?.body).toBeUndefined();
});
test("rejects an inconsistent confirmation and never repeats a write", async () => {
  const { fetchApi, account } = fixture();
  for (const change of [
    { id: "short" },
    { user_id: a },
    { team_id: b },
    { type: "managed" },
    { display_name: "Other" },
    { channel_ids: [a] },
    { channel_ids: [b, b] },
    { channel_ids: null },
  ]) {
    fetchApi.mockResolvedValueOnce(Response.json({ ...wire, ...change }));
    await expect(
      account.createCustomCategory(teamId, "Review", [b]),
    ).rejects.toThrow(TypeError);
  }
  fetchApi.mockResolvedValueOnce(Response.json({ status: "unknown" }));
  await expect(account.removeCustomCategory(teamId, category)).rejects.toThrow(
    TypeError,
  );
  fetchApi.mockResolvedValueOnce(Response.json({}, { status: 403 }));
  await expect(
    account.removeCustomCategory(teamId, category),
  ).rejects.toBeInstanceOf(ResponseError);
  fetchApi.mockRejectedValueOnce(new TypeError("connection closed"));
  await expect(
    account.createCustomCategory(teamId, "Review", []),
  ).rejects.toThrow();
  expect(fetchApi).toHaveBeenCalledTimes(11);
});
test("pre-cancelled, invalid and built-in category deletions never dispatch", async () => {
  const { fetchApi, account } = fixture();
  await expect(
    account.removeCustomCategory(teamId, `favorites_${userId}_${teamId}`),
  ).rejects.toThrow(TypeError);
  await expect(account.removeCustomCategory("short", category)).rejects.toThrow(
    TypeError,
  );
  await expect(account.createCustomCategory(teamId, "", [])).rejects.toThrow(
    TypeError,
  );
  await expect(
    account.createCustomCategory(teamId, "Review", ["short"]),
  ).rejects.toThrow(TypeError);
  await expect(
    account.createCustomCategory(teamId, "Review", [], AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    account.removeCustomCategory(teamId, category, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchApi).not.toHaveBeenCalled();
});
