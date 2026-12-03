import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { csvRows, MediaDocument } from "./MediaDocument.tsx";
import { MediaSave } from "./MediaViewer.tsx";

test("CSV preserves quoted newlines, delimiters, escaped quotes, empty cells and a BOM", () => {
  expect(csvRows('\uFEFFname,note,\r\n"one, two","a""b\nc",\r\n')).toEqual([
    ["name", "note", ""],
    ["one, two", 'a"b\nc', ""],
  ]);
  expect(() => csvRows('"open')).toThrow();
  expect(() => csvRows(",".repeat(12000))).toThrow();
});
test("switches between table and original without fetching the document again", async () => {
  const read = vi.fn().mockResolvedValue('name,note\r\none,"a,b"');
  const props = {
    read,
    fileId: "file",
    postId: "post",
    language: "en" as const,
    format: "csv" as const,
    online: true,
  };
  const view = render(<MediaDocument {...props} raw={false} />);
  await screen.findByRole("cell", { name: "a,b" });
  view.rerender(<MediaDocument {...props} raw />);
  expect(view.container.querySelector("pre")?.textContent).toBe(
    'name,note\r\none,"a,b"',
  );
  expect(read).toHaveBeenCalledTimes(1);
});
test("raw Markdown preserves the original and marks its syntax", async () => {
  const source = "# Notes\n\n- **Done**";
  const view = render(
    <MediaDocument
      read={async () => source}
      postId="p"
      fileId="f"
      format="md"
      raw
      online
      language="en"
    />,
  );
  await screen.findByText("# Notes");
  expect(view.container.querySelector("pre")?.textContent).toBe(source);
  expect(view.container.querySelector(".media-syntax")?.textContent).toBe(
    "# Notes",
  );
});
test("cancelling a native download leaves the action available", async () => {
  const save = vi.fn().mockRejectedValue("cancelled");
  render(<MediaSave name="chart.png" language="en" save={save} />);
  const button = screen.getByRole("button", { name: "Download chart.png" });
  fireEvent.click(button);
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
});
