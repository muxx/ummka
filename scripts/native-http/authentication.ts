import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export const authPrefix = "/Login%20Site//Blue/api/v4/users/";

export async function handleAuth(
  request: IncomingMessage,
  response: ServerResponse,
  visits: string[],
  waitForGate: (name: string) => Promise<void>,
) {
  assert.equal(request.headers.cookie, undefined);
  if (request.url === `${authPrefix}me`) {
    assert.equal(request.method, "GET");
    const auth = request.headers.authorization;
    assert(
      typeof auth === "string" &&
        [
          "saved",
          "replaced",
          "peer-admitted",
          "out-refused",
          "out-lost",
          "out-invalid",
          "out-new",
          "history-a",
          "form-mfa",
          "browser-ten",
          "reset-cancel",
          "reset-confirm",
          "reset-locked",
          "reset-expired",
          "reset-stale",
          "reset-stale-unconfirmed",
          "reset-stale-expired",
          "browser-expired",
          "browser-invalid",
          "browser-not-saved",
          "browser-twelve",
        ].some((name) => auth === `Bearer fixture-grant-${name}`),
    );
    visits.push(`me-${auth.slice("Bearer fixture-grant-".length)}`);
    if (auth === "Bearer fixture-grant-reset-locked")
      await waitForGate("lock-during-verification");
    if (
      auth === "Bearer fixture-grant-browser-expired" ||
      (auth === "Bearer fixture-grant-reset-expired" &&
        visits.includes("expire-waiting-reset")) ||
      auth === "Bearer fixture-grant-reset-stale-expired"
    ) {
      response.writeHead(401, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: "sign_in.expired",
          message: "synthetic-browser-csrf",
          detailed_error: auth,
        }),
      );
      return;
    }
    if (auth === "Bearer fixture-grant-browser-invalid") {
      response.end(JSON.stringify({ id: "invalid-id" }));
      return;
    }
    response.end(
      JSON.stringify({
        ...(auth === "Bearer fixture-grant-reset-stale" && {
          username: visits.includes("me-reset-confirm")
            ? "renamed"
            : "original",
        }),
        id:
          auth === "Bearer fixture-grant-peer-admitted"
            ? "b".repeat(26)
            : "Abc01234567890123456789012",
      }),
    );
    return;
  }
  assert.equal(request.method, "POST");
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  response.setHeader("Content-Type", "application/json");
  if (request.url === `${authPrefix}logout`) {
    const auth = request.headers.authorization;
    assert(
      typeof auth === "string" && auth.startsWith("Bearer fixture-grant-"),
    );
    assert.equal(bytes.length, 0);
    const name = auth.slice("Bearer fixture-grant-".length);
    visits.push(`logout-${name}`);
    await waitForGate(name);
    if (["no-reply", "out-lost", "peer-lost"].includes(name)) {
      request.socket.destroy();
    } else if (
      [
        "refused-logout",
        "refused",
        "out-refused",
        "history-unconfirmed",
        "reset-stale-unconfirmed",
      ].includes(name)
    ) {
      response
        .writeHead(403)
        .end(JSON.stringify({ id: "logout.refused", message: auth }));
    } else {
      response.end(
        JSON.stringify({
          status: ["bad-logout", "out-invalid"].includes(name) ? "FAIL" : "OK",
        }),
      );
    }
    return name;
  }
  assert.equal(request.url, `${authPrefix}login`);
  assert.equal(request.headers.authorization, undefined);
  assert.equal(request.headers["content-type"], "application/json");
  const input = JSON.parse(bytes.toString("utf8"));
  const name = input.login_id;
  assert.equal(typeof name, "string");
  assert.equal(
    input.password,
    name === "form-mfa" ? " fixture password " : "fixture-password",
  );
  if (name === "form-mfa") {
    assert.equal(input.ldap_only, "true");
    assert([undefined, "000000", "012345"].includes(input.token));
    if (input.token !== "012345") {
      visits.push(
        input.token === undefined ? "form-challenge" : "form-rejected-code",
      );
      response.writeHead(401).end(
        JSON.stringify({
          id:
            input.token === undefined
              ? "mfa.validate_token.authenticate.app_error"
              : "api.user.check_user_mfa.bad_code.app_error",
        }),
      );
      return;
    }
  }
  if (name === "ordinary")
    assert.deepEqual(input, {
      login_id: name,
      password: "fixture-password",
      token: "fixture-code",
      ldap_only: "true",
    });
  visits.push(`login-${name}`);
  if (name === "password-quitting") await waitForGate("late-login");
  if (name === "redirect") {
    response.writeHead(302, { Location: "/destination" }).end();
  } else if (name === "mfa" || name === "foreign-header") {
    response.setHeader("Token", "fixture-error-header");
    response.writeHead(401).end(
      JSON.stringify({
        id: "mfa.validate_token.authenticate.app_error",
        message: name === "mfa" ? "fixture-password" : "fixture-error-header",
        request_id: name === "mfa" ? "fixture-code" : "request-1",
        detailed_error: input.password,
      }),
    );
  } else if (name === "too-large") {
    response.setHeader("Token", "fixture-large");
    response.write('{"id":"Abc01234567890123456789012"}');
    response.end(" ".repeat(1024 * 1024));
  } else if (name === "broken-error" || name === "broken-success") {
    response.writeHead(name === "broken-error" ? 403 : 200, {
      "Content-Length": 100,
      Token: "fixture-partial",
    });
    response.write('{"id":"', () => response.socket?.end());
  } else {
    if (name !== "missing")
      response.setHeader(
        "Token",
        name === "duplicate"
          ? ["fixture-one", "fixture-two"]
          : `fixture-grant-${name}`,
      );
    let id = "Abc01234567890123456789012";
    if (name === "bad-id") id = "me";
    if (name.startsWith("peer-")) id = "b".repeat(26);
    response
      .writeHead(name === "wrong-status" ? 201 : 200)
      .end(JSON.stringify({ id }));
  }
}

