export interface ScheduledPost {
    id: string;
    createAt: number;
    updateAt: number;
    userId: string;
    channelId: string;
    rootId: string;
    message: string;
    props: {
        [key: string]: any;
    } | null;
    fileIds?: Array<string>;
    scheduledAt: number;
    processedAt: number;
    errorCode: string;
    metadata?: {
        [key: string]: any;
    };
    deleteAt: number;
    type?: string;
    priority?: {
        [key: string]: any;
    };
    repeatType?: string;
    repeatTimezone?: string;
}
export declare function instanceOfScheduledPost(value: object): value is ScheduledPost;
export declare function ScheduledPostFromJSON(json: any): ScheduledPost;
export declare function ScheduledPostFromJSONTyped(json: any, ignoreDiscriminator: boolean): ScheduledPost;
export declare function ScheduledPostToJSON(json: any): ScheduledPost;
export declare function ScheduledPostToJSONTyped(value?: ScheduledPost | null, ignoreDiscriminator?: boolean): any;
