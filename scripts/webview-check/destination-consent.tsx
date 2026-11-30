import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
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
    const inset = isMobile && !isAndroid ? 8 : 0;
    const bottomInset = inset
      ? Math.max(
          inset,
          Number.parseFloat(
            getComputedStyle(dialog).getPropertyValue(
              "--window-dialog-safe-bottom",
            ),
          ),
        )
      : 0;
    const expectedWidth = isMobile
      ? Math.min(576, width - inset * 2)
      : Math.min(560, width - 24);
    const centered = (rect: DOMRect) =>
      Math.abs(rect.top + rect.height / 2 - height / 2) <= 1;
    if (
      Math.abs(box.width - expectedWidth) > 1 ||
      Math.abs(box.left + box.width / 2 - width / 2) > 1 ||
      !(isMobile
        ? Math.abs(box.bottom - height + bottomInset) <= 1
        : centered(box))
    )
      throw Error(
        `Consent bounds ${box.x} ${box.y} ${box.width} ${box.height} in ${width}x${height}`,
      );
    const actions = dialog.querySelectorAll(
      isMobile && !isAndroid ? "header button" : "footer button",
    );
    if (
      actions.length !== 2 ||
      document.activeElement !==
        (isMobile ? dialog.querySelector(".destination-form") : actions[1]) ||
      (width <= 740 &&
        Array.from(actions).some((b) => b.getBoundingClientRect().height < 44))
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
    const refusal = dialog.getBoundingClientRect();
    if (
      host.querySelector("dialog") !== dialog ||
      Math.abs(
        refusal.width - (isMobile ? Math.min(340, width - 32) : expectedWidth),
      ) > 1 ||
      !centered(refusal)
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
