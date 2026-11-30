import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkAndroidViewerGrant,
  readViewerHierarchy,
} from "./android-original-viewer.ts";

const header = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>";
const node =
  '<node package="com.android.intentresolver" text="Ummka &amp; viewer" content-desc="" bounds="[1,2][9,10]"/>';
const xml = `${header}<hierarchy rotation="0">${node}</hierarchy>`;

function adbOutput(output: string) {
  return async (...args: string[]) => {
    assert.deepEqual(args.slice(0, 2), ["shell", "-T"]);
    assert.equal(args.length, 3);
    return output;
  };
}

test("the viewer reads one fresh XML file separately from UIAutomator diagnostics", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ummka-viewer-hierarchy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const paths = new Set<string>();
  const reader = (output: string, status: string) =>
    readViewerHierarchy(async (...args) => {
      assert.deepEqual(args.slice(0, 2), ["shell", "-T"]);
      const command = args[2];
      assert(command);
      const result = spawnSync(
        "sh",
        [
          "-c",
          `mktemp() { command mktemp "$DUMP_DIR/hierarchy.XXXXXXXX"; }
uiautomator() {
  printf '%s' "$DUMP_XML" > "$2"
  printf '%s\\nUI hierchary dum' "$2"
  return "$DUMP_EXIT"
}
${command}`,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            DUMP_DIR: dir,
            DUMP_XML: output,
            DUMP_EXIT: status,
          },
        },
      );
      assert.ifError(result.error);
      const [file, note] = result.stderr.split("\n");
      assert(file?.startsWith(join(dir, "hierarchy.")));
      assert.equal(note, "UI hierchary dum");
      assert(!paths.has(file), "a later dump must use a different file");
      paths.add(file);
      assert.deepEqual(
        readdirSync(dir),
        [],
        "each dump must remove its own file",
      );
      if (result.status !== 0) throw Error(`ADB exit ${result.status}`);
      return result.stdout;
    });

  const expected = [
    {
      packageName: "com.android.intentresolver",
      text: "Ummka & viewer",
      description: "",
      bounds: "[1,2][9,10]",
    },
  ];
  assert.deepEqual(await reader(xml, "0"), expected);
  await assert.rejects(reader("", "0"), /0 bytes/u);
  await assert.rejects(reader(xml.slice(0, -5), "0"), /complete hierarchy/u);
  await assert.rejects(reader(xml, "137"), /ADB exit 137/u);
  await assert.rejects(reader(xml, "1"), /ADB exit 1/u);
});

test("the viewer refuses missing, truncated and malformed UIAutomator output", async () => {
  for (const output of [
    "",
    `${xml}unexpected trailing text`,
    xml.replace("</hierarchy>", ""),
    xml + xml,
  ]) {
    await assert.rejects(readViewerHierarchy(adbOutput(output)));
  }
  await assert.rejects(
    readViewerHierarchy(adbOutput(`${header}<hierarchy>\n</hierarchy>`)),
    /no root node/u,
  );
  await assert.rejects(
    readViewerHierarchy(async () => {
      throw Error("ADB transport failed");
    }),
    /ADB transport failed/u,
  );
});

test("the chooser defers Back until the focused system window has the exact fixture control", async () => {
  const commands: string[][] = [];
  const app = "io.github.muxx.ummka.dev.httpcheck";
  const finished = Error("Observed Android Back");
  let dumps = 0;
  await assert.rejects(
    checkAndroidViewerGrant(
      async (...args) => {
        commands.push(args);
        if (args[0] === "shell" && args[1] === "-T") {
          dumps++;
          return xml.replace(
            "Ummka &amp; viewer",
            dumps === 1 ? "Alternative fixture viewer" : "Ummka viewer check",
          );
        }
        switch (args.join(" ")) {
          case "shell ps -A -o PID,NAME":
            return "PID NAME\n";
          case "shell dumpsys window":
            return "mCurrentFocus=Window{a u0 com.android.intentresolver/.ChooserActivity}";
          case "shell input keyevent KEYCODE_BACK":
            assert.equal(dumps, 2);
            throw finished;
          default:
            assert.fail(`Unexpected adb command: ${args.join(" ")}`);
        }
      },
      app,
      `${app}/.MainActivity`,
      "1",
    ),
    (error) => error === finished,
  );
  assert.equal(commands.filter((args) => args[1] === "input").length, 1);
});
