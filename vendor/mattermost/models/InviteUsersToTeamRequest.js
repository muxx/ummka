export function instanceOfInviteUsersToTeamRequest(value) {
    if (!('emails' in value) || value['emails'] === undefined)
        return false;
    return true;
}
export function InviteUsersToTeamRequestFromJSON(json) {
    return InviteUsersToTeamRequestFromJSONTyped(json, false);
}
export function InviteUsersToTeamRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'emails': json['emails'],
    };
}
export function InviteUsersToTeamRequestToJSON(json) {
    return InviteUsersToTeamRequestToJSONTyped(json, false);
}
export function InviteUsersToTeamRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'emails': value['emails'],
    };
}
