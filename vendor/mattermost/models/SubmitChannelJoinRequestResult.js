import { ImmediateChannelJoinApprovalFromJSONTyped, ImmediateChannelJoinApprovalToJSON, } from './ImmediateChannelJoinApproval.js';
import { PendingChannelJoinRequestFromJSONTyped, PendingChannelJoinRequestToJSON, } from './PendingChannelJoinRequest.js';
export function SubmitChannelJoinRequestResultFromJSON(json) {
    return SubmitChannelJoinRequestResultFromJSONTyped(json, false);
}
export function SubmitChannelJoinRequestResultFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    switch (json['status']) {
        case 'approved':
            return Object.assign({}, ImmediateChannelJoinApprovalFromJSONTyped(json, true), { status: 'approved' });
        case 'pending':
            return Object.assign({}, PendingChannelJoinRequestFromJSONTyped(json, true), { status: 'pending' });
        default:
            return json;
    }
}
export function SubmitChannelJoinRequestResultToJSON(json) {
    return SubmitChannelJoinRequestResultToJSONTyped(json, false);
}
export function SubmitChannelJoinRequestResultToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    switch (value['status']) {
        case 'approved':
            return Object.assign({}, ImmediateChannelJoinApprovalToJSON(value), { 'status': 'approved' });
        case 'pending':
            return Object.assign({}, PendingChannelJoinRequestToJSON(value), { 'status': 'pending' });
        default:
            return value;
    }
}
