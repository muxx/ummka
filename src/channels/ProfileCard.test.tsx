import { render, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { ProfileCard } from "./ProfileCard.tsx";

test("the last activity and pending status scroll with profile actions", () => {
  const view = render(
    <ProfileCard
      name="Vera"
      title="Vera"
      username="vera"
      language="en"
      note="Refreshing profile"
      lastActiveTime
      lastActivityAt={1700000000000}
    >
      <button type="button">Send message</button>
    </ProfileCard>,
  );
  const details = view
    .getByRole("button", { name: "Send message" })
    .closest<HTMLElement>(".profile-card-details");
  if (!details) throw Error("Missing scrollable profile details");
  expect(within(details).getByText(/Last online/)).toBeTruthy();
  expect(within(details).getByRole("status").textContent).toBe(
    "Refreshing profile",
  );
  expect(within(details).queryByRole("heading")).toBeNull();
});
