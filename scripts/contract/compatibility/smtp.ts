import { createServer as httpServer } from "node:http";
import { createServer as smtpServer } from "node:net";
import { createInterface } from "node:readline";

const delivered: string[] = [];
smtpServer((socket) => {
  const recipients: string[] = [];
  let receiving = false;
  const lines = createInterface({
    input: socket,
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  const reply = (line: string) => socket.write(`${line}\r\n`);
  socket.on("error", () => lines.close());
  reply("220 smtp.fixture.test ready");
  lines.on("line", (line) => {
    if (receiving) {
      if (line === ".") {
        delivered.push(...recipients);
        recipients.length = 0;
        receiving = false;
        reply("250 stored");
      }
      return;
    }
    const received = /^RCPT TO:<([^<>]+)>$/iu.exec(line);
    if (received) {
      if (!received[1].endsWith("@example.test")) {
        reply("550 fixture accepts only example.test addresses");
        return;
      }
      if (received[1] === "team-invite-smtp-refused@example.test") {
        reply("550 fixture rejected this recipient");
        return;
      }
      recipients.push(received[1]);
      reply("250 recipient accepted");
    } else if (line === "DATA" && recipients.length) {
      receiving = true;
      reply("354 end with a dot");
    } else if (line === "QUIT") {
      socket.end("221 closing\r\n");
    } else if (/^(?:EHLO |HELO |MAIL FROM:|RSET$)/iu.test(line)) {
      recipients.length = 0;
      reply("250 smtp.fixture.test");
    } else {
      reply("500 unsupported fixture command");
    }
  });
}).listen(1025, "0.0.0.0");

httpServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/recipients") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(delivered));
}).listen(8099, "0.0.0.0");