export function checkAuthVisits(visits: string[], android: boolean) {
  assert.deepEqual(visits, [
    "login-ordinary",
    "logout-ordinary",
    "login-mfa",
    "login-foreign-header",
    "login-broken-error",
    "login-missing",
    "login-duplicate",
    "login-bad-id",
    "login-wrong-status",
    "login-broken-success",
    "login-too-large",
    "login-redirect",
    "login-bad-logout",
    "logout-bad-logout",
    "login-refused-logout",
    "logout-refused-logout",
    "form-challenge",
    "form-challenge",
    "form-rejected-code",
    "login-form-mfa",
    "me-form-mfa",
    "form-challenge",
    "me-browser-ten",
    "me-browser-ten",
    "me-browser-expired",
    "me-browser-invalid",
    "me-browser-not-saved",
    "logout-browser-not-saved",
    "me-browser-ten",
    "me-browser-twelve",
    "me-browser-twelve",
    "login-saved",
    "me-saved",
    "login-mfa",
    "login-confirmed",
    "logout-confirmed",
    "login-refused",
    "logout-refused",
    "login-no-reply",
    "logout-no-reply",
    "me-saved",
    "me-saved",
    "login-empty",
    "logout-empty",
    "login-detached",
    "logout-detached",
    "me-saved",
    "login-replaced",
    "me-replaced",
    "me-replaced",
    "login-peer-conflict",
    "logout-peer-conflict",
    "login-peer-lost",
    "logout-peer-lost",
    "me-replaced",
    "login-peer-admitted",
    "me-peer-admitted",
    "login-out-success",
    "logout-out-success",
    "login-out-refused",
    "logout-out-refused",
    "me-out-refused",
    "login-out-lost",
    "logout-out-lost",
    "me-out-lost",
    "login-out-invalid",
    "logout-out-invalid",
    "me-out-invalid",
    "login-out-local-fail",
    "logout-out-local-fail",
    "login-out-dismiss",
    "logout-out-dismiss",
    "login-out-race",
    "logout-out-race",
    "login-out-new",
    "me-out-new",
    "login-history-first-fail",
    "logout-history-first-fail",
    "login-peer-history-first",
    "login-history-a",
    "login-history-rejected",
    "logout-history-rejected",
    "me-history-a",
    "login-history-old-out",
    "logout-history-old-out",
    "login-history-unconfirmed",
    "logout-history-unconfirmed",
    "login-history-unreadable",
    "logout-history-unreadable",
    "login-history-final",
    "logout-history-final",
    ...(android
      ? []
      : [
          "me-reset-cancel",
          "logout-reset-cancel",
          "login-reset-locked",
          "me-reset-locked",
          "logout-reset-locked",
          "login-reset-expired",
          "expire-waiting-reset",
          "me-reset-expired",
          "logout-reset-expired",
          "login-reset-stale-expired",
          "me-reset-stale",
          "me-reset-stale-unconfirmed",
          "me-reset-confirm",
          "me-reset-confirm",
          "me-reset-stale",
          "logout-reset-stale",
          "me-reset-stale-unconfirmed",
          "logout-reset-stale-unconfirmed",
          "me-reset-stale-expired",
          "logout-reset-stale-expired",
          "me-browser-quitting",
          "login-password-quitting",
          "logout-browser-quitting",
          "logout-password-quitting",
          "logout-browser-queued",
        ]),
  ]);
}
