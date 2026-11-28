export interface CreateChannelRequest {
    teamId: string;
    name: string;
    displayName: string;
    purpose?: string;
    header?: string;
    type: string;
}
export declare function instanceOfCreateChannelRequest(value: object): value is CreateChannelRequest;
export declare function CreateChannelRequestFromJSON(json: any): CreateChannelRequest;
export declare function CreateChannelRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): CreateChannelRequest;
export declare function CreateChannelRequestToJSON(json: any): CreateChannelRequest;
export declare function CreateChannelRequestToJSONTyped(value?: CreateChannelRequest | null, ignoreDiscriminator?: boolean): any;
