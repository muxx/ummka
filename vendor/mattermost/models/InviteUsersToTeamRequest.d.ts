export interface InviteUsersToTeamRequest {
    emails: Array<string>;
}
export declare function instanceOfInviteUsersToTeamRequest(value: object): value is InviteUsersToTeamRequest;
export declare function InviteUsersToTeamRequestFromJSON(json: any): InviteUsersToTeamRequest;
export declare function InviteUsersToTeamRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): InviteUsersToTeamRequest;
export declare function InviteUsersToTeamRequestToJSON(json: any): InviteUsersToTeamRequest;
export declare function InviteUsersToTeamRequestToJSONTyped(value?: InviteUsersToTeamRequest | null, ignoreDiscriminator?: boolean): any;
