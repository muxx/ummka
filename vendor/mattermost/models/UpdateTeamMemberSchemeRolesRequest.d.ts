export interface UpdateTeamMemberSchemeRolesRequest {
    schemeAdmin: boolean;
    schemeUser: true;
    schemeGuest?: false;
}
export declare function instanceOfUpdateTeamMemberSchemeRolesRequest(value: object): value is UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestFromJSON(json: any): UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestToJSON(json: any): UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestToJSONTyped(value?: UpdateTeamMemberSchemeRolesRequest | null, ignoreDiscriminator?: boolean): any;
