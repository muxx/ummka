import { within } from "@testing-library/dom";

export async function findChannelMenuTrigger(
  ui: ReturnType<typeof within>,
  name: string,
) {
  const heading = await ui.findByRole("heading", { name, level: 1 });
  return within(heading).getByRole("button", { name: `Channel menu, ${name}` });
}
