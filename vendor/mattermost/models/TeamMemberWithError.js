import { AppErrorFromJSON, AppErrorToJSON, } from './AppError.js';
import { TeamMemberFromJSON, TeamMemberToJSON, } from './TeamMember.js';
export function instanceOfTeamMemberWithError(value) {
    if ((!('userId' in value) && !('user_id' in value)) || (value['userId'] === undefined && value['user_id'] === undefined))
        return false;
    if (!('member' in value) || value['member'] === undefined)
        return false;
    if (!('error' in value) || value['error'] === undefined)
        return false;
    return true;
}
export function TeamMemberWithErrorFromJSON(json) {
    return TeamMemberWithErrorFromJSONTyped(json, false);
}
export function TeamMemberWithErrorFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'userId': json['user_id'],
        'member': TeamMemberFromJSON(json['member']),
        'error': AppErrorFromJSON(json['error']),
    };
}
export function TeamMemberWithErrorToJSON(json) {
    return TeamMemberWithErrorToJSONTyped(json, false);
}
export function TeamMemberWithErrorToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'user_id': value['userId'],
        'member': TeamMemberToJSON(value['member']),
        'error': AppErrorToJSON(value['error']),
    };
}
