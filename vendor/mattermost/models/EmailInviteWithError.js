import { AppErrorFromJSON, AppErrorToJSON, } from './AppError.js';
export function instanceOfEmailInviteWithError(value) {
    if (!('email' in value) || value['email'] === undefined)
        return false;
    if (!('error' in value) || value['error'] === undefined)
        return false;
    return true;
}
export function EmailInviteWithErrorFromJSON(json) {
    return EmailInviteWithErrorFromJSONTyped(json, false);
}
export function EmailInviteWithErrorFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'email': json['email'],
        'error': AppErrorFromJSON(json['error']),
    };
}
export function EmailInviteWithErrorToJSON(json) {
    return EmailInviteWithErrorToJSONTyped(json, false);
}
export function EmailInviteWithErrorToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'email': value['email'],
        'error': AppErrorToJSON(value['error']),
    };
}
