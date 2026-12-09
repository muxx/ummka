import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";
import { nullableReceiptField } from "./team-member-correction.ts";

const emailInviteReceiptDescription =
  "Invitation receipts in request order. Mattermost lowercases each submitted address. Multiple inputs can produce the same receipt email. An `error` of `null` means Mattermost reported no error for the address. It does not confirm SMTP handoff because Mattermost can skip an address after a token write fails. A batch SMTP failure can attach `api.team.invite_members.unable_to_send_email.app_error` or `api.team.invite_members.unable_to_send_email_with_defaults.app_error` to every address that passed validation, including addresses already delivered to SMTP. Treat delivery for those addresses as unknown and avoid automatic retries.";
const emailInviteRateLimit =
  "A rate-limited batch returns HTTP 413 with `app.email.rate_limit_exceeded.app_error` before sending any mail. The AppError leaves retry and reset times unspecified.";

// Both handlers decode a MemberInvite and return per-address results in graceful mode.
// Preset profiles are outside the common request shape.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/member_invite.go#L11-L15
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/member_invite.go#L12-L26
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1419-L1530
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1656-L1781
export function correctTeamEmailInvite(source: Fields, newer: Fields) {
  const path = "/api/v4/teams/{team_id}/invite/email";
  const id = "InviteUsersToTeam";
  const reference = object(object(newer[path], path).post, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const media = object(object(body.content, id)["application/json"], id);
  const responses = object(result.responses, id);
  const response = object(responses["200"], id);
  const responseMedia = object(
    object(response.content, id)["application/json"],
    id,
  );
  const referenceBody = object(reference.requestBody, id);
  const referenceMedia = object(
    object(referenceBody.content, id)["application/json"],
    id,
  );
  const forms = object(referenceMedia.schema, id).oneOf;
  const parameters = reference.parameters;
  const emails = { type: "array", items: { type: "string" } };
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    body.required !== true ||
    referenceBody.required !== true ||
    !isDeepStrictEqual(media.schema, emails) ||
    !isDeepStrictEqual(source.responses, reference.responses) ||
    !Array.isArray(forms) ||
    !Array.isArray(parameters) ||
    !Array.isArray(result.parameters)
  )
    throw Error("Review the pinned InviteUsersToTeam contract on both servers");
  const request = object(forms[1], id);
  const graceful = parameters
    .map((item) => object(item, id))
    .find((item) => item.name === "graceful");
  if (
    !isDeepStrictEqual(request.required, ["emails"]) ||
    !isDeepStrictEqual(
      object(object(request.properties, id).emails, id).items,
      emails.items,
    ) ||
    graceful?.in !== "query" ||
    !isDeepStrictEqual(graceful.schema, { type: "boolean" })
  )
    throw Error(
      "Review the object request and graceful parameter for InviteUsersToTeam",
    );
  // Both versions reject a rate-limited batch before the send loop.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/email/email.go#L411-L422
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1443-L1445
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/email/email.go#L451-L462
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1745-L1747
  result.description = `Invites new users to a team by email. Requires \`invite_user\` and \`add_user_to_team\` for the team. ${emailInviteRateLimit}`;
  result.parameters.push({
    ...graceful,
    description:
      "Returns a receipt for each email address when the request completes with HTTP 200.",
    required: true,
    schema: { type: "boolean", enum: [true] },
    "x-typescript-boolean-literal": "true",
  });
  body.description = "Email addresses to invite to the team.";
  media.schema = {
    type: "object",
    additionalProperties: false,
    required: ["emails"],
    properties: { emails: { ...emails, minItems: 1 } },
  };
  // The sender stops at the first SMTP error and applies that error to the batch.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1424-L1439
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1726-L1741
  // Both senders skip the address if saving its invitation token fails.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/email/email.go#L455-L483
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/email/email.go#L492-L520
  // Both handlers lowercase the addresses before building receipts in order.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1451-L1453
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1688-L1690
  response.description = emailInviteReceiptDescription;
  responseMedia.schema = {
    type: "array",
    items: { $ref: "#/components/schemas/EmailInviteWithError" },
  };
  // The missing team is reported before delivery. A reminder-job failure can
  // produce a 500 after mail has already gone out, without address receipts.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1342-L1350
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1525-L1533
  responses["404"] = { $ref: "#/components/responses/NotFound" };
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1504-L1515
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1755-L1766
  responses["500"] = {
    description:
      "Delivery is unknown. A server error can occur after SMTP handoff, for example while scheduling a reminder. The response carries no per-address receipts. Avoid automatic retries to prevent duplicate invitations.",
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/AppError" } },
    },
  };
  // Both versions return this AppError before sending mail when disabled.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1375-L1378
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1600-L1603
  responses["501"] = { $ref: "#/components/responses/NotImplemented" };
  return result;
}

// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/team_member.go#L71-L75
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/team_member.go#L71-L75
export const teamEmailInviteResult = {
  type: "object",
  required: ["email", "error"],
  properties: {
    email: { type: "string" },
    error: nullableReceiptField("AppError"),
  },
};

// Both handlers return EmailInviteWithError entries in graceful mode.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1532-L1618
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1783-L1884
export function correctTeamGuestInvite(source: Fields, newer: Fields) {
  const path = "/api/v4/teams/{team_id}/invite-guests/email";
  const id = "InviteGuestsToTeam";
  const reference = object(object(newer[path], path).post, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const media = object(object(body.content, id)["application/json"], id);
  const schema = object(media.schema, id);
  const responses = object(result.responses, id);
  const response = object(responses["200"], id);
  const responseMedia = object(
    object(response.content, id)["application/json"],
    id,
  );
  const fields = object(schema.properties, id);
  const parameters = reference.parameters;
  const strings = { type: "array", items: { type: "string" } };
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    !isDeepStrictEqual(source.requestBody, reference.requestBody) ||
    !isDeepStrictEqual(source.responses, reference.responses) ||
    !isDeepStrictEqual(schema.required, ["emails", "channels"]) ||
    !Array.isArray(parameters) ||
    !Array.isArray(result.parameters)
  )
    throw Error(
      "Review the pinned InviteGuestsToTeam contract on both servers",
    );
  for (const name of ["emails", "channels"]) {
    const field = object(fields[name], id);
    if (
      field.type !== strings.type ||
      !isDeepStrictEqual(field.items, strings.items)
    )
      throw Error(`Review InviteGuestsToTeam ${name}`);
    field.minItems = 1;
  }
  delete fields.message;
  schema.additionalProperties = false;
  result["x-typescript-fetch-enforce-body-min-items"] = true;
  const graceful = parameters
    .map((item) => object(item, id))
    .find((item) => item.name === "graceful");
  if (
    graceful?.in !== "query" ||
    !isDeepStrictEqual(graceful.schema, { type: "boolean" })
  )
    throw Error("Review the graceful guest invitation parameter");
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1569-L1571
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1886-L1888
  result.description = `Invites guests by email to selected channels in a team. Requires \`invite_guest\` for the team. ${emailInviteRateLimit}`;
  body.description = "Email addresses and channels for guest invitations.";
  result.parameters.push({
    ...graceful,
    description:
      "Returns an individual outcome for each submitted email address in a successful response.",
    required: true,
    schema: { type: "boolean", enum: [true] },
    "x-typescript-boolean-literal": "true",
  });
  // The guest senders also skip failed token writes and attach SMTP errors to the batch.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/email/email.go#L557-L596
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/email/email.go#L603-L647
  // Both guest handlers lowercase addresses before building receipts in order.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1572-L1592
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1833-L1853
  // Both handlers filter requested channels by the inviter's channel membership permissions.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/channel.go#L2887-L2906
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/channel.go#L3254-L3280
  response.description = `${emailInviteReceiptDescription} Mattermost removes channel IDs it cannot resolve and channels the inviter cannot manage. A receipt can acknowledge an invitation for a subset of the submitted channels. Each receipt contains the address and error fields.`;
  responseMedia.schema = {
    type: "array",
    items: { $ref: "#/components/schemas/EmailInviteWithError" },
  };
  // Both versions revalidate the filtered guest channels before sending mail.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1452-L1455
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1754-L1757
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/guest_invite.go#L35-L38
  responses["400"] = {
    description:
      "Invalid request. If no channels remain after filtering, Mattermost rejects the request before sending mail with `model.guest.is_valid.channels.app_error` and returns no per-address receipts.",
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/AppError" } },
    },
  };
  // Both versions distinguish missing teams and accounts from internal errors.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1482-L1502
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1784-L1804
  responses["404"] = { $ref: "#/components/responses/NotFound" };
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1588-L1609
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1849-L1870
  responses["500"] = {
    description:
      "Delivery is unknown. A server error can occur while encoding receipts after SMTP handoff. The response carries no per-address receipts. Avoid automatic retries to prevent duplicate invitations.",
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/AppError" } },
    },
  };
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1532-L1542
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L1520-L1524
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1783-L1794
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L1833-L1837
  responses["501"] = {
    description:
      "The server has no license (`api.team.invite_guests_to_channels.license.error`), guest accounts are switched off (`api.team.invite_guests_to_channels.disabled.error`), or email invitations are switched off (`api.team.invite_members.disabled.app_error`).",
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/AppError" } },
    },
  };
  return result;
}
