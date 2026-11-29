import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";

/** Stop the dedicated Mattermost fixture before the signed viewer starts in a different process. */
export async function seedCachedExport(
  dir: string,
  seed: (port: string) => Promise<void>,
) {
  const routes = [
    ["q".repeat(26), 2_097_169],
    ["z".repeat(26), 0],
    [`${"v".repeat(26)}/thumbnail`, 19],
    [`${"v".repeat(26)}/preview`, 20],
  ] as const;
  const served: string[] = [];
  const server = createServer(
    {
      key: await readFile(join(dir, "leaf.key")),
      cert: await readFile(join(dir, "valid.crt")),
    },
    (req, res) => {
      const next = routes[served.length];
      assert(next);
      const [route, length] = next;
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-cached-export");
      assert.equal(req.url, `/cached-export/api/v4/files/${route}`);
      served.push(route);
      const body = Buffer.alloc(length);
      for (let i = 0; i < body.length; i++) body[i] = i % 251;
      res
        .writeHead(200, { Connection: "close", "Content-Length": body.length })
        .end(body);
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const port = String(address.port);
  try {
    await seed(port);
    assert.deepEqual(
      served,
      routes.map(([route]) => route),
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  return port;
}

/** The test executable opens a real NSSavePanel on its own window. File destinations stay native. */
export async function checkMacFileExport(
  dir: string,
  env: NodeJS.ProcessEnv,
  launch: (
    expected: string,
    env: NodeJS.ProcessEnv,
    timeout?: number,
  ) => Promise<void>,
) {
  for (const cached of [false, true]) {
    const target = join(dir, cached ? "picker-cached" : "picker");
    await mkdir(target);
    const options = { ...env, UMMKA_CHECK_EXPORT_DIR: target };
    await launch("file-export", {
      ...options,
      UMMKA_CHECK_FILE_EXPORT: cached ? "cached-cancel" : "cancel",
    });
    assert.deepEqual(await readdir(target), ["cancel.ready"]);
    console.log(
      "The signed WebView received the actual AppKit sheet cancellation.",
    );
    await launch("file-export", {
      ...options,
      UMMKA_CHECK_FILE_EXPORT: cached
        ? "cached-owner-retired"
        : "owner-retired",
    });
    assert.deepEqual((await readdir(target)).sort(), [
      "cancel.ready",
      "retire.ready",
    ]);
    console.log(
      "Owner teardown cancelled an attached AppKit sheet without an HTTP request.",
    );
    if (process.env.UMMKA_CHECK_MACOS_FILE_EXPORT !== "1") continue;
    await writeFile(join(target, "replace.bin"), "original fixture");
    console.log(
      cached
        ? "Saving three local copies through the system picker in"
        : "Saving three disposable files through the system picker in",
      target,
    );
    await launch(
      "file-export",
      { ...options, UMMKA_CHECK_FILE_EXPORT: cached ? "cached-save" : "save" },
      120_000,
    );
    assert.deepEqual((await readdir(target)).sort(), [
      "cancel.ready",
      "empty.bin",
      "empty.ready",
      "new.bin",
      "new.ready",
      "replace.bin",
      "replace.ready",
      "retire.ready",
    ]);
    assert.equal((await readFile(join(target, "empty.bin"))).length, 0);
    for (const name of ["new.bin", "replace.bin"]) {
      const saved = await readFile(join(target, name));
      assert.equal(saved.length, 2_097_169);
      assert.equal(
        createHash("sha256").update(saved).digest("hex"),
        "b057f26faa652e9916aa08eed7e50906151f83de0e878173e9d06e359c0dd75e",
      );
    }
    console.log(
      "AppKit confirmed a new file, an empty original and replacement with the expected bytes.",
    );
  }
}
