export const PostPriorityPriorityEnum = {
    Empty: '',
    Important: 'important',
    Urgent: 'urgent',
};
export function instanceOfPostPriority(value) {
    return true;
}
export function PostPriorityFromJSON(json) {
    return PostPriorityFromJSONTyped(json, false);
}
export function PostPriorityFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'priority': json['priority'] == null ? undefined : json['priority'],
        'requestedAck': json['requested_ack'] == null ? undefined : json['requested_ack'],
        'persistentNotifications': json['persistent_notifications'] == null ? undefined : json['persistent_notifications'],
    };
}
export function PostPriorityToJSON(json) {
    return PostPriorityToJSONTyped(json, false);
}
export function PostPriorityToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'priority': value['priority'],
        'requested_ack': value['requestedAck'],
        'persistent_notifications': value['persistentNotifications'],
    };
}
