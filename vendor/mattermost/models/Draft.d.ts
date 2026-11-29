import type { PostPriority } from './PostPriority.js';
import type { PostMetadata } from './PostMetadata.js';
export interface Draft {
    createAt?: number;
    updateAt?: number;
    deleteAt?: number;
    userId?: string;
    channelId?: string;
    rootId?: string;
    message?: string;
    type?: string;
    props?: {
        [key: string]: any;
    };
    fileIds?: Array<string>;
    metadata?: PostMetadata;
    priority?: PostPriority;
}
export declare function instanceOfDraft(value: object): value is Draft;
export declare function DraftFromJSON(json: any): Draft;
export declare function DraftFromJSONTyped(json: any, ignoreDiscriminator: boolean): Draft;
export declare function DraftToJSON(json: any): Draft;
export declare function DraftToJSONTyped(value?: Draft | null, ignoreDiscriminator?: boolean): any;
