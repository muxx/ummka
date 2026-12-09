export interface PatchTeamRequest {
    displayName?: string;
    description?: string;
    companyName?: string;
    inviteId?: string;
    allowOpenInvite?: boolean;
}
export declare function instanceOfPatchTeamRequest(value: object): value is PatchTeamRequest;
export declare function PatchTeamRequestFromJSON(json: any): PatchTeamRequest;
export declare function PatchTeamRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchTeamRequest;
export declare function PatchTeamRequestToJSON(json: any): PatchTeamRequest;
export declare function PatchTeamRequestToJSONTyped(value?: PatchTeamRequest | null, ignoreDiscriminator?: boolean): any;
