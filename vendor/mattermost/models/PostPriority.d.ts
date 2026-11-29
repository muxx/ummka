export interface PostPriority {
    priority?: PostPriorityPriorityEnum;
    requestedAck?: boolean;
    persistentNotifications?: boolean;
}
export declare const PostPriorityPriorityEnum: {
    readonly Empty: '';
    readonly Important: 'important';
    readonly Urgent: 'urgent';
};
export type PostPriorityPriorityEnum = typeof PostPriorityPriorityEnum[keyof typeof PostPriorityPriorityEnum];
export declare function instanceOfPostPriority(value: object): value is PostPriority;
export declare function PostPriorityFromJSON(json: any): PostPriority;
export declare function PostPriorityFromJSONTyped(json: any, ignoreDiscriminator: boolean): PostPriority;
export declare function PostPriorityToJSON(json: any): PostPriority;
export declare function PostPriorityToJSONTyped(value?: PostPriority | null, ignoreDiscriminator?: boolean): any;
