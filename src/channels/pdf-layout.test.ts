import { expect, test } from "vitest";
import { maxPixels, pageLayout, placeAt, viewportTiles } from "./pdf-layout.ts";

test("a jump to the millionth sheet sizes only its small neighbourhood", () => {
  const pages = 1_000_000,
    n = pages - 2;
  const layout = pageLayout(
    pages,
    n,
    new Map([[n, { number: n, width: 200, height: 300 }]]),
    920,
    600,
    1,
  );
  const sheet = layout.papers.find((p) => p.number === n);
  expect(layout.papers.length).toBeLessThan(120);
  expect(sheet?.height).toBe(990);
  expect(layout.paperWidth).toBe(660);
  expect(placeAt(layout, layout.height - 600, 0, 600, 1, pages).page).toBe(
    pages,
  );
});
test("tile surfaces stay within their page and the viewport budget at 300% on a large high-density screen", () => {
  const sizes = new Map([
    [1, { number: 1, width: 14000, height: 200 }],
    [2, { number: 2, width: 200, height: 300 }],
    [3, { number: 3, width: 200, height: 300 }],
  ]);
  const layout = pageLayout(5, 2, sizes, 1900, 1300, 3);
  const plan = viewportTiles(
    layout,
    { x: 65, y: 30, width: 1900, height: 1300 },
    4,
  );
  expect(plan.canvasWidth * plan.canvasHeight).toBeLessThanOrEqual(maxPixels);
  expect(plan.tiles.length).toBeGreaterThan(1);
  for (const tile of plan.tiles) {
    const { width, height, pageWidth, x, y } = tile.region;
    expect(width * height).toBeLessThanOrEqual(1024 ** 2);
    expect(Math.max(width, height)).toBeLessThanOrEqual(1024);
    expect(x + width).toBeLessThanOrEqual(pageWidth);
    const page = sizes.get(tile.number);
    expect(page).toBeDefined();
    if (page)
      expect(y + height).toBeLessThanOrEqual(
        Math.ceil(pageHeight(page, pageWidth)),
      );
    expect(tile.left).toBeGreaterThanOrEqual(0);
    expect(tile.top).toBeGreaterThanOrEqual(0);
    expect(tile.left + width).toBeLessThanOrEqual(plan.canvasWidth);
    expect(tile.top + height).toBeLessThanOrEqual(plan.canvasHeight);
  }
});
const pageHeight = (page: { width: number; height: number }, width: number) =>
  (page.height * width) / page.width;
