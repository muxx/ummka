import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AppUpdates, UpdateEntry, UpdateNotice } from "./AppUpdates";
import {
  checkUpdate,
  downloadUpdate,
  installUpdate,
  type Offer,
  openInstallSettings,
} from "./client";

vi.mock("../build-platform", () => ({
  isAndroid: true,
  usesMacOSOverlay: false,
  updatesFromGitHub: true,
}));
vi.mock("./client", () => ({
  checkUpdate: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  openInstallSettings: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
function mount() {
  render(
    <AppUpdates language="ru">
      <UpdateNotice />
      <textarea aria-label="Черновик" />
      <UpdateEntry />
    </AppUpdates>,
  );
}
function click(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}
const available: Offer = { version: "0.1.6", downloaded: false };
test("an arriving release leaves focus in the editor and stays dismissed until the next check", async () => {
  let found!: (offer: Offer) => void;
  vi.mocked(checkUpdate)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          found = resolve;
        }),
    )
    .mockResolvedValue(available);
  mount();
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.change(editor, { target: { value: "Черновик" } });
  await act(async () => found(available));
  await screen.findByText("Доступна Ummka 0.1.6");
  expect(document.activeElement).toBe(editor);
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Скрыть до следующей проверки");
  expect(screen.queryByText("Доступна Ummka 0.1.6")).toBeNull();
  click("Проверить обновления");
  await screen.findByText("Доступна Ummka 0.1.6");
  expect((editor as HTMLTextAreaElement).value).toBe("Черновик");
});
test("downloading alone does not install, Android can resume after source settings and retry after cancel", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(available);
  vi.mocked(installUpdate)
    .mockResolvedValueOnce("permission")
    .mockResolvedValueOnce("installer");
  vi.mocked(openInstallSettings)
    .mockResolvedValueOnce({ allowed: false })
    .mockResolvedValueOnce({ allowed: true });
  mount();
  await screen.findByText("Доступна Ummka 0.1.6");
  click("Скачать");
  await screen.findByText("Ummka 0.1.6 загружена");
  expect(installUpdate).not.toHaveBeenCalled();
  click("Установить");
  await screen.findByText("Разрешите установку из Ummka");
  click("Открыть настройки");
  await screen.findByRole("button", { name: "Открыть настройки" });
  click("Открыть настройки");
  await screen.findByRole("button", { name: "Установить" });
  click("Установить");
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(2));
  expect(downloadUpdate).toHaveBeenCalledTimes(1);
  expect(openInstallSettings).toHaveBeenCalledTimes(2);
});
test("closing the strip during a request keeps its late result hidden", async () => {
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
  click("Скрыть до следующей проверки");
  await act(async () => fail());
  expect(screen.queryByRole("status")).toBeNull();
  click("Проверить обновления");
  await screen.findByText(/Установлена Ummka/);
});

test("retries the pinned installation offline and offers a new download when the cache is missing", async () => {
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce({ ...available, downloaded: true })
    .mockRejectedValue(new Error("offline"));
  vi.mocked(installUpdate)
    .mockRejectedValueOnce(new Error("installer unavailable"))
    .mockResolvedValueOnce("missingDownload");
  mount();
  await screen.findByText("Ummka 0.1.6 загружена");
  click("Установить");
  await screen.findByText("Не удалось установить обновление");
  click("Повторить");
  await screen.findByText("Скачайте обновление ещё раз");
  click("Скачать");
  await screen.findByText("Ummka 0.1.6 загружена");
  expect(checkUpdate).toHaveBeenCalledTimes(1);
  expect(installUpdate).toHaveBeenNthCalledWith(2, "0.1.6");
  expect(downloadUpdate).toHaveBeenCalledWith("0.1.6");
});
