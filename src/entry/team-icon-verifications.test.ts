import { expect, test } from "vitest";
import { createTeamIconVerifications } from "./team-icon-verifications.ts";

test("keeps an icon verification with a single saved account session", () => {
  const verifications = createTeamIconVerifications();
  const server = "https://example.test";
  const account = verifications.bind(server, "admin");
  account.set("team", { action: "upload", applied: false });

  expect(verifications.bind(`${server}/`, "admin")).toBe(account);
  expect(verifications.bind("https://other.example.test", "admin").size).toBe(
    0,
  );
  verifications.retire(server, "previous-user");
  expect(verifications.bind(server, "admin").get("team")).toEqual({
    action: "upload",
    applied: false,
  });

  const replacement = verifications.bind(server, "new-user");
  expect(replacement.size).toBe(0);
  replacement.set("team", { action: "removal", applied: true });
  verifications.retire(server, "new-user");
  expect(verifications.bind(server, "new-user").size).toBe(0);
});
