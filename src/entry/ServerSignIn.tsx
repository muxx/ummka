import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform";
import { useWorkspaceBack } from "../channels/use-workspace-back";
import { getDeviceLaunchContext } from "../mattermost/device-launch";
import {
  enteredServerUrl,
  InstallationAddressError,
  inspectInstallation,
} from "../mattermost/inspect-installation";
import { useInstallingUpdate } from "../updates/AppUpdates";
import { EntryLinkOutcome } from "./EntryLinkOutcome";
import { EntryWindow } from "./EntryWindow";
import { type EntryLanguage, entryText } from "./language";
import { SavedServerPicker } from "./SavedServerPicker";
import {
  type SignedInPresentation,
  type SignInLink,
  SignInMethods,
} from "./SignInMethods";
import { deviceStorageIssue, sessionText } from "./session-text";
import type { EntryLinkResult } from "./use-system-permalink";
import "./connect.css";

type Profile = Awaited<ReturnType<typeof inspectInstallation>>;
type Issue =
  | InstallationAddressError["issue"]
  | "missing"
  | "network"
  | "storage"
  | "keyring";
type Methods = {
  name: "profile";
  profile: Profile;
  enteredAddress?: string;
  picker?: Picker;
  returnFromPicker?: boolean;
};
type Picker = {
  name: "servers";
  previous: Methods;
  choose: (serverUrl: string) => Promise<void>;
  focusAdd?: boolean;
};
type Step =
  | { name: "address"; issue?: Issue; picker?: Picker }
  | { name: "checking"; restoring: boolean; picker?: Picker }
  | Methods
  | Picker;

