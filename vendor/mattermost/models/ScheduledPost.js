export function instanceOfScheduledPost(value) {
    if (!('id' in value) || value['id'] === undefined)
        return false;
    if ((!('createAt' in value) && !('create_at' in value)) || (value['createAt'] === undefined && value['create_at'] === undefined))
        return false;
    if ((!('updateAt' in value) && !('update_at' in value)) || (value['updateAt'] === undefined && value['update_at'] === undefined))
        return false;
    if ((!('userId' in value) && !('user_id' in value)) || (value['userId'] === undefined && value['user_id'] === undefined))
        return false;
    if ((!('channelId' in value) && !('channel_id' in value)) || (value['channelId'] === undefined && value['channel_id'] === undefined))
        return false;
    if ((!('rootId' in value) && !('root_id' in value)) || (value['rootId'] === undefined && value['root_id'] === undefined))
        return false;
    if (!('message' in value) || value['message'] === undefined)
        return false;
    if (!('props' in value) || value['props'] === undefined)
        return false;
    if ((!('scheduledAt' in value) && !('scheduled_at' in value)) || (value['scheduledAt'] === undefined && value['scheduled_at'] === undefined))
        return false;
    if ((!('processedAt' in value) && !('processed_at' in value)) || (value['processedAt'] === undefined && value['processed_at'] === undefined))
        return false;
    if ((!('errorCode' in value) && !('error_code' in value)) || (value['errorCode'] === undefined && value['error_code'] === undefined))
        return false;
    if ((!('deleteAt' in value) && !('delete_at' in value)) || (value['deleteAt'] === undefined && value['delete_at'] === undefined))
        return false;
    return true;
}
export function ScheduledPostFromJSON(json) {
    return ScheduledPostFromJSONTyped(json, false);
}
export function ScheduledPostFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'id': json['id'],
        'createAt': json['create_at'],
        'updateAt': json['update_at'],
        'userId': json['user_id'],
        'channelId': json['channel_id'],
        'rootId': json['root_id'],
        'message': json['message'],
        'props': json['props'],
        'fileIds': json['file_ids'] == null ? undefined : json['file_ids'],
        'scheduledAt': json['scheduled_at'],
        'processedAt': json['processed_at'],
        'errorCode': json['error_code'],
        'metadata': json['metadata'] == null ? undefined : json['metadata'],
        'deleteAt': json['delete_at'],
        'type': json['type'] == null ? undefined : json['type'],
        'priority': json['priority'] == null ? undefined : json['priority'],
        'repeatType': json['repeat_type'] == null ? undefined : json['repeat_type'],
        'repeatTimezone': json['repeat_timezone'] == null ? undefined : json['repeat_timezone'],
    };
}
export function ScheduledPostToJSON(json) {
    return ScheduledPostToJSONTyped(json, false);
}
export function ScheduledPostToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'id': value['id'],
        'create_at': value['createAt'],
        'update_at': value['updateAt'],
        'user_id': value['userId'],
        'channel_id': value['channelId'],
        'root_id': value['rootId'],
        'message': value['message'],
        'props': value['props'],
        'file_ids': value['fileIds'],
        'scheduled_at': value['scheduledAt'],
        'processed_at': value['processedAt'],
        'error_code': value['errorCode'],
        'metadata': value['metadata'],
        'delete_at': value['deleteAt'],
        'type': value['type'],
        'priority': value['priority'],
        'repeat_type': value['repeatType'],
        'repeat_timezone': value['repeatTimezone'],
    };
}
