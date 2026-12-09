export function instanceOfPatchTeamRequest(value) {
    return true;
}
export function PatchTeamRequestFromJSON(json) {
    return PatchTeamRequestFromJSONTyped(json, false);
}
export function PatchTeamRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'displayName': json['display_name'] == null ? undefined : json['display_name'],
        'description': json['description'] == null ? undefined : json['description'],
    };
}
export function PatchTeamRequestToJSON(json) {
    return PatchTeamRequestToJSONTyped(json, false);
}
export function PatchTeamRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'display_name': value['displayName'],
        'description': value['description'],
    };
}
