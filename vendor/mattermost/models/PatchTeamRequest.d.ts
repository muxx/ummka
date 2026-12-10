interface PatchTeamRequestFields {
    displayName?: string;
    description?: string;
    allowOpenInvite?: boolean;
    allowedDomains?: string;
}
export type PatchTeamRequest = {
    [K in keyof PatchTeamRequestFields]-?: Required<Pick<PatchTeamRequestFields, K>> & PatchTeamRequestFields;
}[keyof PatchTeamRequestFields];
export declare function instanceOfPatchTeamRequest(value: unknown): value is PatchTeamRequest;
export declare function PatchTeamRequestFromJSON(json: any): PatchTeamRequest;
export declare function PatchTeamRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchTeamRequest;
export declare function PatchTeamRequestToJSON(json: PatchTeamRequest): {
    display_name: string | undefined;
    description: string | undefined;
    allow_open_invite: boolean | undefined;
    allowed_domains: string | undefined;
};
export declare function PatchTeamRequestToJSONTyped(value: PatchTeamRequest, ignoreDiscriminator?: boolean): {
    display_name: string | undefined;
    description: string | undefined;
    allow_open_invite: boolean | undefined;
    allowed_domains: string | undefined;
};
export {};
