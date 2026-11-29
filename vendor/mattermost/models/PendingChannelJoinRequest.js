export const PendingChannelJoinRequestStatusEnum = {
    Pending: 'pending',
};
export function instanceOfPendingChannelJoinRequest(value) {
    if (!('id' in value) || value['id'] === undefined)
        return false;
    if ((!('channelId' in value) && !('channel_id' in value)) || (value['channelId'] === undefined && value['channel_id'] === undefined))
        return false;
    if ((!('userId' in value) && !('user_id' in value)) || (value['userId'] === undefined && value['user_id'] === undefined))
        return false;
    if (!('message' in value) || value['message'] === undefined)
        return false;
    if (!('status' in value) || value['status'] === undefined)
        return false;
    if (value['status'] !== 'pending')
        return false;
    if ((!('denialReason' in value) && !('denial_reason' in value)) || (value['denialReason'] === undefined && value['denial_reason'] === undefined))
        return false;
    if ((!('createAt' in value) && !('create_at' in value)) || (value['createAt'] === undefined && value['create_at'] === undefined))
        return false;
    if ((!('updateAt' in value) && !('update_at' in value)) || (value['updateAt'] === undefined && value['update_at'] === undefined))
        return false;
    if ((!('reviewedBy' in value) && !('reviewed_by' in value)) || (value['reviewedBy'] === undefined && value['reviewed_by'] === undefined))
        return false;
    if ((!('reviewedAt' in value) && !('reviewed_at' in value)) || (value['reviewedAt'] === undefined && value['reviewed_at'] === undefined))
        return false;
    return true;
}
export function PendingChannelJoinRequestFromJSON(json) {
    return PendingChannelJoinRequestFromJSONTyped(json, false);
}
export function PendingChannelJoinRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'id': json['id'],
        'channelId': json['channel_id'],
        'userId': json['user_id'],
        'message': json['message'],
        'status': json['status'],
        'denialReason': json['denial_reason'],
        'createAt': json['create_at'],
        'updateAt': json['update_at'],
        'reviewedBy': json['reviewed_by'],
        'reviewedAt': json['reviewed_at'],
    };
}
export function PendingChannelJoinRequestToJSON(json) {
    return PendingChannelJoinRequestToJSONTyped(json, false);
}
export function PendingChannelJoinRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'id': value['id'],
        'channel_id': value['channelId'],
        'user_id': value['userId'],
        'message': value['message'],
        'status': value['status'],
        'denial_reason': value['denialReason'],
        'create_at': value['createAt'],
        'update_at': value['updateAt'],
        'reviewed_by': value['reviewedBy'],
        'reviewed_at': value['reviewedAt'],
    };
}
