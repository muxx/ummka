export function instanceOfSubmitChannelJoinRequestRequest(value) {
    return true;
}
export function SubmitChannelJoinRequestRequestFromJSON(json) {
    return SubmitChannelJoinRequestRequestFromJSONTyped(json, false);
}
export function SubmitChannelJoinRequestRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'message': json['message'] == null ? undefined : json['message'],
    };
}
export function SubmitChannelJoinRequestRequestToJSON(json) {
    return SubmitChannelJoinRequestRequestToJSONTyped(json, false);
}
export function SubmitChannelJoinRequestRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'message': value['message'],
    };
}
