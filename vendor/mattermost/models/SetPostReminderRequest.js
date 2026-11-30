export function instanceOfSetPostReminderRequest(value) {
    if ((!('targetTime' in value) && !('target_time' in value)) || (value['targetTime'] === undefined && value['target_time'] === undefined))
        return false;
    return true;
}
export function SetPostReminderRequestFromJSON(json) {
    return SetPostReminderRequestFromJSONTyped(json, false);
}
export function SetPostReminderRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'targetTime': json['target_time'],
    };
}
export function SetPostReminderRequestToJSON(json) {
    return SetPostReminderRequestToJSONTyped(json, false);
}
export function SetPostReminderRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'target_time': value['targetTime'],
    };
}
