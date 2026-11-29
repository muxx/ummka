import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAndroidViewerGrant,
  readViewerHierarchy,
} from "./android-original-viewer.ts";

const header = "<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>";
const node =
  '<node package="com.android.intentresolver" text="Ummka &amp; viewer" content-desc="" bounds="[1,2][9,10]"/>';
const xml = `${header}<hierarchy rotation="0">${node}</hierarchy>`;
const banner = "UI hierchary dumped to: /dev/tty\n";

function adbOutput(output: string) {
  return async (...args: string[]) => {
    assert.deepEqual(args, ["exec-out", "uiautomator", "dump", "/dev/tty"]);
    return output;
  };
}

test("the Android viewer consumes the current raw dump before its exit banner", async () => {
  const expected = [
    {
      packageName: "com.android.intentresolver",
      text: "Ummka & viewer",
      description: "",
      bounds: "[1,2][9,10]",
    },
  ];
  for (const output of [xml, xml + banner]) {
    assert.deepEqual(await readViewerHierarchy(adbOutput(output)), expected);
  }
});

test("the viewer refuses missing, truncated and malformed UIAutomator output", async () => {
  for (const output of [
    "",
    banner,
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
        switch (args.join(" ")) {
          case "shell ps -A -o PID,NAME":
            return "PID NAME\n";
          case "shell dumpsys window":
            return "mCurrentFocus=Window{a u0 com.android.intentresolver/.ChooserActivity}";
          case "exec-out uiautomator dump /dev/tty":
            dumps++;
            return xml.replace(
              "Ummka &amp; viewer",
              dumps === 1 ? "Alternative fixture viewer" : "Ummka viewer check",
            );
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
