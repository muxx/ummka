export interface InviteGuestsToTeamRequest {
    emails: Array<string>;
    channels: Array<string>;
}
export declare function instanceOfInviteGuestsToTeamRequest(value: object): value is InviteGuestsToTeamRequest;
export declare function InviteGuestsToTeamRequestFromJSON(json: any): InviteGuestsToTeamRequest;
export declare function InviteGuestsToTeamRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): InviteGuestsToTeamRequest;
export declare function InviteGuestsToTeamRequestToJSON(json: any): InviteGuestsToTeamRequest;
export declare function InviteGuestsToTeamRequestToJSONTyped(value?: InviteGuestsToTeamRequest | null, ignoreDiscriminator?: boolean): any;
