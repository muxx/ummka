export const UpdateChannelPrivacyRequestPrivacyEnum = {
    O: 'O',
    P: 'P',
};
export function instanceOfUpdateChannelPrivacyRequest(value) {
    if (!('privacy' in value) || value['privacy'] === undefined)
        return false;
    return true;
}
export function UpdateChannelPrivacyRequestFromJSON(json) {
    return UpdateChannelPrivacyRequestFromJSONTyped(json, false);
}
export function UpdateChannelPrivacyRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'privacy': json['privacy'],
    };
}
export function UpdateChannelPrivacyRequestToJSON(json) {
    return UpdateChannelPrivacyRequestToJSONTyped(json, false);
}
export function UpdateChannelPrivacyRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'privacy': value['privacy'],
    };
}
