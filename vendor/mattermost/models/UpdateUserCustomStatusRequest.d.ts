export interface UpdateUserCustomStatusRequest {
    emoji: string;
    text: string;
    duration?: string;
    expiresAt?: string;
}
export declare function instanceOfUpdateUserCustomStatusRequest(value: object): value is UpdateUserCustomStatusRequest;
export declare function UpdateUserCustomStatusRequestFromJSON(json: any): UpdateUserCustomStatusRequest;
export declare function UpdateUserCustomStatusRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateUserCustomStatusRequest;
export declare function UpdateUserCustomStatusRequestToJSON(json: any): UpdateUserCustomStatusRequest;
export declare function UpdateUserCustomStatusRequestToJSONTyped(value?: UpdateUserCustomStatusRequest | null, ignoreDiscriminator?: boolean): any;
