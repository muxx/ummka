import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { tooltipText } from "../controls/tooltip-text.test-utils.ts";
import type { SearchAccount } from "./SearchDialog.tsx";
import { useWorkspaceSearch } from "./use-workspace-search.tsx";
import "./workspace-dom.test-utils.ts";

beforeAll(async () => {
  // Keep cold module evaluation outside the result and focus waits.
  await import("./SearchResultsPanel.tsx");
});

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(cleanup);
const team = {
  id: "t".repeat(26),
  name: "north",
  displayName: "Север",
  preferenceRank: null,
};
const other = { ...team, id: "v".repeat(26), name: "south", displayName: "Юг" };
const third = {
  ...team,
  name: "east",
  id: "e".repeat(26),
  displayName: "Восток",
};
const channel = "c".repeat(26);
const post = "p".repeat(26);
function fixture({ moreFiles = false } = {}) {
  let rows = ["from:anya выпуск", "ретро"];
  return {
    readChannelFile: vi.fn<SearchAccount["readChannelFile"]>(),
    readSearchAuthors: vi
      .fn<SearchAccount["readSearchAuthors"]>()
      .mockResolvedValue([]),
    readSearchChannels: vi
      .fn<SearchAccount["readSearchChannels"]>()
      .mockResolvedValue([]),
    readJoinedTeams: vi.fn(async () => ({
      teams: [team, other],
      selectedTeam: team.id,
    })),
    readRecentTeamSearches: vi.fn(async (id: string) =>
      id === team.id ? rows : [],
    ),
    rememberTeamSearch: vi.fn(async () => true),
    forgetTeamSearch: vi.fn(async (_id: string, term: string) => {
      rows = rows.filter((t) => t !== term);
    }),
    readSearchTimezone: vi
      .fn<SearchAccount["readSearchTimezone"]>()
      .mockResolvedValue("Asia/Kathmandu"),
    readPostSearchPage: vi
      .fn<SearchAccount["readPostSearchPage"]>()
      .mockResolvedValue({
        items: [
          {
            id: post,
            channelId: channel,
            userId: "u".repeat(26),
            message: "Готово к выпуску",
            cards: [],
          },
        ],
        isEnd: false,
        firstInaccessiblePostTime: 0,
        matches: null,
      }),
    readFileSearchPage: vi
      .fn<SearchAccount["readFileSearchPage"]>()
      .mockResolvedValue({
        items: [
          {
            id: "f".repeat(26),
            channelId: channel,
            postId: null,
            name: "release.pdf",
          },
        ],
        isEnd: !moreFiles,
        firstInaccessibleFileTime: 0,
      }),
  } satisfies SearchAccount;
}
function Window({
  account,
  online = true,
  restricted = false,
  command,
  originTeam = team,
  drawerControls = false,
  membership = [team, other],
}: {
  account: SearchAccount;
  originTeam?: typeof team;
  drawerControls?: boolean;
  membership?: readonly (typeof team)[];
  online?: boolean;
  restricted?: boolean;
  command?: string;
}) {
  const search = useWorkspaceSearch(
    {
      connection: account,
      team: originTeam,
      teamChoice: { teams: membership, select: vi.fn(), refresh: vi.fn() },
      online,
      sessionIssue: vi.fn(),
      policy: {
        server: {
          value: {
            search: {
              allTeams: !restricted,
              files: !restricted,
              archivedChannels: true,
            },
          },
        },
      },
    },
    "ru",
    {
      roomName: (room) => room.displayName,
      channel: () => "Релизы",
      author: () => "Анна",
      condition: (kind, value) =>
        kind === "author" && value === "anya" ? "Анна" : undefined,
    },
    {
      open: vi.fn(),
      clear: vi.fn(),
      release: vi.fn((session) => session.close()),
      cancelOpening: vi.fn(),
      stop: vi.fn(),
    },
  );
  return (
    <>
      {search.trigger}
      {drawerControls && search.panel && (
        <button
          type="button"
          onClick={() =>
            search.collapse({ id: post, index: 0, scroll: 63, reveal: false })
          }
        >
          Свернуть
        </button>
      )}
      {drawerControls && search.resume && (
        <button type="button" onClick={search.resume}>
          К результатам
        </button>
      )}
      {command !== undefined && (
        <button
          type="button"
          onClick={(event) =>
            void search.fromCommand(
              command,
              new AbortController().signal,
              () => {},
              event.currentTarget,
            )
          }
        >
          Поиск командой
        </button>
      )}
      <textarea aria-label="Черновик" defaultValue="незаконченный текст" />
      {search.panel}
      {search.dialog}
    </>
  );
}
const scopeName = /^Где искать /u;
function scopeButton(ui: ReturnType<typeof within> = screen) {
  return ui.getByRole("button", { name: scopeName });
}
async function options(ui: ReturnType<typeof within> = screen) {
  fireEvent.click(await ui.findByRole("button", { name: scopeName }));
  const list = await screen.findByRole("listbox", { name: "Где искать" });
  return { list, items: within(list) };
}
async function changeScope(ui: ReturnType<typeof within>, name: string) {
  const { items } = await options(ui);
  fireEvent.click(items.getByRole("option", { name }));
}

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "Поиск" }));
  const form = await screen.findByRole("dialog");
  return { form, input: within(form).getByRole<HTMLInputElement>("combobox") };
}
async function submitSearch(terms: string) {
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: terms } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
}

