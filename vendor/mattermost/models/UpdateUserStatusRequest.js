export function instanceOfUpdateUserStatusRequest(value) {
    if ((!('userId' in value) && !('user_id' in value)) || (value['userId'] === undefined && value['user_id'] === undefined))
        return false;
    if (!('status' in value) || value['status'] === undefined)
        return false;
    return true;
}
export function UpdateUserStatusRequestFromJSON(json) {
    return UpdateUserStatusRequestFromJSONTyped(json, false);
}
export function UpdateUserStatusRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'userId': json['user_id'],
        'status': json['status'],
        'dndEndTime': json['dnd_end_time'] == null ? undefined : json['dnd_end_time'],
    };
}
export function UpdateUserStatusRequestToJSON(json) {
    return UpdateUserStatusRequestToJSONTyped(json, false);
}
export function UpdateUserStatusRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'user_id': value['userId'],
        'status': value['status'],
        'dnd_end_time': value['dndEndTime'],
    };
}
