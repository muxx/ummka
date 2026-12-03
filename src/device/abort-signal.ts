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
          function abort(this: AbortSignal) {
            for (const signal of signals)
              signal.removeEventListener("abort", abort);
            owner.abort(this.reason);
          }
          for (const signal of signals) signal.addEventListener("abort", abort);
        }
        return owner.signal;
      },
    });
  }
}
