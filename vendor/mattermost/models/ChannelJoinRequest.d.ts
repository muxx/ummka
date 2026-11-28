export interface ChannelJoinRequest {
    id: string;
    channelId: string;
    userId: string;
    message: string;
    status: ChannelJoinRequestStatusEnum;
    denialReason: string;
    createAt: number;
    updateAt: number;
    reviewedBy: string;
    reviewedAt: number;
}
export declare const ChannelJoinRequestStatusEnum: {
    readonly Pending: 'pending';
    readonly Approved: 'approved';
    readonly Denied: 'denied';
    readonly Withdrawn: 'withdrawn';
};
export type ChannelJoinRequestStatusEnum = typeof ChannelJoinRequestStatusEnum[keyof typeof ChannelJoinRequestStatusEnum];
export declare function instanceOfChannelJoinRequest(value: object): value is ChannelJoinRequest;
export declare function ChannelJoinRequestFromJSON(json: any): ChannelJoinRequest;
export declare function ChannelJoinRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): ChannelJoinRequest;
export declare function ChannelJoinRequestToJSON(json: any): ChannelJoinRequest;
export declare function ChannelJoinRequestToJSONTyped(value?: ChannelJoinRequest | null, ignoreDiscriminator?: boolean): any;
