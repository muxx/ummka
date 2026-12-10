function snapshotPatchTeamRequest(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return null;
    const fields = { 'displayName': 'string', 'description': 'string', 'allowOpenInvite': 'boolean', 'allowedDomains': 'string', };
    if (Object.keys(value).some(field => !Object.prototype.hasOwnProperty.call(fields, field)))
        return null;
    const record = value;
    const snapshot = { 'displayName': record['displayName'], 'description': record['description'], 'allowOpenInvite': record['allowOpenInvite'], 'allowedDomains': record['allowedDomains'], };
    const values = Object.entries(snapshot);
    if (values.every(([, field]) => field === undefined)
        || values.some(([key, field]) => field !== undefined && typeof field !== fields[key]))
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
    const wireFields = ['display_name', 'description', 'allow_open_invite', 'allowed_domains',];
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
