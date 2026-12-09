export interface SearchChannelsRequest {
    term: string;
}
export declare function instanceOfSearchChannelsRequest(value: object): value is SearchChannelsRequest;
export declare function SearchChannelsRequestFromJSON(json: any): SearchChannelsRequest;
export declare function SearchChannelsRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): SearchChannelsRequest;
export declare function SearchChannelsRequestToJSON(json: any): SearchChannelsRequest;
export declare function SearchChannelsRequestToJSONTyped(value?: SearchChannelsRequest | null, ignoreDiscriminator?: boolean): any;
