interface PatchTeamRequestFields {
    displayName?: string;
    description?: string;
}
export type PatchTeamRequest = {
    [K in keyof PatchTeamRequestFields]-?: Required<Pick<PatchTeamRequestFields, K>> & PatchTeamRequestFields;
}[keyof PatchTeamRequestFields];
export declare function instanceOfPatchTeamRequest(value: object): value is PatchTeamRequest;
export declare function PatchTeamRequestFromJSON(json: any): PatchTeamRequest;
export declare function PatchTeamRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): PatchTeamRequest;
export declare function PatchTeamRequestToJSON(json: any): PatchTeamRequest;
export declare function PatchTeamRequestToJSONTyped(value?: PatchTeamRequest | null, ignoreDiscriminator?: boolean): any;
export {};
