import type { AppError } from './AppError.js';
export interface EmailInviteWithError {
    email: string;
    error: AppError | null;
}
export declare function instanceOfEmailInviteWithError(value: object): value is EmailInviteWithError;
export declare function EmailInviteWithErrorFromJSON(json: any): EmailInviteWithError;
export declare function EmailInviteWithErrorFromJSONTyped(json: any, ignoreDiscriminator: boolean): EmailInviteWithError;
export declare function EmailInviteWithErrorToJSON(json: any): EmailInviteWithError;
export declare function EmailInviteWithErrorToJSONTyped(value?: EmailInviteWithError | null, ignoreDiscriminator?: boolean): any;
