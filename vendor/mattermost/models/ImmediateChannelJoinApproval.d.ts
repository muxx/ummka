export interface ImmediateChannelJoinApproval {
    status: ImmediateChannelJoinApprovalStatusEnum;
}
export declare const ImmediateChannelJoinApprovalStatusEnum: {
    readonly Approved: 'approved';
};
export type ImmediateChannelJoinApprovalStatusEnum = typeof ImmediateChannelJoinApprovalStatusEnum[keyof typeof ImmediateChannelJoinApprovalStatusEnum];
export declare function instanceOfImmediateChannelJoinApproval(value: object): value is ImmediateChannelJoinApproval;
export declare function ImmediateChannelJoinApprovalFromJSON(json: any): ImmediateChannelJoinApproval;
export declare function ImmediateChannelJoinApprovalFromJSONTyped(json: any, ignoreDiscriminator: boolean): ImmediateChannelJoinApproval;
export declare function ImmediateChannelJoinApprovalToJSON(json: any): ImmediateChannelJoinApproval;
export declare function ImmediateChannelJoinApprovalToJSONTyped(value?: ImmediateChannelJoinApproval | null, ignoreDiscriminator?: boolean): any;
