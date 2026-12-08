export function instanceOfUpdateUserCustomStatusRequest(value) {
    if (!('emoji' in value) || value['emoji'] === undefined)
        return false;
    if (!('text' in value) || value['text'] === undefined)
        return false;
    return true;
}
export function UpdateUserCustomStatusRequestFromJSON(json) {
    return UpdateUserCustomStatusRequestFromJSONTyped(json, false);
}
export function UpdateUserCustomStatusRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'emoji': json['emoji'],
        'text': json['text'],
        'duration': json['duration'] == null ? undefined : json['duration'],
        'expiresAt': json['expires_at'] == null ? undefined : json['expires_at'],
    };
}
export function UpdateUserCustomStatusRequestToJSON(json) {
    return UpdateUserCustomStatusRequestToJSONTyped(json, false);
}
export function UpdateUserCustomStatusRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'emoji': value['emoji'],
        'text': value['text'],
        'duration': value['duration'],
        'expires_at': value['expiresAt'],
    };
}