test("keeps an unsubmitted search with the account and originating team across workspace remounts", async () => {
  const account = fixture();
  const anotherAccount = fixture();
  const view = render(<Window key="original" account={account} />);
  const first = await open();
  await changeScope(within(first.form), other.displayName);
  fireEvent.change(first.input, { target: { value: "draft from:anya" } });
  expect(fireEvent.keyDown(first.input, { key: "Escape" })).toBe(false);

  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(
    <Window key="other-team" account={account} originTeam={other} />,
  );
  expect((await open()).input.value).toBe("");
  view.rerender(<Window key="other-account" account={anotherAccount} />);
  expect((await open()).input.value).toBe("");
  view.rerender(<Window key="original-again" account={account} />);
  const restored = await open();
  expect(restored.input.value).toBe("draft from:anya");
  await within(restored.form).findByRole("button", {
    name: /Где искать.*Юг/,
  });
  fireEvent.change(restored.input, { target: { value: "" } });
  fireEvent.click(
    within(restored.form).getByRole("button", { name: "Закрыть поиск" }),
  );
  expect((await open()).input.value).toBe("");
  expect(account.rememberTeamSearch).not.toHaveBeenCalled();
  expect(account.readSearchTimezone).not.toHaveBeenCalled();
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("resumes the same page and row without running the search again", async () => {
  const account = fixture();
  render(<Window account={account} drawerControls />);
  await submitSearch("выпуск");
  fireEvent.click(screen.getByRole("button", { name: "Свернуть" }));
  expect(screen.queryByRole("button", { name: "Готово к выпуску" })).toBeNull();
  const editor = await open();
  fireEvent.change(editor.input, { target: { value: "новый черновик" } });
  fireEvent.click(
    within(editor.form).getByRole("button", { name: "Закрыть поиск" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "К результатам" }));
  const row = await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(document.activeElement).toBe(row);
  expect(row.closest(".search-result-list")?.scrollTop).toBe(63);
  expect(account.rememberTeamSearch).toHaveBeenCalledOnce();
  expect(account.readSearchTimezone).toHaveBeenCalledOnce();
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Закрыть поиск" }));
  expect(screen.queryByRole("button", { name: "К результатам" })).toBeNull();
  expect((await open()).input.value).toBe("");
});

test("clears folded results from the toolbar and restores the search opener", async () => {
  render(<Window account={fixture()} drawerControls />);
  await submitSearch("выпуск");
  fireEvent.click(screen.getByRole("button", { name: "Свернуть" }));
  fireEvent.click(screen.getByRole("button", { name: "Очистить запрос" }));
  expect(screen.queryByRole("button", { name: "К результатам" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Поиск" }),
  );
  expect((await open()).input.value).toBe("");
});

test("editing a result filter preserves the unsubmitted team draft", async () => {
  const account = fixture();
  render(<Window account={account} />);
  await submitSearch("from:anya выпуск");
  const editor = await open();
  await changeScope(within(editor.form), other.displayName);
  fireEvent.click(within(editor.form).getByRole("button", { name: "Файлы" }));
  fireEvent.change(editor.input, { target: { value: "отдельный черновик" } });
  fireEvent.keyDown(editor.input, { key: "Escape" });
  fireEvent.click(
    screen.getByRole("button", { name: "Убрать фильтр от Анна" }),
  );
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(2),
  );
  const restored = await open();
  expect(restored.input.value).toBe("отдельный черновик");
  expect(
    within(restored.form).getByRole("button", { name: "Файлы", pressed: true }),
  ).toBeTruthy();
  await within(restored.form).findByRole("button", { name: /Где искать.*Юг/ });
});

test("cancelling the result editor restores focus to its opener", async () => {
  render(<Window account={fixture()} />);
  await submitSearch("выпуск");
  const opener = screen.getByRole("button", { name: /, выпуск$/ });
  opener.focus();
  fireEvent.click(opener);
  const input = within(await screen.findByRole("dialog")).getByRole("combobox");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("result edits use the displayed query and preserve the independent header draft", async () => {
  const account = fixture();
  render(<Window account={account} />);
  await submitSearch("выпуск");
  const header = await open();
  await changeScope(within(header.form), other.displayName);
  fireEvent.click(within(header.form).getByRole("button", { name: "Файлы" }));
  fireEvent.change(header.input, { target: { value: "отдельный черновик" } });
  fireEvent.keyDown(header.input, { key: "Escape" });
  const resultEdit = screen.getByRole("button", { name: /, выпуск$/ });
  fireEvent.click(resultEdit);
  const result = within(await screen.findByRole("dialog"));
  const input = result.getByRole<HTMLInputElement>("combobox");
  expect(input.value).toBe("выпуск");
  expect(
    result.getByRole("button", { name: "Сообщения", pressed: true }),
  ).toBeTruthy();
  await result.findByRole("button", { name: /Где искать.*Север/ });
  fireEvent.change(input, { target: { value: "уточнение" } });
  fireEvent.keyDown(input, { key: "Escape" });
  fireEvent.click(resultEdit);
  const reopened = within(await screen.findByRole("dialog"));
  expect(reopened.getByRole<HTMLInputElement>("combobox").value).toBe(
    "уточнение",
  );
  fireEvent.click(reopened.getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: /, уточнение$/ });
  const restored = await open();
  expect(restored.input.value).toBe("отдельный черновик");
  expect(
    within(restored.form).getByRole("button", { name: "Файлы", pressed: true }),
  ).toBeTruthy();
  await within(restored.form).findByRole("button", { name: /Где искать.*Юг/ });
});

test("a bare slash search opens the same retained team query as the header", async () => {
  const account = fixture();
  render(<Window account={account} command="" />);
  const header = await open();
  await changeScope(within(header.form), other.displayName);
  fireEvent.change(header.input, { target: { value: "черновик" } });
  fireEvent.keyDown(header.input, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Поиск командой" }));
  const editor = within(await screen.findByRole("dialog"));
  const input = editor.getByRole<HTMLInputElement>("combobox");
  expect(input.value).toBe("черновик");
  await editor.findByRole("button", { name: /Где искать.*Юг/ });
  fireEvent.click(editor.getByRole("button", { name: "Файлы" }));
  fireEvent.keyDown(input, { key: "Escape" });
  const retained = await open();
  expect(retained.input.value).toBe("черновик");
  expect(
    within(retained.form).getByRole("button", { name: "Файлы", pressed: true }),
  ).toBeTruthy();
  expect(account.readSearchTimezone).not.toHaveBeenCalled();
});

test("a pending slash command locks the submitted kind and preserves the header draft", async () => {
  const account = fixture();
  const zone = deferred<string>();
  account.readSearchTimezone.mockReturnValueOnce(zone.promise);
  render(<Window account={account} command="выпуск" />);
  const header = await open();
  fireEvent.change(header.input, { target: { value: "черновик" } });
  fireEvent.keyDown(header.input, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Поиск командой" }));
  const dialog = within(await screen.findByRole("dialog"));
  const files = dialog.getByRole<HTMLButtonElement>("button", {
    name: "Файлы",
  });
  expect(files.disabled).toBe(true);
  fireEvent.click(files);
  await act(async () => zone.resolve("UTC"));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readFileSearchPage).not.toHaveBeenCalled();
  expect((await open()).input.value).toBe("черновик");
});

test("a successful slash search opens subsequent edits on the selected result tab", async () => {
  const account = fixture();
  const zone = deferred<string>();
  account.readSearchTimezone.mockReturnValueOnce(zone.promise);
  render(<Window account={account} command="выпуск" />);
  fireEvent.click(screen.getByRole("button", { name: "Поиск командой" }));
  const form = await screen.findByRole("dialog");
  expect(within(form).getByRole<HTMLInputElement>("combobox").value).toBe(
    "выпуск",
  );
  await act(async () => zone.resolve("UTC"));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
  await screen.findByText(tooltipText("release.pdf"));
  const restored = await open();
  expect(
    within(restored.form).getByRole("button", { name: "Файлы", pressed: true }),
  ).toBeTruthy();
});

test("a pending page can revoke rows while the results are collapsed", async () => {
  const account = fixture();
  render(<Window account={account} drawerControls />);
  await submitSearch("выпуск");
  const pending =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  account.readPostSearchPage.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
  fireEvent.click(screen.getByRole("button", { name: "Свернуть" }));
  await act(async () =>
    pending.reject(new ResponseError(new Response(null, { status: 403 }))),
  );
  fireEvent.click(screen.getByRole("button", { name: "К результатам" }));
  await screen.findByText("Эти результаты больше недоступны.");
  expect(screen.queryByRole("button", { name: "Готово к выпуску" })).toBeNull();
  expect(account.readPostSearchPage).toHaveBeenCalledTimes(2);
  expect(account.rememberTeamSearch).toHaveBeenCalledOnce();
});

test("marks only the displayed result's words and exposes thread context without rendering server markup", async () => {
  const account = fixture();
  const noMatch = "m".repeat(26);
  const missing = "n".repeat(26);
  const at = Date.UTC(2026, 10, 18, 12);
  account.readPostSearchPage.mockResolvedValue({
    items: [
      {
        id: post,
        channelId: channel,
        userId: "u".repeat(26),
        rootId: "r".repeat(26),
        createAt: at,
        message: 'Первый **экрана** <img src="https://example.test/test.png">',
        cards: [],
      },
      { id: noMatch, channelId: channel, message: "Второй экран", cards: [] },
      { id: missing, channelId: channel, message: "Третий экран", cards: [] },
    ],
    matches: { [post]: ["экрана"], [noMatch]: [] },
    isEnd: true,
    firstInaccessiblePostTime: 0,
  });
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "экран in:releases -черновик" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  const first = await screen.findByRole("button", {
    name: /^Первый экрана/,
    description: /Анна.*Релизы.*ответ в обсуждении/,
  });
  const row = first.closest("li");
  const byline = row?.querySelector(".search-result-byline");
  expect(first.getAttribute("aria-describedby")).toBe(byline?.id);
  expect(row?.querySelector("mark")?.textContent).toBe("экрана");
  expect(row?.querySelector("img")).toBeNull();
  expect(row?.querySelector("time")?.dateTime).toBe(new Date(at).toISOString());
  expect(
    screen
      .getByRole("button", { name: "Второй экран" })
      .closest("li")
      ?.querySelector("mark"),
  ).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Третий экран" })
      .closest("li")
      ?.querySelector("mark")?.textContent,
  ).toBe("экран");
});

test("searches from the header, switches tabs without losing results and returns to the draft", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.click(
    await within(form).findByRole("button", { name: "from:anya выпуск" }),
  );
  expect(input.value).toBe("from:anya выпуск");
  expect(
    await screen.findByRole("button", { name: "Готово к выпуску" }),
  ).toBeTruthy();
  expect(account.rememberTeamSearch).toHaveBeenCalledWith(
    team.id,
    "from:anya выпуск",
  );
  expect(account.readPostSearchPage).toHaveBeenCalledWith(
    {
      teamId: team.id,
      terms: "from:anya выпуск",
      isOrSearch: false,
      includeDeletedChannels: true,
      timeZoneOffsetSeconds: 20700,
      page: 0,
    },
    expect.any(AbortSignal),
  );
  fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
  expect(await screen.findByText(tooltipText("release.pdf"))).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Сообщения/ }));
  expect(screen.getByRole("button", { name: "Готово к выпуску" })).toBeTruthy();
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Закрыть поиск" }));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Черновик" })
      .value,
  ).toBe("незаконченный текст");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Поиск" }),
  );
});
test.each(["field", "recent row"])(
  "Enter on the %s starts exactly one team search",
  async (origin) => {
    const account = fixture();
    const user = userEvent.setup();
    render(<Window account={account} />);
    const { form, input } = await open();
    const term = origin === "field" ? "план" : "from:anya выпуск";
    if (origin === "recent row") {
      const row = await within(form).findByRole("button", { name: term });
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(row);
    } else {
      await user.type(input, term);
    }
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Готово к выпуску" });
    expect(account.rememberTeamSearch.mock.calls).toEqual([[team.id, term]]);
    expect(account.readPostSearchPage).toHaveBeenCalledOnce();
    expect(account.readPostSearchPage.mock.calls[0][0]).toMatchObject({
      teamId: team.id,
      terms: term,
      page: 0,
    });
    expect(account.readFileSearchPage).not.toHaveBeenCalled();
  },
);

