function snapshotPatchTeamRequest(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return null;
    const fields = ['displayName', 'description',];
    if (Object.keys(value).some(field => !fields.includes(field)))
        return null;
    const record = value;
    const snapshot = { 'displayName': record['displayName'], 'description': record['description'], };
    const values = Object.values(snapshot);
    if (values.every(field => field === undefined)
        || values.some(field => field !== undefined && typeof field !== 'string'))
        return null;
    return snapshot;
}
export function instanceOfPatchTeamRequest(value) {
    return snapshotPatchTeamRequest(value) !== null;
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
        'allowOpenInvite': json['allow_open_invite'] == null ? undefined : json['allow_open_invite'],
        'allowedDomains': json['allowed_domains'] == null ? undefined : json['allowed_domains'],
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
    const snapshot = snapshotPatchTeamRequest(value);
    if (snapshot === null) {
        throw new TypeError('Invalid PatchTeamRequest model');
    }
    value = snapshot;
    return {
        'display_name': value['displayName'],
        'description': value['description'],
        'allow_open_invite': value['allowOpenInvite'],
        'allowed_domains': value['allowedDomains'],
    };
}