export function ServerSignIn({
  language,
  savedServer,
  link,
  linkResult,
  noticeForServer,
  installations,
  selectSaved,
  connect,
  onAccountChanged,
  addFromPicker,
}: {
  language: EntryLanguage;
  savedServer?: string;
  link?: SignInLink & { target: { serverUrl: string } };
  linkResult?: EntryLinkResult;
  noticeForServer?: (visibleServer?: string) => ReactNode;
  installations?: readonly string[];
  selectSaved?: (serverUrl: string) => Promise<void>;
  connect: (serverUrl: string, signal: AbortSignal) => Promise<void>;
  onAccountChanged: (signedIn?: SignedInPresentation) => void;
  addFromPicker?: {
    installations: readonly string[];
    select: (url: string, signal: AbortSignal) => Promise<void>;
    onBack: (signal: AbortSignal) => Promise<void>;
  };
}) {
  const installing = useInstallingUpdate();
  const text = entryText[language];
  const [address, setAddress] = useState(savedServer ?? "");
  const [connectedInstallations, setConnectedInstallations] =
    useState<readonly string[]>();
  const savedInstallations = link
    ? installations
    : (connectedInstallations ?? installations);
  const [step, setStep] = useState<Step>(
    savedServer ? { name: "checking", restoring: true } : { name: "address" },
  );
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const addressGroup = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const coldOutcome = useRef(!savedServer && linkResult !== undefined);
  const returnToField = useRef(addFromPicker !== undefined);
  const closeShownOutcome = useRef<(() => void) | undefined>(undefined);
  const closeOutcome = step.name === "servers" ? undefined : linkResult?.close;
  // An arrival that has not reached this form belongs on the next screen.
  useLayoutEffect(() => {
    closeShownOutcome.current = closeOutcome;
  }, [closeOutcome]);

  const inspect = useCallback(
    async (input: string, explicit: boolean, picker?: Picker) => {
      if (active.current) return;
      const request = new AbortController();
      active.current = request;
      setStep({ name: "checking", restoring: !explicit, picker });
      let readingDevice = false;
      try {
        if (explicit && addFromPicker) {
          const address = enteredServerUrl(input);
          if (addFromPicker.installations.includes(address)) {
            readingDevice = true;
            await addFromPicker.select(address, request.signal);
            return;
          }
        }
        const profile = await inspectInstallation(input, request.signal);
        if (request.signal.aborted) return;
        if (explicit) {
          readingDevice = true;
          await connect(profile.serverUrl, request.signal);
          if (request.signal.aborted) return;
          const context = await getDeviceLaunchContext();
          if (request.signal.aborted) return;
          if (context.status !== "first_launch") closeShownOutcome.current?.();
          if (
            context.status === "ready" &&
            context.serverUrl === profile.serverUrl
          ) {
            onAccountChanged({
              serverUrl: context.serverUrl,
              userId: context.userId,
              siteName: profile.siteName.trim(),
            });
            return;
          }
          if (
            context.status !== "sign_in_required" ||
            context.serverUrl !== profile.serverUrl
          ) {
            onAccountChanged();
            return;
          }
          setConnectedInstallations(context.installations);
          if (picker) {
            picker = {
              ...picker,
              previous: { name: "profile", profile },
            };
          }
        }
        setStep({
          name: "profile",
          profile,
          enteredAddress: explicit ? input : undefined,
          picker,
        });
      } catch (error) {
        if (request.signal.aborted) return;
        const issue = readingDevice
          ? deviceStorageIssue(error)
          : error instanceof InstallationAddressError
            ? error.issue
            : error instanceof ResponseError && error.response.status === 404
              ? "missing"
              : "network";
        setStep({ name: "address", issue, picker });
      } finally {
        if (active.current === request) active.current = null;
      }
    },
    [addFromPicker, connect, onAccountChanged],
  );

  // The saved-server Back button must own the request from the first visible frame.
  useLayoutEffect(() => {
    if (savedServer) void inspect(savedServer, false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [savedServer, inspect]);
  useLayoutEffect(() => {
    if (
      step.name === "address" &&
      (coldOutcome.current || returnToField.current || step.issue)
    ) {
      const focusHeading =
        isMobile &&
        (coldOutcome.current ||
          ((step.picker || addFromPicker) && !step.issue));
      (focusHeading ? heading.current : field.current)?.focus({
        preventScroll: Boolean(focusHeading),
      });
      coldOutcome.current = false;
      returnToField.current = false;
    }
  }, [addFromPicker, step]);
  const showAddressOutcome =
    linkResult !== undefined &&
    step.name !== "profile" &&
    step.name !== "servers";
  useLayoutEffect(() => {
    if (!isMobile || !showAddressOutcome) return;
    const group = addressGroup.current;
    const pane = group?.closest(".entry-pane");
    const body = pane?.closest(".entry-body");
    if (!group || !pane || !body) return;
    const keepAddressVisible = () => {
      if (
        field.current === document.activeElement &&
        Number.parseFloat(getComputedStyle(body).scrollPaddingBlockEnd) > 0
      ) {
        group.scrollIntoView({ block: "nearest" });
      }
    };
    keepAddressVisible();
    const observer = new ResizeObserver(keepAddressVisible);
    observer.observe(body);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [showAddressOutcome]);
  const picker = "picker" in step ? step.picker : undefined;
  function backFromAdd() {
    if (!addFromPicker || active.current) return;
    const request = new AbortController();
    active.current = request;
    void addFromPicker
      .onBack(request.signal)
      .catch(() => {
        if (!request.signal.aborted)
          setStep({ name: "address", issue: "storage" });
      })
      .finally(() => {
        if (active.current === request) active.current = null;
      });
  }
  const backToServers =
    step.name === "address"
      ? picker
        ? () => setStep({ ...picker, focusAdd: true })
        : addFromPicker
          ? backFromAdd
          : null
      : null;
  const back =
    step.name === "checking" && step.restoring && !link
      ? {
          label: text.back,
          activate: () => {
            active.current?.abort();
            active.current = null;
            returnToField.current = true;
            setStep({ name: "address" });
          },
        }
      : backToServers
        ? { label: text.backToServers, activate: backToServers }
        : undefined;
  useWorkspaceBack(false, back?.activate ?? null);
  const visibleServer =
    step.name === "servers"
      ? step.previous.profile.serverUrl
      : step.name === "profile"
        ? step.profile.serverUrl
        : savedServer;
  const formLink = visibleServer === link?.target.serverUrl ? link : undefined;
  function withNotice(form: ReactNode) {
    return (
      <>
        {form}
        {!formLink && !linkResult && noticeForServer?.(visibleServer)}
      </>
    );
  }
  if (step.name === "servers") {
    return withNotice(
      <SavedServerPicker
        language={language}
        currentUrl={step.previous.profile.serverUrl}
        currentName={step.previous.profile.siteName}
        installations={savedInstallations ?? []}
        linkedUrl={link?.target.serverUrl}
        focusAdd={step.focusAdd === true}
        onChoose={step.choose}
        onClose={() => setStep({ ...step.previous, returnFromPicker: true })}
        onAdd={() => {
          setAddress("");
          returnToField.current = true;
          setStep({ name: "address", picker: step });
        }}
      />,
    );
  }
  if (step.name === "profile") {
    const enteredAddress = step.enteredAddress;
    const restored = enteredAddress === undefined;
    return withNotice(
      <SignInMethods
        key={step.profile.serverUrl}
        profile={step.profile}
        language={language}
        link={formLink}
        linkResult={linkResult}
        restored={restored}
        returnFromPicker={step.returnFromPicker}
        onOtherServer={
          selectSaved &&
          savedInstallations &&
          (formLink ? savedInstallations.length > 1 : restored)
            ? () =>
                setStep({
                  name: "servers",
                  previous: step,
                  choose: selectSaved,
                })
            : undefined
        }
        onAccountChanged={(signedIn) => {
          closeShownOutcome.current?.();
          onAccountChanged(signedIn);
        }}
        onBack={
          restored
            ? undefined
            : () => {
                returnToField.current = true;
                setAddress(enteredAddress);
                setStep({ name: "address", picker: step.picker });
              }
        }
      />,
    );
  }
  const busy = step.name === "checking";
  const issue = step.name === "address" ? step.issue : undefined;
  const fieldIssue =
    issue &&
    issue !== "network" &&
    issue !== "missing" &&
    issue !== "storage" &&
    issue !== "keyring";
  return withNotice(
    <EntryWindow
      notice={
        linkResult && (
          <EntryLinkOutcome
            language={language}
            result={linkResult}
            onClose={() => {
              (isMobile ? heading.current : field.current)?.focus({
                preventScroll: isMobile,
              });
            }}
          />
        )
      }
      back={back}
    >
      <h1
        className={picker ? "entry-address-title" : undefined}
        ref={heading}
        tabIndex={-1}
      >
        {text.title}
      </h1>
      <p className="entry-lead">{text.lead}</p>
      <form
        className="entry-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void inspect(address, true, picker);
        }}
      >
        <div ref={addressGroup}>
          <label htmlFor="server-address">{text.address}</label>
          <input
            id="server-address"
            ref={field}
            type="url"
            name="url"
            dir="ltr"
            autoComplete="url"
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="chat.example.org/mattermost"
            value={address}
            readOnly={busy || installing}
            aria-invalid={fieldIssue || undefined}
            aria-describedby={issue ? "entry-hint entry-error" : "entry-hint"}
            onChange={(event) => {
              if (installing) return;
              setAddress(event.target.value);
              if (issue) setStep({ name: "address", picker });
            }}
          />
          <p id="entry-hint" className="entry-hint">
            {text.hint}
          </p>
          {issue && (
            <p id="entry-error" className="entry-error" role="alert">
              {issue === "storage" || issue === "keyring"
                ? sessionText[language][issue]
                : text[issue]}
            </p>
          )}
        </div>
        <button
          className="entry-primary"
          type="submit"
          aria-disabled={busy}
          aria-live="polite"
        >
          {busy ? text.busy : text.go}
        </button>
      </form>
      {formLink && !picker && (
        <button
          className="entry-secondary entry-decline-link"
          type="button"
          onClick={formLink.dismiss}
        >
          {text.declineLink}
        </button>
      )}
    </EntryWindow>,
  );
}
