export function instanceOfCreateScheduledPostRequest(value) {
    if ((!('channelId' in value) && !('channel_id' in value)) || (value['channelId'] === undefined && value['channel_id'] === undefined))
        return false;
    if (!('message' in value) || value['message'] === undefined)
        return false;
    if ((!('scheduledAt' in value) && !('scheduled_at' in value)) || (value['scheduledAt'] === undefined && value['scheduled_at'] === undefined))
        return false;
    return true;
}
export function CreateScheduledPostRequestFromJSON(json) {
    return CreateScheduledPostRequestFromJSONTyped(json, false);
}
export function CreateScheduledPostRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'id': json['id'] == null ? undefined : json['id'],
        'channelId': json['channel_id'],
        'rootId': json['root_id'] == null ? undefined : json['root_id'],
        'message': json['message'],
        'fileIds': json['file_ids'] == null ? undefined : json['file_ids'],
        'props': json['props'] === undefined ? undefined : json['props'] === null ? null : json['props'],
        'metadata': json['metadata'] == null ? undefined : json['metadata'],
        'priority': json['priority'] == null ? undefined : json['priority'],
        'type': json['type'] == null ? undefined : json['type'],
        'scheduledAt': json['scheduled_at'],
        'repeatType': json['repeat_type'] == null ? undefined : json['repeat_type'],
        'repeatTimezone': json['repeat_timezone'] == null ? undefined : json['repeat_timezone'],
    };
}
export function CreateScheduledPostRequestToJSON(json) {
    return CreateScheduledPostRequestToJSONTyped(json, false);
}
export function CreateScheduledPostRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'id': value['id'],
        'channel_id': value['channelId'],
        'root_id': value['rootId'],
        'message': value['message'],
        'file_ids': value['fileIds'],
        'props': value['props'],
        'metadata': value['metadata'],
        'priority': value['priority'],
        'type': value['type'],
        'scheduled_at': value['scheduledAt'],
        'repeat_type': value['repeatType'],
        'repeat_timezone': value['repeatTimezone'],
    };
}
