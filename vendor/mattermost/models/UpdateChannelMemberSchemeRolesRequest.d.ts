export interface UpdateChannelMemberSchemeRolesRequest {
    schemeAdmin: boolean;
    schemeUser: boolean;
}
export declare function instanceOfUpdateChannelMemberSchemeRolesRequest(value: object): value is UpdateChannelMemberSchemeRolesRequest;
export declare function UpdateChannelMemberSchemeRolesRequestFromJSON(json: any): UpdateChannelMemberSchemeRolesRequest;
export declare function UpdateChannelMemberSchemeRolesRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateChannelMemberSchemeRolesRequest;
export declare function UpdateChannelMemberSchemeRolesRequestToJSON(json: any): UpdateChannelMemberSchemeRolesRequest;
export declare function UpdateChannelMemberSchemeRolesRequestToJSONTyped(value?: UpdateChannelMemberSchemeRolesRequest | null, ignoreDiscriminator?: boolean): any;
