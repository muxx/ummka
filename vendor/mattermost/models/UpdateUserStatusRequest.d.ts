export interface UpdateUserStatusRequest {
    userId: string;
    status: string;
    dndEndTime?: number;
}
export declare function instanceOfUpdateUserStatusRequest(value: object): value is UpdateUserStatusRequest;
export declare function UpdateUserStatusRequestFromJSON(json: any): UpdateUserStatusRequest;
export declare function UpdateUserStatusRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateUserStatusRequest;
export declare function UpdateUserStatusRequestToJSON(json: any): UpdateUserStatusRequest;
export declare function UpdateUserStatusRequestToJSONTyped(value?: UpdateUserStatusRequest | null, ignoreDiscriminator?: boolean): any;
