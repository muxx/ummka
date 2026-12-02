import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AppUpdates, UpdateEntry } from "./AppUpdates";
import { checkUpdate, installUpdate, openInstallSettings } from "./client";

vi.mock("../build-platform", () => ({
  isAndroid: true,
  usesMacOSOverlay: false,
  updatesFromGitHub: true,
}));
vi.mock("./client", () => ({
  checkUpdate: vi.fn(),
  installUpdate: vi.fn(),
  openInstallSettings: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
});
afterEach(cleanup);
function mount() {
  render(
    <AppUpdates language="ru">
      <UpdateEntry />
    </AppUpdates>,
  );
}
function click(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}
test("a background offer leaves the dialog closed, keeps the offered version after Later and resumes the Android permission flow", async () => {
  vi.mocked(checkUpdate).mockResolvedValue({
    version: "0.1.6",
    notes: "Улучшили открытие переписок по ссылке.",
  });
  vi.mocked(installUpdate)
    .mockResolvedValueOnce("permission")
    .mockResolvedValueOnce("installer");
  mount();
  await screen.findByRole("button", { name: "Доступно обновление" });
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Доступно обновление");
  expect(
    await screen.findByRole("heading", { name: "Доступна Ummka 0.1.6" }),
  ).toBeTruthy();
  click("Позже");
  expect(installUpdate).not.toHaveBeenCalled();
  click("Доступно обновление");
  click("Скачать обновление");
  await screen.findByRole("heading", { name: "Разрешите установку" });
  click("Открыть настройки");
  await screen.findByRole("heading", { name: "Обновление загружено" });
  expect(openInstallSettings).toHaveBeenCalledTimes(1);
  click("Установить");
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(2));
  expect(vi.mocked(installUpdate).mock.calls).toEqual([["0.1.6"], ["0.1.6"]]);
});
test("manual and background checks share one request, a network failure can be retried", async () => {
  let fail!: () => void;
  vi.mocked(checkUpdate)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValue(null);
  mount();
  click("Проверить обновления");
  expect(checkUpdate).toHaveBeenCalledTimes(1);
  await act(async () => fail());
  await screen.findByRole("heading", {
    name: "Не удалось проверить обновления",
  });
  click("Повторить");
  await screen.findByRole("heading", { name: "Установлена последняя версия" });
});
