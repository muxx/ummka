export interface CreateScheduledPostRequest {
    id?: string;
    channelId: string;
    rootId?: string;
    message: string;
    fileIds?: Array<string>;
    props?: {
        [key: string]: any;
    } | null;
    metadata?: {
        [key: string]: any;
    };
    priority?: {
        [key: string]: any;
    };
    type?: string;
    scheduledAt: number;
    repeatType?: string;
    repeatTimezone?: string;
}
export declare function instanceOfCreateScheduledPostRequest(value: object): value is CreateScheduledPostRequest;
export declare function CreateScheduledPostRequestFromJSON(json: any): CreateScheduledPostRequest;
export declare function CreateScheduledPostRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): CreateScheduledPostRequest;
export declare function CreateScheduledPostRequestToJSON(json: any): CreateScheduledPostRequest;
export declare function CreateScheduledPostRequestToJSONTyped(value?: CreateScheduledPostRequest | null, ignoreDiscriminator?: boolean): any;
