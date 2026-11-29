import { createServer } from "node:http";

// Two 4 x 3 PNGs with different solid colours.
const images = new Map([
  [
    "/sample.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGMQcGiAIwacHAC5BwnB/EwENwAAAABJRU5ErkJggg==",
      "base64",
    ),
  ],
  [
    "/card-second.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGNQD1kFRww4OQAF5A29S8IV0AAAAABJRU5ErkJggg==",
      "base64",
    ),
  ],
]);
createServer((request, response) => {
  const png = request.url && images.get(request.url);
  if (!png) {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": png.byteLength,
    })
    .end(png);
}).listen(8099, "0.0.0.0");
