import type { AppError } from './AppError.js';
import type { TeamMember } from './TeamMember.js';
export interface TeamMemberWithError {
    userId: string;
    member: TeamMember | null;
    error: AppError | null;
}
export declare function instanceOfTeamMemberWithError(value: object): value is TeamMemberWithError;
export declare function TeamMemberWithErrorFromJSON(json: any): TeamMemberWithError;
export declare function TeamMemberWithErrorFromJSONTyped(json: any, ignoreDiscriminator: boolean): TeamMemberWithError;
export declare function TeamMemberWithErrorToJSON(json: any): TeamMemberWithError;
export declare function TeamMemberWithErrorToJSONTyped(value?: TeamMemberWithError | null, ignoreDiscriminator?: boolean): any;
