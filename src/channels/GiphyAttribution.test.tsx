import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { GiphyAttribution } from "./GiphyAttribution.tsx";

afterEach(cleanup);

test("the footer shows GIPHY's bundled mark under the attribution's name", () => {
  const { container } = render(<GiphyAttribution label="Powered by GIPHY" />);
  const mark = screen.getByRole("img", { name: "Powered by GIPHY" });
  expect(mark.getAttribute("src")).toMatch(/powered-by-giphy.*\.png/);
  expect(container.textContent).toBe("");
});
