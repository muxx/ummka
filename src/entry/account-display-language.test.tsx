import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { useAccountDisplayLanguage } from "./account-display-language.ts";
import { type EntryLanguage, entryLanguage } from "./language.ts";

const confirmedPolicy = { policy: {}, policyConfirmed: true };

test("detects a device language before mounting on an older WebView", () => {
  const descriptor = Object.getOwnPropertyDescriptor(Object, "hasOwn");
  let detected: string[];
  try {
    Object.defineProperty(Object, "hasOwn", { value: undefined });
    detected = [entryLanguage(["en-US"]), entryLanguage(["ru-RU"])];
  } finally {
    if (descriptor) Object.defineProperty(Object, "hasOwn", descriptor);
    else Reflect.deleteProperty(Object, "hasOwn");
  }
  expect(detected).toEqual(["en", "ru"]);
});

test("keeps the initial confirmed language when focus and a failed refresh arrive early", async () => {
  let resolveCache!: (language: string) => void;
  const cache = new Promise<string>((resolve) => {
    resolveCache = resolve;
  });
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(() => cache),
    refreshAccountDisplayLanguage: vi.fn().mockRejectedValue(Error("Offline")),
    updateAccountDisplayLanguage: vi.fn(),
  };
  const apply = vi.fn();
  const { result } = renderHook(() =>
    useAccountDisplayLanguage(
      connection,
      { online: true, ...confirmedPolicy },
      apply,
    ),
  );

  window.dispatchEvent(new Event("focus"));
  expect(connection.refreshAccountDisplayLanguage).not.toHaveBeenCalled();
  await act(async () => resolveCache("ru"));
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce();
  expect(result.current.locale).toBe("ru");
  expect(apply).toHaveBeenLastCalledWith("ru");
});

test("reads back an applied language when the write reply was lost", async () => {
  let server = "en";
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => server),
    refreshAccountDisplayLanguage: vi.fn(async () => server),
    updateAccountDisplayLanguage: vi.fn(async (language: string) => {
      server = language;
      throw Error("Response lost");
    }),
  };
  const apply = vi.fn();
  const { result } = renderHook(() =>
    useAccountDisplayLanguage(
      connection,
      { online: true, ...confirmedPolicy },
      apply,
    ),
  );
  await waitFor(() => expect(result.current.locale).toBe("en"));
  await act(async () => {
    await expect(result.current.change("ru")).resolves.toBe(true);
  });
  expect(connection.updateAccountDisplayLanguage).toHaveBeenCalledOnce();
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(2);
  expect(result.current.locale).toBe("ru");
  expect(apply).toHaveBeenLastCalledWith("ru");
});

test.each(["lost readback", "previous language"])(
  "keeps a save uncertain on %s and checks without writing twice",
  async (firstRead) => {
    const refresh = vi.fn().mockResolvedValueOnce("en");
    if (firstRead === "lost readback")
      refresh.mockRejectedValueOnce(Error("Readback lost"));
    else refresh.mockResolvedValueOnce("en");
    refresh.mockResolvedValueOnce("ru");
    const connection = {
      lifetime: new AbortController().signal,
      readCachedAccountDisplayLanguage: vi.fn(async () => "en"),
      refreshAccountDisplayLanguage: refresh,
      updateAccountDisplayLanguage: vi
        .fn()
        .mockRejectedValue(Error("Write reply lost")),
    };
    const { result } = renderHook(() =>
      useAccountDisplayLanguage(connection, {
        online: true,
        ...confirmedPolicy,
      }),
    );
    await waitFor(() => expect(result.current.locale).toBe("en"));
    let completion!: Promise<boolean>;
    act(() => {
      completion = result.current.change("ru");
    });
    await waitFor(() => expect(result.current.verificationPending).toBe(true));
    expect(result.current.changing).toBe(true);
    await expect(result.current.change("ru")).resolves.toBe(false);
    expect(connection.updateAccountDisplayLanguage).toHaveBeenCalledOnce();
    await act(async () => {
      result.current.check();
      await expect(completion).resolves.toBe(true);
    });
    expect(result.current.locale).toBe("ru");
    expect(connection.updateAccountDisplayLanguage).toHaveBeenCalledOnce();
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(3);
  },
);

test("uses a reconnect that arrives before a failed readback completes", async () => {
  let rejectRead!: (error: Error) => void;
  const pendingRead = new Promise<string>((_, reject) => {
    rejectRead = reject;
  });
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => "en"),
    refreshAccountDisplayLanguage: vi
      .fn()
      .mockResolvedValueOnce("en")
      .mockReturnValueOnce(pendingRead)
      .mockResolvedValueOnce("ru"),
    updateAccountDisplayLanguage: vi
      .fn()
      .mockRejectedValue(Error("Write reply lost")),
  };
  const { result, rerender } = renderHook(
    (online: boolean) =>
      useAccountDisplayLanguage(connection, { online, ...confirmedPolicy }),
    { initialProps: true },
  );
  await waitFor(() => expect(result.current.locale).toBe("en"));
  let completion!: Promise<boolean>;
  act(() => {
    completion = result.current.change("ru");
  });
  await waitFor(() =>
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(2),
  );
  rerender(false);
  rerender(true);
  await act(async () => rejectRead(Error("Readback lost on reconnect")));
  await expect(completion).resolves.toBe(true);
  expect(result.current.locale).toBe("ru");
  expect(connection.updateAccountDisplayLanguage).toHaveBeenCalledOnce();
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(3);
});

