export interface UpdateTeamMemberSchemeRolesRequest {
    schemeAdmin: boolean;
    schemeUser: true;
    schemeGuest?: false;
}
export declare function instanceOfUpdateTeamMemberSchemeRolesRequest(value: object): value is UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestFromJSON(json: any): UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): UpdateTeamMemberSchemeRolesRequest;
export declare function UpdateTeamMemberSchemeRolesRequestToJSON(json: UpdateTeamMemberSchemeRolesRequest): {
    scheme_admin: boolean;
    scheme_user: true;
    scheme_guest?: false;
};
export declare function UpdateTeamMemberSchemeRolesRequestToJSONTyped(value?: UpdateTeamMemberSchemeRolesRequest | null, ignoreDiscriminator?: boolean): {
    scheme_admin: boolean;
    scheme_user: true;
    scheme_guest?: false;
} | null | undefined;
