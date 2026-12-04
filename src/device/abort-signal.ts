const detach = new WeakMap<AbortSignal, () => void>();

export function releaseAbortSignal(signal: AbortSignal) {
  detach.get(signal)?.();
}

export async function withAbortSignals<T>(
  signals: AbortSignal[],
  operation: (active: AbortSignal) => Promise<T>,
): Promise<T> {
  const active = AbortSignal.any(signals);
  try {
    active.throwIfAborted();
    return await operation(active);
  } finally {
    releaseAbortSignal(active);
  }
}

// WKWebView and Android System WebView gained these methods after AbortController.
export function installAbortSignalMethods() {
  if (typeof AbortSignal === "undefined") return;
  if (!AbortSignal.prototype.throwIfAborted) {
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", {
      configurable: true,
      writable: true,
      value(this: AbortSignal) {
        if (this.aborted)
          throw this.reason ?? new DOMException("Aborted", "AbortError");
      },
    });
  }
  if (!AbortSignal.any) {
    Object.defineProperty(AbortSignal, "any", {
      configurable: true,
      writable: true,
      value(signals: AbortSignal[]) {
        const owner = new AbortController();
        const ended = signals.find((signal) => signal.aborted);
        if (ended) owner.abort(ended.reason);
        else {
          function release() {
            for (const signal of signals)
              signal.removeEventListener("abort", abort);
            detach.delete(owner.signal);
          }
          function abort(this: AbortSignal) {
            release();
            owner.abort(this.reason);
          }
          detach.set(owner.signal, release);
          for (const signal of signals) signal.addEventListener("abort", abort);
        }
        return owner.signal;
      },
    });
  }
}
