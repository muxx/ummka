export interface SearchEmojiRequest {
    term: string;
    prefixOnly?: boolean;
}
export declare function instanceOfSearchEmojiRequest(value: object): value is SearchEmojiRequest;
export declare function SearchEmojiRequestFromJSON(json: any): SearchEmojiRequest;
export declare function SearchEmojiRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): SearchEmojiRequest;
export declare function SearchEmojiRequestToJSON(json: any): SearchEmojiRequest;
export declare function SearchEmojiRequestToJSONTyped(value?: SearchEmojiRequest | null, ignoreDiscriminator?: boolean): any;
