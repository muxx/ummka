import { PostPriorityFromJSON, PostPriorityToJSON, } from './PostPriority.js';
import { PostMetadataFromJSON, PostMetadataToJSON, } from './PostMetadata.js';
export function instanceOfDraft(value) {
    return true;
}
export function DraftFromJSON(json) {
    return DraftFromJSONTyped(json, false);
}
export function DraftFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'createAt': json['create_at'] == null ? undefined : json['create_at'],
        'updateAt': json['update_at'] == null ? undefined : json['update_at'],
        'deleteAt': json['delete_at'] == null ? undefined : json['delete_at'],
        'userId': json['user_id'] == null ? undefined : json['user_id'],
        'channelId': json['channel_id'] == null ? undefined : json['channel_id'],
        'rootId': json['root_id'] == null ? undefined : json['root_id'],
        'message': json['message'] == null ? undefined : json['message'],
        'type': json['type'] == null ? undefined : json['type'],
        'props': json['props'] == null ? undefined : json['props'],
        'fileIds': json['file_ids'] == null ? undefined : json['file_ids'],
        'metadata': json['metadata'] == null ? undefined : PostMetadataFromJSON(json['metadata']),
        'priority': json['priority'] == null ? undefined : PostPriorityFromJSON(json['priority']),
    };
}
export function DraftToJSON(json) {
    return DraftToJSONTyped(json, false);
}
export function DraftToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'create_at': value['createAt'],
        'update_at': value['updateAt'],
        'delete_at': value['deleteAt'],
        'user_id': value['userId'],
        'channel_id': value['channelId'],
        'root_id': value['rootId'],
        'message': value['message'],
        'type': value['type'],
        'props': value['props'],
        'file_ids': value['fileIds'],
        'metadata': PostMetadataToJSON(value['metadata']),
        'priority': PostPriorityToJSON(value['priority']),
    };
}
