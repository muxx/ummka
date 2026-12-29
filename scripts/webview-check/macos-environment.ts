type SendMacKey = (
  key: "right-down" | "right-up" | "escape" | "enter" | "find",
) => Promise<void>;
export type KeyDriver = (
  send: SendMacKey,
  completed?: (stage: string) => void,
) => () => void;

export function isHostedMac(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  return (
    platform === "darwin" &&
    ((env.GITHUB_ACTIONS === "true" &&
      env.RUNNER_ENVIRONMENT === "github-hosted") ||
      (env.CI === "true" && !!env.CM_BUILD_ID && !!env.CM_PROJECT_ID))
  );
}

if (import.meta.main && !isHostedMac(process.platform, process.env)) {
  process.exitCode = 1;
}
