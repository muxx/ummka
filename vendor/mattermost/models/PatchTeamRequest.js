export function instanceOfPatchTeamRequest(value) {
    const fields = ['displayName', 'description',];
    return value != null && fields.some(field => value[field] != null);
}
export function PatchTeamRequestFromJSON(json) {
    return PatchTeamRequestFromJSONTyped(json, false);
}
export function PatchTeamRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    const decoded = {
        'displayName': json['display_name'] == null ? undefined : json['display_name'],
        'description': json['description'] == null ? undefined : json['description'],
    };
    if (!instanceOfPatchTeamRequest(decoded)) {
        throw new TypeError('PatchTeamRequest requires at least one field');
    }
    return decoded;
}
export function PatchTeamRequestToJSON(json) {
    return PatchTeamRequestToJSONTyped(json, false);
}
export function PatchTeamRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    if (!instanceOfPatchTeamRequest(value)) {
        throw new TypeError('PatchTeamRequest requires at least one field');
    }
    return {
        'display_name': value['displayName'],
        'description': value['description'],
    };
}
