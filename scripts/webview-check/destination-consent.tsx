import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { DestinationDialog } from "../../src/entry/DestinationDialog.tsx";

export function checkDestinationConsent() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <DestinationDialog
          language="ru"
          modal={{
            kind: "consent",
            hasPost: true,
            step: {
              kind: "confirmPrivateChannel",
              team: {
                id: "t".repeat(26),
                displayName: "Север",
                kind: "O",
                joined: true,
              },
              channel: {
                id: "c".repeat(26),
                displayName: "бюджет-2-5",
                kind: "P",
                joined: false,
              },
            },
            answer: () => {
              throw Error("Unexpected automatic membership confirmation");
            },
          }}
        />,
      ),
    );
    const dialog = host.querySelector("dialog");
    if (!dialog?.matches(":modal"))
      throw Error("Consent must open a native modal");
    for (const animation of dialog.getAnimations()) animation.finish();
    const box = dialog.getBoundingClientRect();
    const width = window.innerWidth,
      height = window.innerHeight;
    if (
      Math.abs(box.width - Math.min(560, width - 24)) > 1 ||
      Math.abs(box.left + box.width / 2 - width / 2) > 1 ||
      Math.abs(box.top + box.height / 2 - height / 2) > 1
    )
      throw Error(
        `Consent bounds ${box.x} ${box.y} ${box.width} ${box.height} in ${width}x${height}`,
      );
    const buttons = Array.from(dialog.querySelectorAll("button"));
    if (
      buttons.length !== 3 ||
      document.activeElement !== buttons[2] ||
      (width <= 740 &&
        buttons.slice(1).some((b) => b.getBoundingClientRect().height < 44))
    )
      throw Error("Consent action focus or touch size");
    let closed = 0;
    flushSync(() =>
      root.render(
        <DestinationDialog
          language="ru"
          modal={{
            kind: "error",
            heading: "Сообщение недоступно",
            text: "Его удалили, или у вас нет доступа к каналу, где оно было.",
            closeLabel: true,
            close: () => {
              closed++;
            },
          }}
        />,
      ),
    );
    if (
      host.querySelector("dialog") !== dialog ||
      Math.abs(
        dialog.getBoundingClientRect().width - Math.min(560, width - 24),
      ) > 1
    )
      throw Error("Refusal must use the same centered dialog");
    const close = dialog.querySelector("footer button");
    if (
      !(close instanceof HTMLButtonElement) ||
      close.textContent !== "Закрыть" ||
      document.activeElement !== close ||
      (width <= 740 && close.getBoundingClientRect().height < 44)
    )
      throw Error("Refusal action focus or touch size");
    close.click();
    if (closed !== 1) throw Error("Refusal keeps a single close action");
  } finally {
    root.unmount();
    host.remove();
  }
}
