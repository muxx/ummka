import { PostPriorityFromJSON, PostPriorityToJSON, } from './PostPriority.js';
export function instanceOfDraftUpsertRequest(value) {
    if ((!('channelId' in value) && !('channel_id' in value)) || (value['channelId'] === undefined && value['channel_id'] === undefined))
        return false;
    if (!('message' in value) || value['message'] === undefined)
        return false;
    return true;
}
export function DraftUpsertRequestFromJSON(json) {
    return DraftUpsertRequestFromJSONTyped(json, false);
}
export function DraftUpsertRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'channelId': json['channel_id'],
        'rootId': json['root_id'] == null ? undefined : json['root_id'],
        'message': json['message'],
        'type': json['type'] == null ? undefined : json['type'],
        'props': json['props'] == null ? undefined : json['props'],
        'fileIds': json['file_ids'] == null ? undefined : json['file_ids'],
        'priority': json['priority'] == null ? undefined : PostPriorityFromJSON(json['priority']),
        'createAt': json['create_at'] == null ? undefined : json['create_at'],
    };
}
export function DraftUpsertRequestToJSON(json) {
    return DraftUpsertRequestToJSONTyped(json, false);
}
export function DraftUpsertRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'channel_id': value['channelId'],
        'root_id': value['rootId'],
        'message': value['message'],
        'type': value['type'],
        'props': value['props'],
        'file_ids': value['fileIds'],
        'priority': PostPriorityToJSON(value['priority']),
        'create_at': value['createAt'],
    };
}
