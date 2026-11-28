export const ImmediateChannelJoinApprovalStatusEnum = {
    Approved: 'approved',
};
export function instanceOfImmediateChannelJoinApproval(value) {
    if (!('status' in value) || value['status'] === undefined)
        return false;
    if (value['status'] !== 'approved')
        return false;
    return true;
}
export function ImmediateChannelJoinApprovalFromJSON(json) {
    return ImmediateChannelJoinApprovalFromJSONTyped(json, false);
}
export function ImmediateChannelJoinApprovalFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'status': json['status'],
    };
}
export function ImmediateChannelJoinApprovalToJSON(json) {
    return ImmediateChannelJoinApprovalToJSONTyped(json, false);
}
export function ImmediateChannelJoinApprovalToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'status': value['status'],
    };
}
