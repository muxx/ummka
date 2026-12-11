/** Called synchronously from a trusted WebKitGTK paste event. Read only the representation used. */
export async function readClipboardPaste() {
  const items = await navigator.clipboard.read();
  const textItem = items.find((item) => item.types.includes("text/plain"));
  const text = textItem
    ? await (await textItem.getType("text/plain")).text()
    : "";
  if (!text.trim()) {
    const images: File[] = [];
    for (const item of items) {
      const type = item.types.find((mime) => mime.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      images.push(blob instanceof File ? blob : new File([blob], "", { type }));
    }
    if (images.length) return { images } as const;
  }
  const htmlItem = items.find((item) => item.types.includes("text/html"));
  let html = "";
  if (htmlItem) {
    try {
      html = await (await htmlItem.getType("text/html")).text();
    } catch (error) {
      // The clipboard owner can disappear after supplying the plain text.
      if (!text) throw error;
    }
  }
  return {
    files: [],
    getData(type: string) {
      return type === "text/plain" ? text : type === "text/html" ? html : "";
    },
  };
}
