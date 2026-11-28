export interface PendingChannelJoinRequest {
    id: string;
    channelId: string;
    userId: string;
    message: string;
    status: PendingChannelJoinRequestStatusEnum;
    denialReason: string;
    createAt: number;
    updateAt: number;
    reviewedBy: string;
    reviewedAt: number;
}
export declare const PendingChannelJoinRequestStatusEnum: {
    readonly Pending: 'pending';
};
export type PendingChannelJoinRequestStatusEnum = typeof PendingChannelJoinRequestStatusEnum[keyof typeof PendingChannelJoinRequestStatusEnum];
export declare function instanceOfPendingChannelJoinRequest(value: object): value is PendingChannelJoinRequest;
export declare function PendingChannelJoinRequestFromJSON(json: any): PendingChannelJoinRequest;
export declare function PendingChannelJoinRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PendingChannelJoinRequest;
export declare function PendingChannelJoinRequestToJSON(json: any): PendingChannelJoinRequest;
export declare function PendingChannelJoinRequestToJSONTyped(value?: PendingChannelJoinRequest | null, ignoreDiscriminator?: boolean): any;
