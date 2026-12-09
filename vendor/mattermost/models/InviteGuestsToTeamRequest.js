export function instanceOfInviteGuestsToTeamRequest(value) {
    if (!('emails' in value) || value['emails'] === undefined)
        return false;
    if (!('channels' in value) || value['channels'] === undefined)
        return false;
    return true;
}
export function InviteGuestsToTeamRequestFromJSON(json) {
    return InviteGuestsToTeamRequestFromJSONTyped(json, false);
}
export function InviteGuestsToTeamRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'emails': json['emails'],
        'channels': json['channels'],
    };
}
export function InviteGuestsToTeamRequestToJSON(json) {
    return InviteGuestsToTeamRequestToJSONTyped(json, false);
}
export function InviteGuestsToTeamRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'emails': value['emails'],
        'channels': value['channels'],
    };
}