test.each([
  ["saved", "Нет соединения."],
  ["missing team", "Не удалось сохранить недавние запросы."],
  ["storage error", "Не удалось сохранить недавние запросы."],
])(
  "an offline recent query stays focused and editable after %s",
  async (outcome, message) => {
    const account = fixture();
    const saving = deferred<boolean>();
    account.rememberTeamSearch.mockReturnValueOnce(saving.promise);
    const user = userEvent.setup();
    render(<Window account={account} online={false} />);
    const { form, input } = await open();
    await within(form).findByRole("button", { name: "from:anya выпуск" });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(account.rememberTeamSearch).toHaveBeenCalledOnce();
    expect(input.value).toBe("from:anya выпуск");
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    await user.keyboard("x{Enter}");
    expect(input.value).toBe("from:anya выпуск");
    expect(account.rememberTeamSearch).toHaveBeenCalledOnce();
    await act(async () => {
      if (outcome === "storage error")
        saving.reject(new Error("disk unavailable"));
      else saving.resolve(outcome === "saved");
    });
    expect((await within(form).findByRole("alert")).textContent).toBe(message);
    expect(input.readOnly).toBe(false);
    expect(document.activeElement).toBe(input);
    await user.keyboard("!");
    expect(input.value).toBe("from:anya выпуск!");
    expect(account.readSearchTimezone).not.toHaveBeenCalled();
    expect(account.readPostSearchPage).not.toHaveBeenCalled();
  },
);

test("a slow first team's history cannot populate the second team's list or take its focus", async () => {
  const account = fixture();
  const previous = deferred<string[]>();
  account.readRecentTeamSearches.mockImplementation((id) =>
    id === team.id ? previous.promise : Promise.resolve(["обсуждение юга"]),
  );
  render(<Window account={account} />);
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  const current = await within(form).findByRole("button", {
    name: "обсуждение юга",
  });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(current);
  await act(async () => previous.resolve(["только для севера"]));
  expect(within(form).queryByText("только для севера")).toBeNull();
  expect(current.isConnected).toBe(true);
  expect(document.activeElement).toBe(current);
  expect(account.readRecentTeamSearches.mock.calls).toEqual([
    [team.id],
    [other.id],
  ]);
});

test("keyboard navigation removes the selected recent term and restores focus after the last deletion", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  const first = await within(form).findByRole("button", {
    name: "from:anya выпуск",
  });
  const second = within(form).getByRole("button", { name: "ретро" });
  fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowUp" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  const announcement = form.querySelector(".search-recent-status");
  expect(announcement?.textContent).toBe("");
  fireEvent.keyDown(second, { key: "Backspace" });
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(
    await within(form).findByText("Убрали «ретро» из недавних."),
  ).toBeTruthy();
  expect(form.querySelector(".search-recent-status")).toBe(announcement);
  fireEvent.keyDown(first, { key: "Delete" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(
    await within(form).findByText("Убрали «from:anya выпуск» из недавних."),
  ).toBeTruthy();
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("typing hides past terms and a late deletion does not take focus from another scope", async () => {
  const account = fixture();
  account.readRecentTeamSearches.mockImplementation(async (id) =>
    id === team.id ? ["from:anya выпуск", "ретро"] : ["южная история"],
  );
  let finish!: () => void;
  account.forgetTeamSearch.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<Window account={account} />);
  const { form, input } = await open();
  const first = await within(form).findByRole("button", {
    name: "from:anya выпуск",
  });
  fireEvent.change(input, { target: { value: "новый запрос" } });
  expect(first.isConnected).toBe(false);
  fireEvent.change(input, { target: { value: "" } });
  const control = await within(form).findByRole("button", {
    name: "Удалить запрос, ретро",
  });
  control.focus();
  fireEvent.click(control);
  await changeScope(within(form), other.displayName);
  const south = await within(form).findByRole("button", {
    name: "южная история",
  });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(south);
  await act(async () => finish());
  expect(document.activeElement).toBe(south);
  expect(within(form).queryByText("ретро")).toBeNull();
  expect(account.forgetTeamSearch.mock.calls).toEqual([[team.id, "ретро"]]);
  expect(account.readRecentTeamSearches.mock.calls).toEqual([
    [team.id],
    [other.id],
  ]);
  expect(within(form).queryByText("Убрали «ретро» из недавних.")).toBeNull();
});

test("all-team search removes scoped filters, retains the date and skips recent history", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, {
    target: { value: "from:anya план in:dev after:2026-01-01" },
  });
  await changeScope(within(form), "Все команды");
  expect(input.value).toBe("план after:2026-01-01");
  expect(within(form).getByText(/Сняли from:anya и in:dev/)).toBeTruthy();
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(
    within(screen.getByRole("complementary")).getByText(
      /Сняли from:anya и in:dev/,
    ),
  ).toBeTruthy();
  expect(account.rememberTeamSearch).not.toHaveBeenCalled();
  expect(account.readPostSearchPage.mock.calls[0]?.[0].teamId).toBeNull();
});

test("resuming a refined search restores scrolling without a focused result", async () => {
  const account = fixture();
  render(<Window account={account} drawerControls />);
  await submitSearch("выпуск from:anya");
  fireEvent.click(
    await screen.findByRole("button", { name: "Убрать фильтр от Анна" }),
  );
  const result = await screen.findByRole("button", {
    name: "Готово к выпуску",
  });
  const list = result.closest(".search-result-list");
  if (!list) throw Error("Missing results list");
  list.scrollTop = 367;
  fireEvent.click(screen.getByRole("button", { name: "Свернуть результаты" }));
  fireEvent.click(screen.getByRole("button", { name: "К результатам" }));
  const resumed = await screen.findByRole("button", {
    name: "Готово к выпуску",
  });
  expect(resumed.closest(".search-result-list")?.scrollTop).toBe(367);
  expect(account.readPostSearchPage).toHaveBeenCalledTimes(2);
});

