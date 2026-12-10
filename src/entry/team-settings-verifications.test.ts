import { expect, test } from "vitest";
import { createTeamSettingsVerifications } from "./team-settings-verifications.ts";

test("keeps Team settings verifications with a single saved account session", () => {
  const verifications = createTeamSettingsVerifications();
  const server = "https://example.test";
  const account = verifications.bind(server, "admin");
  account.icons.set("team", { action: "upload", applied: false });
  account.invitationLinks.set("team", { previous: "link", confirmed: false });
  account.invalidatedInvitationLinks.set("team", new Set(["link"]));

  expect(verifications.bind(`${server}/`, "admin")).toBe(account);
  expect(
    verifications.bind("https://other.example.test", "admin").icons.size,
  ).toBe(0);
  expect(
    verifications.bind("https://other.example.test", "admin")
      .invalidatedInvitationLinks.size,
  ).toBe(0);
  verifications.retire(server, "previous-user");
  expect(verifications.bind(server, "admin").icons.get("team")).toEqual({
    action: "upload",
    applied: false,
  });

  const replacement = verifications.bind(server, "new-user");
  expect(replacement.icons.size).toBe(0);
  expect(replacement.invitationLinks.size).toBe(0);
  expect(replacement.invalidatedInvitationLinks.size).toBe(0);
  replacement.icons.set("team", { action: "removal", applied: true });
  verifications.retire(server, "new-user");
  expect(verifications.bind(server, "new-user").icons.size).toBe(0);
});
