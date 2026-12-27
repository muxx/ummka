import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChannelListStatus, channelListError } from "./ChannelListState.tsx";

afterEach(cleanup);

test.each([
  ["en", false, "Couldn’t load the list"],
  ["en", true, "Couldn’t load more items"],
  ["ru", false, "Не удалось загрузить список"],
  ["ru", true, "Часть списка не загрузилась"],
] as const)(
  "the %s read retry describes the failed request without guessing the cause (edge %s)",
  (language, edge, message) => {
    const read = vi.fn();
    const button = { current: null };
    const state = (running: boolean) => (
      <ChannelListStatus
        language={language}
        heading={{ current: null }}
        edge={edge}
        notice={channelListError(language, edge)}
        retry={{ running, read, button }}
      />
    );
    const view = render(state(false));
    const action = screen.getByRole("button");
    expect(screen.getByText(message)).toBeTruthy();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe(message + ".");
    expect(status.id).toBeTruthy();
    expect(action.getAttribute("aria-describedby")).toBe(status.id);
    fireEvent.click(action);
    view.rerender(state(true));
    expect(screen.getByRole("button")).toBe(action);
    expect(action.hasAttribute("aria-describedby")).toBe(false);
    expect(status.textContent).toBe("");
    fireEvent.click(action);
    expect(read).toHaveBeenCalledOnce();
  },
);