test("removes one condition with the keyboard, preserves literal phrases and restores focus", async () => {
  const account = fixture();
  const user = userEvent.setup();
  render(<Window account={account} />);
  const { form, input } = await open();
  const initial =
    '"снимки  from:literal" in:#release from:anya after:2026-11-17';
  fireEvent.change(input, { target: { value: initial } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  const heading = screen.getByRole("heading", { name: "Результаты поиска" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  const author = screen.getByRole("button", { name: "Убрать фильтр от Анна" });
  const second =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  account.readPostSearchPage.mockReturnValueOnce(second.promise);
  author.focus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("button", { name: "Готово к выпуску" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Убрать фильтр от Анна" }),
  ).toBeNull();
  const date = screen.getByRole("button", {
    name: "Убрать фильтр после 2026-11-17",
  });
  expect(document.activeElement).toBe(date);
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(2),
  );
  expect(account.readPostSearchPage.mock.calls[1]?.[0]).toMatchObject({
    teamId: team.id,
    terms: '"снимки  from:literal" in:#release after:2026-11-17',
  });
  await act(async () =>
    second.resolve({
      items: [],
      isEnd: true,
      matches: null,
      firstInaccessiblePostTime: 0,
    }),
  );
  expect(
    screen.getByRole("heading", {
      name: 'Нет результатов для «"снимки from:literal" in:#release after:2026-11-17»',
    }).textContent,
  ).toBe(
    'Нет результатов для «"снимки  from:literal" in:#release after:2026-11-17»',
  );
  expect(document.activeElement).toBe(date);
});

test("the latest scope owns the results, and a late reply cannot close a newly opened search", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, {
    target: { value: "экран channel:#release -from:anya before:2026-11-17" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  const pendingSouth =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  account.readPostSearchPage.mockReturnValueOnce(pendingSouth.promise);
  const panel = () => within(screen.getByRole("complementary"));
  const { items } = await options(panel());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(items.getByRole("option", { name: other.displayName }));
    expect(
      panel().getByText(/Сняли channel:#release и -from:anya/),
    ).toBeTruthy();
    expect(panel().queryByText("Ищем в «Юг»…")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(panel().getByText("Ищем в «Юг»…")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
  expect(document.activeElement).toBe(scopeButton(panel()));
  expect(screen.queryByRole("button", { name: "Готово к выпуску" })).toBeNull();
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(2),
  );
  const old = account.readPostSearchPage.mock.calls[1];
  expect(old?.[0]).toMatchObject({
    teamId: other.id,
    terms: "экран before:2026-11-17",
  });
  const lastTimezone = deferred<string>();
  account.readSearchTimezone.mockReturnValueOnce(lastTimezone.promise);
  await changeScope(panel(), "Все команды");
  expect(old?.[1]?.aborted).toBe(true);
  await waitFor(() =>
    expect(account.readSearchTimezone).toHaveBeenCalledTimes(3),
  );
  fireEvent.click(screen.getByRole("button", { name: "Поиск" }));
  const reopened = await screen.findByRole("dialog");
  const edit = within(reopened).getByRole<HTMLInputElement>("combobox");
  expect(edit.readOnly).toBe(false);
  fireEvent.change(edit, { target: { value: "другой запрос" } });
  await act(async () => {
    pendingSouth.resolve({
      items: [
        {
          id: post,
          channelId: channel,
          message: "Устаревшая строка",
          cards: [],
        },
      ],
      isEnd: true,
      matches: null,
      firstInaccessiblePostTime: 0,
    });
    lastTimezone.resolve("UTC");
  });
  expect(screen.getByRole("dialog")).toBe(reopened);
  expect(edit.value).toBe("другой запрос");
  expect(screen.queryByText("Устаревшая строка")).toBeNull();
  expect(account.readPostSearchPage.mock.calls[2]?.[0]).toMatchObject({
    teamId: null,
    terms: "экран before:2026-11-17",
  });
});

test("removing the final condition leaves an empty editable panel and sends no request", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "in:релизы" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(
    screen.getByRole("button", { name: "Убрать фильтр в # релизы" }),
  );
  expect(screen.getByText("Что найти?")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Изменить запрос" }),
  );
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  expect(account.rememberTeamSearch).toHaveBeenCalledOnce();
});

test("cancelling a dialog submission leaves its interrupted results query recoverable", async () => {
  const account = fixture();
  render(<Window account={account} />);
  await submitSearch("выпуск");
  const scope = deferred<string>();
  const dialog = deferred<string>();
  account.readSearchTimezone
    .mockReturnValueOnce(scope.promise)
    .mockReturnValueOnce(dialog.promise);
  const panel = () => within(screen.getByRole("complementary"));
  await changeScope(panel(), other.displayName);
  await waitFor(() =>
    expect(account.readSearchTimezone).toHaveBeenCalledTimes(2),
  );
  fireEvent.click(
    panel().getByRole("button", { name: "Изменить запрос, выпуск" }),
  );
  const form = await screen.findByRole("dialog");
  fireEvent.change(within(form).getByRole("combobox"), {
    target: { value: "черновой запрос" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await waitFor(() =>
    expect(account.readSearchTimezone).toHaveBeenCalledTimes(3),
  );
  fireEvent.click(within(form).getByRole("button", { name: "Закрыть поиск" }));
  await act(async () => {
    scope.resolve("UTC");
    dialog.resolve("UTC");
  });
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  expect(panel().getByRole("alert").textContent).toBe("Поиск прерван.");
  fireEvent.click(panel().getByRole("button", { name: "Повторить" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readPostSearchPage.mock.calls[1]?.[0]).toMatchObject({
    teamId: other.id,
    terms: "выпуск",
  });
});

test("opening and closing the query editor preserves a results error", async () => {
  const account = fixture();
  render(<Window account={account} />);
  await submitSearch("выпуск from:anya");
  account.readSearchTimezone.mockRejectedValueOnce(new Error("server failed"));
  const panel = () => within(screen.getByRole("complementary"));
  fireEvent.click(
    panel().getByRole("button", { name: "Убрать фильтр от Анна" }),
  );
  expect((await panel().findByRole("alert")).textContent).toBe(
    "Поиск в «Север» не выполнен",
  );
  fireEvent.click(
    panel().getByRole("button", { name: "Изменить запрос, выпуск" }),
  );
  const form = await screen.findByRole("dialog");
  account.readSearchTimezone.mockRejectedValueOnce(new Error("profile failed"));
  fireEvent.change(within(form).getByRole("combobox"), {
    target: { value: "другой выпуск" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  expect((await within(form).findByRole("alert")).textContent).toBe(
    "Не удалось загрузить настройки поиска.",
  );
  fireEvent.click(within(form).getByRole("button", { name: "Закрыть поиск" }));
  expect(panel().getByRole("alert").textContent).toBe(
    "Поиск в «Север» не выполнен",
  );
  expect(panel().getByRole("button", { name: "Повторить" })).toBeTruthy();
});

test("retrying the same results query keeps focus and the unsubmitted refinement", async () => {
  const account = fixture();
  const user = userEvent.setup();
  render(<Window account={account} />);
  await submitSearch("выпуск from:anya");
  account.readSearchTimezone.mockRejectedValueOnce(new Error("server failed"));
  fireEvent.click(
    screen.getByRole("button", { name: "Убрать фильтр от Анна" }),
  );
  const retry = await screen.findByRole("button", { name: "Повторить" });
  const edit = screen.getByRole("button", { name: "Изменить запрос, выпуск" });
  fireEvent.click(edit);
  const refinement = within(await screen.findByRole("dialog")).getByRole(
    "combobox",
  );
  fireEvent.change(refinement, { target: { value: "уточнить выпуск" } });
  fireEvent.keyDown(refinement, { key: "Escape" });
  const repeated = deferred<string>();
  account.readSearchTimezone.mockReturnValueOnce(repeated.promise);
  retry.focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => repeated.reject(new Error("server still failed")));
  expect(document.activeElement).toBe(retry);
  await user.keyboard("{Enter}");
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(document.activeElement).toBe(edit);
  await user.keyboard("{Enter}");
  const restored = within(await screen.findByRole("dialog"));
  expect(restored.getByRole<HTMLInputElement>("combobox").value).toBe(
    "уточнить выпуск",
  );
});

test("a slow directory response supplies the scope selector after command results open", async () => {
  const account = fixture();
  const directory =
    deferred<Awaited<ReturnType<typeof account.readJoinedTeams>>>();
  account.readJoinedTeams.mockReturnValueOnce(directory.promise);
  render(<Window account={account} command="выпуск" />);
  fireEvent.click(screen.getByRole("button", { name: "Поиск командой" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(screen.queryByRole("button", { name: scopeName })).toBeNull();
  expect(account.readJoinedTeams).toHaveBeenCalledOnce();
  await act(async () =>
    directory.resolve({ teams: [team, other], selectedTeam: team.id }),
  );
  const { items } = await options();
  expect(items.getByRole("option", { name: "Юг" })).toBeTruthy();
  fireEvent(
    screen.getByRole("dialog", { name: "Где искать" }),
    new Event("cancel", { cancelable: true }),
  );
  expect(account.readJoinedTeams).toHaveBeenCalledOnce();
});

test("labels channel and author exclusions without doubled prepositions", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const terms = "выпуск -from:anya -in:#dev";
  await submitSearch(terms);
  expect(
    screen.getByRole("button", { name: "Убрать фильтр кроме автора Анна" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Убрать фильтр кроме канала # dev" }),
  ).toBeTruthy();
  expect(account.readPostSearchPage.mock.calls[0]?.[0].terms).toBe(terms);
});
test("the offline team can remove a recent query, save another and leave the network idle", async () => {
  const account = fixture();
  render(<Window account={account} online={false} restricted />);
  const { form, input } = await open();
  expect(within(form).queryByRole("button", { name: scopeName })).toBeNull();
  expect(within(form).queryByRole("button", { name: "Файлы" })).toBeNull();
  const remove = await within(form).findByRole("button", {
    name: "Удалить запрос, from:anya выпуск",
  });
  remove.focus();
  fireEvent.click(remove);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(form).getByRole("button", { name: "ретро" }),
    ),
  );
  fireEvent.change(input, { target: { value: "выпуск" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  expect(await within(form).findByRole("alert")).toHaveProperty(
    "textContent",
    "Нет соединения.",
  );
  expect(account.rememberTeamSearch).toHaveBeenCalledWith(team.id, "выпуск");
  expect(account.readSearchTimezone).not.toHaveBeenCalled();
});
test("closing the form while its timezone is pending cannot start a result session", async () => {
  const account = fixture();
  let finish!: (s: string) => void;
  account.readSearchTimezone.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "план" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await waitFor(() =>
    expect(account.readSearchTimezone).toHaveBeenCalledOnce(),
  );
  fireEvent.click(within(form).getByRole("button", { name: "Закрыть поиск" }));
  await act(async () => finish("UTC"));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test("a changed server policy discards results and keeps the next search within the current team", async () => {
  const account = fixture();
  const window = render(<Window account={account} />);
  const { form, input } = await open();
  await changeScope(within(form), "Все команды");
  fireEvent.change(input, { target: { value: "выпуск" } });
  fireEvent.click(within(form).getByRole("button", { name: "Файлы" }));
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByText(tooltipText("release.pdf"));
  window.rerender(<Window account={account} restricted />);
  expect(screen.queryByText(tooltipText("release.pdf"))).toBeNull();
  const next = await open();
  expect(
    within(next.form).queryByRole("button", { name: scopeName }),
  ).toBeNull();
  expect(within(next.form).queryByRole("button", { name: "Файлы" })).toBeNull();
  fireEvent.change(next.input, { target: { value: "повтор" } });
  fireEvent.click(within(next.form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readPostSearchPage.mock.calls[0]?.[0].teamId).toBe(team.id);
});

test("retains existing results through a page error and retries the same page", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "релиз" } });
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(
    false,
  );
  expect(account.rememberTeamSearch).not.toHaveBeenCalled();
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  account.readPostSearchPage.mockRejectedValueOnce(new TypeError("network"));
  fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
  await screen.findByText("Не удалось загрузить результаты.");
  expect(screen.getByRole("button", { name: "Готово к выпуску" })).toBeTruthy();
  account.readPostSearchPage.mockResolvedValueOnce({
    items: [],
    isEnd: true,
    firstInaccessiblePostTime: 101,
    matches: {},
  });
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await screen.findByText("Часть старых результатов недоступна.");
  expect(screen.getByRole("button", { name: "Готово к выпуску" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
  expect(account.readPostSearchPage.mock.calls.map(([q]) => q.page)).toEqual([
    0, 1, 1,
  ]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test("counts only loaded result kinds, including zero and message-only mode", async () => {
  const panel = () =>
    within(screen.getByRole("complementary", { name: "Результаты поиска" }));
  const account = fixture();
  account.readFileSearchPage.mockResolvedValue({
    items: [],
    isEnd: true,
    firstInaccessibleFileTime: 0,
  });
  const view = render(<Window account={account} />);
  await submitSearch("выпуск");
  const files = panel().getByRole("button", { name: "Файлы" });
  expect(files.querySelector(".search-count")).toBeNull();
  fireEvent.click(files);
  await waitFor(() =>
    expect(files.querySelector(".search-count")?.textContent).toBe("0"),
  );
  view.unmount();
  render(<Window account={fixture()} restricted />);
  await submitSearch("другой");
  expect(panel().queryByRole("button", { name: /Файлы/ })).toBeNull();
  expect(panel().getByText("Сообщения · 1")).toBeTruthy();
});
test("editing a file search keeps the displayed team and submitted scope while the directory is pending", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  fireEvent.change(input, { target: { value: "release" } });
  fireEvent.click(within(form).getByRole("button", { name: "Файлы" }));
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByText(tooltipText("release.pdf"));
  const directory =
    deferred<Awaited<ReturnType<typeof account.readJoinedTeams>>>();
  account.readJoinedTeams.mockReturnValueOnce(directory.promise);
  fireEvent.click(
    screen.getByRole("button", { name: "Изменить запрос, release" }),
  );
  const edit = await screen.findByRole("dialog");
  expect(scopeButton(within(edit)).textContent).toContain(other.displayName);
  const terms = within(edit).getByRole("combobox");
  fireEvent.change(terms, { target: { value: "release 2" } });
  const editedForm = terms.closest("form");
  if (!editedForm) throw Error("Missing search form");
  fireEvent.submit(editedForm);
  await screen.findByRole("button", { name: "Изменить запрос, release 2" });
  expect(
    account.readFileSearchPage.mock.calls.map(([q]) => [q.teamId, q.terms]),
  ).toEqual([
    [other.id, "release"],
    [other.id, "release 2"],
  ]);
  expect(account.rememberTeamSearch).toHaveBeenLastCalledWith(
    other.id,
    "release 2",
  );
  await act(async () =>
    directory.resolve({ teams: [team, other], selectedTeam: team.id }),
  );
});

test("each edited query reads the current profile timezone; both tabs and pagination keep its offset", async () => {
  const account = fixture();
  account.readSearchTimezone
    .mockResolvedValueOnce("Asia/Kathmandu")
    .mockResolvedValueOnce("UTC");
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "on:2026-01-01" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
  await screen.findByText(tooltipText("release.pdf"));
  expect(
    account.readFileSearchPage.mock.calls[0]?.[0].timeZoneOffsetSeconds,
  ).toBe(20700);
  fireEvent.click(
    screen.getByRole("button", { name: "Изменить запрос, on:2026-01-01" }),
  );
  const edit = await screen.findByRole("dialog");
  fireEvent.change(within(edit).getByRole("combobox"), {
    target: { value: "after:2026-01-02" },
  });
  fireEvent.click(within(edit).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", {
    name: "Изменить запрос, after:2026-01-02",
  });
  await screen.findByText(tooltipText("release.pdf"));
  expect(
    account.readFileSearchPage.mock.calls.map(([q]) => [
      q.terms,
      q.timeZoneOffsetSeconds,
    ]),
  ).toEqual([
    ["on:2026-01-01", 20700],
    ["after:2026-01-02", 0],
  ]);
  fireEvent.click(screen.getByRole("button", { name: /Сообщения/ }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(3),
  );
  expect(
    account.readPostSearchPage.mock.calls.map(([q]) => [
      q.terms,
      q.page,
      q.timeZoneOffsetSeconds,
    ]),
  ).toEqual([
    ["on:2026-01-01", 0, 20700],
    ["after:2026-01-02", 0, 0],
    ["after:2026-01-02", 1, 0],
  ]);
  expect(account.readSearchTimezone).toHaveBeenCalledTimes(2);
});

test("removing two recent queries remains correct when the second deletion completes first", async () => {
  const account = fixture();
  const a = "from:anya выпуск",
    b = "ретро";
  const first = deferred<void>(),
    second = deferred<void>();
  let stored = [a, b];
  account.readRecentTeamSearches.mockImplementation(async () => [...stored]);
  account.forgetTeamSearch.mockImplementation(async (_id, term) => {
    await (term === a ? first : second).promise;
    stored = stored.filter((row) => row !== term);
  });
  render(<Window account={account} />);
  const { form, input } = await open();
  const removeA = await within(form).findByRole("button", {
    name: `Удалить запрос, ${a}`,
  });
  const removeB = within(form).getByRole("button", {
    name: `Удалить запрос, ${b}`,
  });
  removeA.focus();
  fireEvent.click(removeA);
  removeB.focus();
  fireEvent.click(removeB);
  await act(async () => second.resolve());
  expect(within(form).queryByRole("button", { name: b })).toBeNull();
  expect(within(form).getByRole("button", { name: a })).toBeTruthy();
  await act(async () => first.resolve());
  expect(within(form).queryByRole("button", { name: a })).toBeNull();
  expect(document.activeElement).toBe(input);
});

test("a team removed from the refreshed directory cannot submit an edited query until the user selects another scope", async () => {
  const account = fixture();
  account.readJoinedTeams.mockResolvedValue({
    teams: [team, other, third],
    selectedTeam: team.id,
  });
  render(<Window account={account} membership={[team, other, third]} />);
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  fireEvent.change(input, { target: { value: "выпуск" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  account.readJoinedTeams.mockResolvedValueOnce({
    teams: [team, third],
    selectedTeam: team.id,
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Изменить запрос, выпуск" }),
  );
  const edit = await screen.findByRole("dialog");
  await within(edit).findByText("Команда недоступна. Выберите другую команду.");
  const { items } = await options(within(edit));
  const removed = items.getByRole("option", {
    name: "Юг",
    selected: true,
    description: "Команда недоступна",
  });
  expect(removed.getAttribute("aria-disabled")).toBe("true");
  fireEvent(
    screen.getByRole("dialog", { name: "Где искать" }),
    new Event("cancel", { cancelable: true }),
  );
  const run = within(edit).getByRole<HTMLButtonElement>("button", {
    name: "Найти",
  });
  expect(run.disabled).toBe(true);
  if (!run.form) throw Error("Missing search form");
  fireEvent.submit(run.form);
  expect(account.rememberTeamSearch).toHaveBeenCalledTimes(1);
  await changeScope(within(edit), "Север — эта команда");
  fireEvent.click(run);
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledTimes(2),
  );
  expect(account.readPostSearchPage.mock.calls.map(([q]) => q.teamId)).toEqual([
    other.id,
    team.id,
  ]);
});

test("a delayed snapshot of recent terms cannot restore a later deletion", async () => {
  const account = fixture();
  const a = "from:anya выпуск",
    b = "ретро";
  const late = deferred<string[]>();
  account.readRecentTeamSearches
    .mockResolvedValueOnce([a, b])
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce([]);
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.click(
    await within(form).findByRole("button", { name: `Удалить запрос, ${a}` }),
  );
  await waitFor(() =>
    expect(account.readRecentTeamSearches).toHaveBeenCalledTimes(2),
  );
  const removeB = within(form).getByRole("button", {
    name: `Удалить запрос, ${b}`,
  });
  removeB.focus();
  fireEvent.click(removeB);
  await waitFor(() => expect(within(form).queryByRole("list")).toBeNull());
  await act(async () => late.resolve([b]));
  expect(within(form).queryByRole("list")).toBeNull();
  expect(document.activeElement).toBe(input);
});

test("a late search response keeps the open scope list focused without scrolling or sending another query", async () => {
  const account = fixture();
  const response =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  const original = account.readPostSearchPage.getMockImplementation();
  if (!original) throw Error("Missing result");
  account.readPostSearchPage.mockReturnValueOnce(response.promise);
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, {
    target: { value: "снимки in:release after:2026-11-17" },
  });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  const results = within(
    await screen.findByRole("complementary", { name: "Результаты поиска" }),
  );
  const { list, items } = await options(results);
  fireEvent.keyDown(list, { key: "ArrowDown" });
  const active = items.getByRole("option", { name: "Юг" });
  const selected = items.getByRole("option", { selected: true });
  list.scrollTop = 17;
  const firstCall = account.readPostSearchPage.mock.calls[0];
  if (!firstCall) throw Error("No pending request");
  const released = await original(...firstCall);
  await act(async () => response.resolve(released));
  await results.findByRole("button", { name: "Готово к выпуску" });
  expect(screen.getByRole("listbox", { name: "Где искать" })).toBe(list);
  expect(document.activeElement).toBe(list);
  expect(list.scrollTop).toBe(17);
  expect(list.getAttribute("aria-activedescendant")).toBe(active.id);
  expect(selected.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(list, { key: "Escape" });
  expect(document.activeElement).toBe(scopeButton(results));
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Черновик" })
      .value,
  ).toBe("незаконченный текст");
});

test("a revoked scope closes its open list, cancels the old result, and keeps the typed draft", async () => {
  const account = fixture();
  account.readJoinedTeams.mockResolvedValue({
    teams: [team, other, third],
    selectedTeam: team.id,
  });
  const response =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  account.readPostSearchPage.mockReturnValueOnce(response.promise);
  const rendered = render(
    <Window account={account} membership={[team, other, third]} />,
  );
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  fireEvent.change(input, { target: { value: "снимки after:2026-11-17" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledOnce(),
  );
  const request = account.readPostSearchPage.mock.calls[0]?.[1];
  const results = within(
    await screen.findByRole("complementary", { name: "Результаты поиска" }),
  );
  fireEvent.click(
    results.getByRole("button", {
      name: "Изменить запрос, снимки after:2026-11-17",
    }),
  );
  const edit = await screen.findByRole("dialog");
  const editor = within(edit);
  const draft = editor.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(draft, { target: { value: "черновик" } });
  const original = scopeButton(editor);
  await options(editor);
  account.readJoinedTeams.mockResolvedValue({
    teams: [team, third],
    selectedTeam: team.id,
  });
  rendered.rerender(<Window account={account} membership={[team, third]} />);
  await editor.findByText("Команда недоступна. Выберите другую команду.");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(original);
  expect(draft.value).toBe("черновик");
  expect(request?.aborted).toBe(true);
  const submit = editor.getByRole<HTMLButtonElement>("button", {
    name: "Найти",
  });
  expect(submit.disabled).toBe(true);
  if (!submit.form) throw Error("Missing search form");
  fireEvent.submit(submit.form);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  const { list, items } = await options(editor);
  const revoked = items.getByRole("option", {
    name: other.displayName,
    selected: true,
  });
  expect(revoked.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(revoked);
  expect(list).toBe(document.activeElement);
  fireEvent.keyDown(list, { key: "Escape" });
  fireEvent.click(editor.getByRole("button", { name: "Закрыть поиск" }));
  await results.findByText("Команда недоступна");
  await act(async () =>
    response.resolve({
      items: [
        {
          id: post,
          channelId: channel,
          message: "Запоздалый результат",
          cards: [],
        },
      ],
      isEnd: true,
      firstInaccessiblePostTime: 0,
      matches: null,
    }),
  );
  expect(
    results.queryByRole("button", { name: "Запоздалый результат" }),
  ).toBeNull();
  await changeScope(results, "Север — эта команда");
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readPostSearchPage.mock.calls.map(([q]) => q.teamId)).toEqual([
    other.id,
    team.id,
  ]);
});

test("losing the only alternative scope leaves an explicit edit action and ignores its late response", async () => {
  const account = fixture();
  const response =
    deferred<Awaited<ReturnType<typeof account.readPostSearchPage>>>();
  account.readPostSearchPage.mockReturnValueOnce(response.promise);
  const rendered = render(<Window account={account} />);
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  const terms = "выпуск in:design from:egor after:2026-11-17";
  fireEvent.change(input, { target: { value: terms } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  const results = within(
    await screen.findByRole("complementary", { name: "Результаты поиска" }),
  );
  const { list } = await options(results);
  expect(document.activeElement).toBe(list);
  const firstRequest = account.readPostSearchPage.mock.calls[0];
  expect(firstRequest?.[0].teamId).toBe(other.id);
  account.readJoinedTeams.mockResolvedValue({
    teams: [team],
    selectedTeam: team.id,
  });
  rendered.rerender(<Window account={account} membership={[team]} />);
  await results.findByText("Команда недоступна");
  expect(firstRequest?.[1]?.aborted).toBe(true);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(results.queryByRole("button", { name: scopeName })).toBeNull();
  const summary = results.getByRole("button", {
    name: `Изменить запрос, ${terms}`,
  });
  await waitFor(() => expect(document.activeElement).toBe(summary));
  await act(async () =>
    response.resolve({
      items: [
        { id: post, channelId: channel, message: "Поздний ответ", cards: [] },
      ],
      firstInaccessiblePostTime: 0,
      isEnd: true,
      matches: null,
    }),
  );
  expect(results.queryByRole("button", { name: "Поздний ответ" })).toBeNull();
  fireEvent.click(results.getByRole("button", { name: "Изменить запрос" }));
  const editor = within(await screen.findByRole("dialog"));
  expect(editor.queryByRole("button", { name: scopeName })).toBeNull();
  const draft = editor.getByRole<HTMLInputElement>("combobox");
  expect(draft.value).toBe("выпуск after:2026-11-17");
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  fireEvent.click(editor.getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(
    account.readPostSearchPage.mock.calls.map(([query]) => [
      query.teamId,
      query.terms,
    ]),
  ).toEqual([
    [other.id, terms],
    [team.id, "выпуск after:2026-11-17"],
  ]);
});

test("a search draft in the open picker falls back to the sole team and restores input focus", async () => {
  const account = fixture();
  const rendered = render(<Window account={account} />);
  const { form, input } = await open();
  await changeScope(within(form), other.displayName);
  fireEvent.change(input, { target: { value: "старый запрос" } });
  fireEvent.click(within(form).getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(
    screen.getByRole("button", { name: "Изменить запрос, старый запрос" }),
  );
  const reopenedDialog = await screen.findByRole("dialog");
  const editor = within(reopenedDialog);
  const draft = editor.getByRole<HTMLInputElement>("combobox");
  fireEvent.change(draft, {
    target: { value: "черновик in:design from:egor after:2026-11-17" },
  });
  const { list } = await options(editor);
  expect(document.activeElement).toBe(list);
  account.readJoinedTeams.mockResolvedValue({
    teams: [team],
    selectedTeam: team.id,
  });
  rendered.rerender(<Window account={account} membership={[team]} />);
  await waitFor(() =>
    expect(editor.queryByRole("button", { name: scopeName })).toBeNull(),
  );
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("черновик after:2026-11-17");
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  fireEvent(reopenedDialog, new Event("cancel", { cancelable: true }));
  const results = within(
    screen.getByRole("complementary", { name: "Результаты поиска" }),
  );
  fireEvent.click(results.getByRole("button", { name: "Изменить запрос" }));
  const reopened = within(await screen.findByRole("dialog"));
  expect(reopened.getByRole<HTMLInputElement>("combobox").value).toBe(
    "черновик after:2026-11-17",
  );
  expect(reopened.getByText(/Сняли in:design/).textContent).toContain(
    "Сняли in:design и from:egor",
  );
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
  fireEvent.click(reopened.getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readPostSearchPage.mock.calls[1]?.[0]).toMatchObject({
    teamId: team.id,
    terms: "черновик after:2026-11-17",
  });
});

test("the initial search has no scope menu before a team list or with only the current team", async () => {
  const account = fixture();
  const pending =
    deferred<Awaited<ReturnType<typeof account.readJoinedTeams>>>();
  account.readJoinedTeams.mockReturnValueOnce(pending.promise);
  render(<Window account={account} membership={[team]} />);
  const { form, input } = await open();
  const dialog = within(form);
  expect(dialog.queryByRole("button", { name: scopeName })).toBeNull();
  await act(async () =>
    pending.resolve({ teams: [team], selectedTeam: team.id }),
  );
  expect(dialog.queryByRole("button", { name: scopeName })).toBeNull();
  fireEvent.change(input, { target: { value: "поиск в своей команде" } });
  fireEvent.click(dialog.getByRole("button", { name: "Найти" }));
  await screen.findByRole("button", { name: "Готово к выпуску" });
  expect(account.readPostSearchPage.mock.calls[0]?.[0].teamId).toBe(team.id);
});

test("accepts a team author by keyboard without submitting and dismisses choices before the dialog", async () => {
  const account = fixture();
  const person = {
    id: "a".repeat(26),
    username: "anna",
    firstName: "Anna",
    lastName: "",
    nickname: "",
    remoteUsername: "",
  };
  account.readSearchAuthors.mockResolvedValue([
    person,
    { ...person, id: "b".repeat(26), username: "anya", deleteAt: 12 },
  ]);
  render(<Window account={account} />);
  const { input, form } = await open();
  fireEvent.click(within(form).getByRole("button", { name: "from:" }));
  await screen.findByRole("option", { name: /anna/ });
  expect(account.readSearchAuthors).toHaveBeenLastCalledWith(
    team.id,
    "",
    expect.any(AbortSignal),
  );
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(input.value).toBe("from:");
  const selected = screen.getByRole("option", { name: /anya/ });
  expect(selected.textContent).toContain("Деактивирован");
  selected.scrollIntoView = vi.fn();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(selected.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  const viewport = form.querySelector(".modal-scroll") as HTMLElement;
  viewport.scrollTop = 90;
  selected.scrollIntoView = () => {
    viewport.scrollTop = 0;
  };
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("from:");
  expect(viewport.scrollTop).toBe(0);
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(input.value).toBe("from:");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("from:anya ");
  expect(fireEvent.keyDown(input, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(account.rememberTeamSearch).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "-from:a" } });
  await screen.findByRole("option", { name: /anna/ });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("dialog")).toBe(form);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("one backdrop click closes the editor with visible choices and restores its opener", async () => {
  render(<Window account={fixture()} />);
  const opener = screen.getByRole("button", { name: "Поиск" });
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "on:2024-02-2" } });
  await within(form).findByRole("listbox");
  const point = {
    pointerId: 1,
    isPrimary: true,
    clientX: -2,
    clientY: -2,
    button: 0,
  };
  fireEvent.pointerDown(form, point);
  fireEvent.pointerUp(form, point);
  fireEvent.click(form, { ...point, detail: 1 });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});
test("choosing a second filter replaces the unfinished chip before submission", async () => {
  const account = fixture();
  account.readSearchChannels.mockResolvedValue([
    {
      id: channel,
      teamId: team.id,
      name: "general",
      displayName: "General",
      kind: "O",
      deleteAt: 0,
    },
  ]);
  render(<Window account={account} />);
  const { form, input } = await open();
  const ui = within(form);
  fireEvent.click(ui.getByRole("button", { name: "from:" }));
  fireEvent.click(ui.getByRole("button", { name: "in:" }));
  fireEvent.click(await ui.findByRole("option", { name: /General/ }));
  expect(input.value).toBe("in:general ");
  fireEvent.click(ui.getByRole("button", { name: "Найти" }));
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledOnce(),
  );
  expect(account.readPostSearchPage.mock.calls[0][0].terms).toBe("in:general");
});

test("keeps a completed date quoted in the draft and history but sends its calendar value", async () => {
  const account = fixture();
  render(<Window account={account} />);
  const { form, input } = await open();
  const ui = within(form);
  const draft = 'release on:"2024-02-2" later';
  fireEvent.change(input, { target: { value: draft } });
  input.setSelectionRange(draft.indexOf('2"') + 1, draft.indexOf('2"') + 1);
  fireEvent.select(input);
  fireEvent.click(await ui.findByRole("option", { name: /2024-02-29/ }));
  const completed = 'release on:"2024-02-29" later';
  expect(input.value).toBe(completed);
  fireEvent.click(ui.getByRole("button", { name: "Найти" }));
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledOnce(),
  );
  expect(account.rememberTeamSearch).toHaveBeenCalledWith(team.id, completed);
  expect(account.readPostSearchPage.mock.calls[0][0].terms).toBe(
    "release on:2024-02-29 later",
  );
  await screen.findByRole("button", { name: "Готово к выпуску" });
  fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
  await waitFor(() =>
    expect(account.readFileSearchPage.mock.calls[0]?.[0].terms).toBe(
      "release on:2024-02-29 later",
    ),
  );
});

test("an assisted completion preserves and reports an earlier empty qualifier before sending", async () => {
  const account = fixture();
  account.readSearchChannels.mockResolvedValue([
    {
      id: channel,
      teamId: team.id,
      name: "general",
      displayName: "General",
      kind: "O",
      deleteAt: 0,
    },
  ]);
  render(<Window account={account} />);
  const { form, input } = await open();
  const ui = within(form);
  fireEvent.change(input, { target: { value: "from: in:gen" } });
  fireEvent.click(await ui.findByRole("option", { name: /General/ }));
  const submit = ui.getByRole("button", { name: "Найти" });
  fireEvent.click(submit);
  expect(input.value).toBe("from: in:general ");
  expect(ui.getByRole("status").textContent).toBe("Заполните from:");
  expect(input.selectionStart).toBe(5);
  expect(document.activeElement).toBe(input);
  expect(account.rememberTeamSearch).not.toHaveBeenCalled();
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "from:anna in:general" } });
  fireEvent.click(submit);
  await waitFor(() =>
    expect(account.readPostSearchPage).toHaveBeenCalledOnce(),
  );
  expect(account.readPostSearchPage.mock.calls[0][0].terms).toBe(
    "from:anna in:general",
  );
});
test("a refine chip preserves the selected text and announces an empty async response", async () => {
  const account = fixture();
  const read =
    deferred<Awaited<ReturnType<SearchAccount["readSearchAuthors"]>>>();
  account.readSearchAuthors.mockReturnValue(read.promise);
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: 'release "screens"' } });
  input.setSelectionRange(2, 9);
  fireEvent.click(within(form).getByRole("button", { name: "from:" }));
  expect(input.value).toBe('release "screens" from:');
  expect(input.selectionStart).toBe(input.value.length);
  const feedback = within(form).getByRole("status");
  feedback.scrollIntoView = vi.fn();
  expect(feedback.textContent).toBe("");
  await act(async () => read.resolve([]));
  expect(within(form).getByRole("status")).toBe(feedback);
  expect(feedback.textContent).not.toBe("");
  expect(feedback.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  expect(document.activeElement).toBe(input);
});
test("returning to a prefix waits for its fresh author lookup", async () => {
  const account = fixture();
  const second =
    deferred<Awaited<ReturnType<SearchAccount["readSearchAuthors"]>>>();
  const third =
    deferred<Awaited<ReturnType<SearchAccount["readSearchAuthors"]>>>();
  account.readSearchAuthors
    .mockResolvedValueOnce([
      {
        id: "a".repeat(26),
        username: "anna",
        firstName: "Anna",
        lastName: "",
        nickname: "",
        remoteUsername: "",
      },
    ])
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(third.promise);
  render(<Window account={account} />);
  const { input } = await open();
  fireEvent.change(input, { target: { value: "from:a" } });
  await screen.findByRole("option", { name: /anna/ });
  fireEvent.change(input, { target: { value: "from:b" } });
  fireEvent.change(input, { target: { value: "from:a" } });
  expect(account.readSearchAuthors).toHaveBeenCalledTimes(3);
  expect(account.readSearchAuthors.mock.calls[1][2]?.aborted).toBe(true);
  expect(input.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("from:a");
  await act(async () => third.reject(Error("refused")));
  expect(
    await screen.findByText("Ошибка загрузки. Введите вручную."),
  ).toBeTruthy();
  expect(screen.queryByRole("option")).toBeNull();
});
test("Escape closes the editor and aborts suggestions while the list is hidden", async () => {
  const account = fixture();
  const people =
    deferred<Awaited<ReturnType<SearchAccount["readSearchAuthors"]>>>();
  account.readSearchAuthors.mockReturnValue(people.promise);
  render(<Window account={account} />);
  const { input } = await open();
  fireEvent.change(input, { target: { value: "from:a" } });
  await waitFor(() => expect(account.readSearchAuthors).toHaveBeenCalledOnce());
  expect(screen.queryByRole("listbox")).toBeNull();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.readSearchAuthors.mock.calls[0][2]?.aborted).toBe(true);
});

test("drops previous team replies, permits manual values after refusal and gives all teams calendar dates", async () => {
  const account = fixture();
  const first =
    deferred<Awaited<ReturnType<SearchAccount["readSearchChannels"]>>>();
  account.readSearchChannels
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(Error("refused"));
  render(<Window account={account} />);
  const { form, input } = await open();
  fireEvent.change(input, { target: { value: "in:" } });
  await waitFor(() =>
    expect(account.readSearchChannels).toHaveBeenCalledTimes(1),
  );
  await changeScope(within(form), other.displayName);
  expect(input.value).toBe("");
  expect(account.readSearchChannels.mock.calls[0][2]?.aborted).toBe(true);
  fireEvent.change(input, { target: { value: "in:new" } });
  await screen.findByText("Ошибка загрузки. Введите вручную.");
  await act(async () =>
    first.resolve([
      {
        id: channel,
        teamId: team.id,
        name: "old",
        displayName: "Old team",
        kind: "O",
        deleteAt: 0,
      },
    ]),
  );
  expect(screen.queryByRole("option", { name: /Old team/ })).toBeNull();
  await changeScope(within(form), "Все команды");
  fireEvent.change(input, { target: { value: "in:manual" } });
  await screen.findByText("Во всех командах вводите вручную.");
  expect(account.readSearchChannels).toHaveBeenCalledTimes(2);
  fireEvent.change(input, { target: { value: "before:2024-02-2" } });
  const day = await screen.findByRole("option", { name: /2024-02-29/ });
  fireEvent.click(day);
  expect(input.value).toBe("before:2024-02-29 ");
  expect(account.readPostSearchPage).not.toHaveBeenCalled();
});

test.each(["posts", "files"])(
  "%s keep the result edge and its focus across a disconnect",
  async (kind) => {
    const files = kind === "files";
    const account = fixture({ moreFiles: files });
    const view = render(<Window account={account} />);
    await submitSearch("релиз");
    const heading = screen.getByRole("heading", { name: "Результаты поиска" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    if (files) {
      fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
      await screen.findByText(tooltipText("release.pdf"));
    }
    const read = files
      ? account.readFileSearchPage
      : account.readPostSearchPage;
    const more = screen.getByRole("button", { name: "Показать ещё" });
    more.focus();
    view.rerender(<Window account={account} online={false} />);
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Без сети · релиз").closest("header")).toBeTruthy();
    expect(screen.getByText("Нет соединения.").getAttribute("role")).toBe(
      "status",
    );
    expect(
      screen.getByRole("button", { name: "Изменить запрос, релиз" }),
    ).toBeTruthy();
    for (const key of ["Enter", " "])
      expect(fireEvent.keyDown(more, { key })).toBe(false);
    fireEvent.click(more);
    expect(read).toHaveBeenCalledOnce();
    view.rerender(<Window account={account} />);
    expect(read).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(more);
    expect(screen.queryByText("Нет соединения.")).toBeNull();
    read.mockRejectedValueOnce(new TypeError("network"));
    fireEvent.click(more);
    const retry = await screen.findByRole("button", { name: "Повторить" });
    retry.focus();
    view.rerender(<Window account={account} online={false} />);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(read).toHaveBeenCalledTimes(2);
    view.rerender(<Window account={account} />);
    expect(document.activeElement).toBe(retry);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(read.mock.calls.map(([q]) => q.page)).toEqual([0, 1, 1]);
  },
);

test("offline completed searches do not gain a continuation on reconnect", async () => {
  const account = fixture();
  const view = render(<Window account={account} />);
  await submitSearch("релиз");
  fireEvent.click(screen.getByRole("button", { name: "Файлы" }));
  await screen.findByText(tooltipText("release.pdf"));
  for (const online of [false, true]) {
    view.rerender(<Window account={account} online={online} />);
    expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Повторить" })).toBeNull();
  }
  expect(account.readFileSearchPage).toHaveBeenCalledOnce();
});
