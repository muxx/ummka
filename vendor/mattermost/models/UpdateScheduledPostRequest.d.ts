export interface UpdateScheduledPostRequest {
    id: string;
    userId: string;
    createAt: number;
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
export declare function instanceOfUpdateScheduledPostRequest(value: object): value is UpdateScheduledPostRequest;
export declare function UpdateScheduledPostRequestFromJSON(json: any): UpdateScheduledPostRequest;
export declare function UpdateScheduledPostRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateScheduledPostRequest;
export declare function UpdateScheduledPostRequestToJSON(json: any): UpdateScheduledPostRequest;
export declare function UpdateScheduledPostRequestToJSONTyped(value?: UpdateScheduledPostRequest | null, ignoreDiscriminator?: boolean): any;
