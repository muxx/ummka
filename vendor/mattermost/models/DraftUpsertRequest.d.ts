import type { PostPriority } from './PostPriority.js';
export interface DraftUpsertRequest {
    channelId: string;
    rootId?: string;
    message: string;
    type?: string;
    props?: {
        [key: string]: any;
    };
    fileIds?: Array<string>;
    priority?: PostPriority;
    createAt?: number;
}
export declare function instanceOfDraftUpsertRequest(value: object): value is DraftUpsertRequest;
export declare function DraftUpsertRequestFromJSON(json: any): DraftUpsertRequest;
export declare function DraftUpsertRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): DraftUpsertRequest;
export declare function DraftUpsertRequestToJSON(json: any): DraftUpsertRequest;
export declare function DraftUpsertRequestToJSONTyped(value?: DraftUpsertRequest | null, ignoreDiscriminator?: boolean): any;
