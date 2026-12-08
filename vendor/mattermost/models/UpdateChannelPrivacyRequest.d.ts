export interface UpdateChannelPrivacyRequest {
    privacy: UpdateChannelPrivacyRequestPrivacyEnum;
}
export declare const UpdateChannelPrivacyRequestPrivacyEnum: {
    readonly O: 'O';
    readonly P: 'P';
};
export type UpdateChannelPrivacyRequestPrivacyEnum = typeof UpdateChannelPrivacyRequestPrivacyEnum[keyof typeof UpdateChannelPrivacyRequestPrivacyEnum];
export declare function instanceOfUpdateChannelPrivacyRequest(value: object): value is UpdateChannelPrivacyRequest;
export declare function UpdateChannelPrivacyRequestFromJSON(json: any): UpdateChannelPrivacyRequest;
export declare function UpdateChannelPrivacyRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateChannelPrivacyRequest;
export declare function UpdateChannelPrivacyRequestToJSON(json: any): UpdateChannelPrivacyRequest;
export declare function UpdateChannelPrivacyRequestToJSONTyped(value?: UpdateChannelPrivacyRequest | null, ignoreDiscriminator?: boolean): any;
