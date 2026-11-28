import type { ImmediateChannelJoinApproval } from './ImmediateChannelJoinApproval.js';
import type { PendingChannelJoinRequest } from './PendingChannelJoinRequest.js';
export type SubmitChannelJoinRequestResult = ({
    status: 'approved';
} & ImmediateChannelJoinApproval) | ({
    status: 'pending';
} & PendingChannelJoinRequest);
export declare function SubmitChannelJoinRequestResultFromJSON(json: any): SubmitChannelJoinRequestResult;
export declare function SubmitChannelJoinRequestResultFromJSONTyped(json: any, ignoreDiscriminator: boolean): SubmitChannelJoinRequestResult;
export declare function SubmitChannelJoinRequestResultToJSON(json: any): any;
export declare function SubmitChannelJoinRequestResultToJSONTyped(value?: SubmitChannelJoinRequestResult | null, ignoreDiscriminator?: boolean): any;
