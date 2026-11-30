export interface SetPostReminderRequest {
    targetTime: number;
}
export declare function instanceOfSetPostReminderRequest(value: object): value is SetPostReminderRequest;
export declare function SetPostReminderRequestFromJSON(json: any): SetPostReminderRequest;
export declare function SetPostReminderRequestFromJSONTyped(json: any, ignoreDiscriminator: boolean): SetPostReminderRequest;
export declare function SetPostReminderRequestToJSON(json: any): SetPostReminderRequest;
export declare function SetPostReminderRequestToJSONTyped(value?: SetPostReminderRequest | null, ignoreDiscriminator?: boolean): any;
