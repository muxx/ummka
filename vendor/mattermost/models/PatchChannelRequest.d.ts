export interface PatchChannelRequest {
    name?: string;
    displayName?: string;
    purpose?: string;
    header?: string;
}
export declare function instanceOfPatchChannelRequest(value: object): value is PatchChannelRequest;
export declare function PatchChannelRequestFromJSON(json: any): PatchChannelRequest;
export declare function PatchChannelRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchChannelRequest;
export declare function PatchChannelRequestToJSON(json: any): PatchChannelRequest;
export declare function PatchChannelRequestToJSONTyped(value?: PatchChannelRequest | null, ignoreDiscriminator?: boolean): any;