test("shares a pending signed profile refresh with focus", async () => {
  let resolveProfile!: (locale: string) => void;
  const profile = new Promise<string>((resolve) => {
    resolveProfile = resolve;
  });
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => "en"),
    refreshAccountDisplayLanguage: vi.fn(() => profile),
    updateAccountDisplayLanguage: vi.fn(),
  };
  const apply = vi.fn();
  const { result } = renderHook(() =>
    useAccountDisplayLanguage(
      connection,
      { online: true, ...confirmedPolicy },
      apply,
    ),
  );
  await waitFor(() =>
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce(),
  );
  window.dispatchEvent(new Event("focus"));
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce();
  await act(async () => resolveProfile("ru"));
  expect(result.current.locale).toBe("ru");
  expect(apply).toHaveBeenLastCalledWith("ru");
});

test("refreshes the saved language when a refused write superseded a signed read", async () => {
  let resolveRead!: (locale: string) => void;
  const heldRead = new Promise<string>((resolve) => {
    resolveRead = resolve;
  });
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => "en"),
    refreshAccountDisplayLanguage: vi
      .fn()
      .mockReturnValueOnce(heldRead)
      .mockResolvedValueOnce("ru"),
    updateAccountDisplayLanguage: vi
      .fn()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      ),
  };
  const { result } = renderHook(() =>
    useAccountDisplayLanguage(connection, { online: true, ...confirmedPolicy }),
  );
  await waitFor(() =>
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce(),
  );
  await act(async () => {
    await expect(result.current.change("ru")).resolves.toBe(false);
  });
  expect(result.current.locale).toBe("en");
  await act(async () => resolveRead("ru"));
  expect(result.current.locale).toBe("ru");
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(2);
});

test("uses a reconnect that arrives before a failed profile refresh completes", async () => {
  let rejectRefresh!: (error: Error) => void;
  const priorRead = new Promise<string>((_, reject) => {
    rejectRefresh = reject;
  });
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => "en"),
    refreshAccountDisplayLanguage: vi
      .fn()
      .mockReturnValueOnce(priorRead)
      .mockResolvedValueOnce("ru"),
    updateAccountDisplayLanguage: vi.fn(),
  };
  const { result, rerender } = renderHook(
    (online: boolean) =>
      useAccountDisplayLanguage(connection, { online, ...confirmedPolicy }),
    { initialProps: true },
  );
  await waitFor(() =>
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce(),
  );
  rerender(false);
  rerender(true);
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce();
  await act(async () => rejectRefresh(Error("Read lost on reconnect")));
  expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(2);
  expect(result.current.locale).toBe("ru");
});

test("a cleared profile uses the server default instead of the cached selection", async () => {
  const connection = {
    lifetime: new AbortController().signal,
    readCachedAccountDisplayLanguage: vi.fn(async () => "ru"),
    refreshAccountDisplayLanguage: vi.fn(async () => ""),
    updateAccountDisplayLanguage: vi.fn(),
  };
  const apply = vi.fn();
  const { result, rerender } = renderHook(
    (defaultDisplayLanguage: EntryLanguage) =>
      useAccountDisplayLanguage(
        connection,
        {
          online: true,
          policyConfirmed: true,
          policy: { defaultDisplayLanguage },
        },
        apply,
      ),
    { initialProps: "en" as EntryLanguage },
  );
  await waitFor(() => expect(result.current.locale).toBe(""));
  expect(apply).toHaveBeenLastCalledWith("en");
  rerender("ru");
  expect(apply).toHaveBeenLastCalledWith("ru");
  expect(connection.updateAccountDisplayLanguage).not.toHaveBeenCalled();
});

test.each([true, false])(
  "reconciles a lost reply across reconnect (%s before the loss)",
  async (reconnectFirst) => {
    let rejectWrite!: (error: Error) => void;
    const pendingWrite = new Promise<string>((_, reject) => {
      rejectWrite = reject;
    });
    let server = "en";
    const connection = {
      lifetime: new AbortController().signal,
      readCachedAccountDisplayLanguage: vi.fn(async () => server),
      refreshAccountDisplayLanguage: vi.fn(async () => server),
      updateAccountDisplayLanguage: vi.fn(
        (_language: EntryLanguage, _signal: AbortSignal) => pendingWrite,
      ),
    };
    const apply = vi.fn();
    const { result, rerender } = renderHook(
      (online: boolean) =>
        useAccountDisplayLanguage(
          connection,
          { online, ...confirmedPolicy },
          apply,
        ),
      { initialProps: true },
    );
    await waitFor(() => expect(result.current.locale).toBe("en"));
    let completion!: Promise<boolean>;
    act(() => {
      completion = result.current.change("ru");
    });
    const signal = connection.updateAccountDisplayLanguage.mock.calls[0][1];
    rerender(false);
    if (reconnectFirst) rerender(true);
    expect(signal.aborted).toBe(false);
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce();
    server = "ru";
    await act(async () => rejectWrite(Error("Response lost")));
    if (!reconnectFirst) {
      expect(result.current.changing).toBe(true);
      expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledOnce();
      rerender(true);
    }
    await act(async () => {
      await expect(completion).resolves.toBe(true);
    });
    expect(connection.updateAccountDisplayLanguage).toHaveBeenCalledOnce();
    expect(connection.refreshAccountDisplayLanguage).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith("ru");
  },
);
