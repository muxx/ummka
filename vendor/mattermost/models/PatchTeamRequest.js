export function instanceOfPatchTeamRequest(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return false;
    const fields = ['displayName', 'description',];
    if (Object.keys(value).some(field => !fields.includes(field)))
        return false;
    const values = fields.map(field => value[field]);
    return values.every(field => field === undefined || typeof field === 'string')
        && values.some(field => typeof field === 'string');
}
export function PatchTeamRequestFromJSON(json) {
    return PatchTeamRequestFromJSONTyped(json, false);
}
export function PatchTeamRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null || typeof json !== 'object') {
        throw new TypeError('Invalid PatchTeamRequest JSON');
    }
    const wireFields = ['display_name', 'description',];
    if (Array.isArray(json)
        || Object.keys(json).some(field => !wireFields.includes(field))
        || wireFields.some(field => json[field] === null)) {
        throw new TypeError('Invalid PatchTeamRequest JSON');
    }
    const decoded = {
        'displayName': json['display_name'] == null ? undefined : json['display_name'],
        'description': json['description'] == null ? undefined : json['description'],
    };
    if (!instanceOfPatchTeamRequest(decoded)) {
        throw new TypeError('Invalid PatchTeamRequest JSON');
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
        throw new TypeError('Invalid PatchTeamRequest model');
    }
    return {
        'display_name': value['displayName'],
        'description': value['description'],
    };
}
