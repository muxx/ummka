import type { User } from './User.js';
export interface UserAutocomplete {
    users: Array<User>;
    outOfChannel?: Array<User>;
}
export declare function instanceOfUserAutocomplete(value: object): value is UserAutocomplete;
export declare function UserAutocompleteFromJSON(json: any): UserAutocomplete;
export declare function UserAutocompleteFromJSONTyped(json: any, ignoreDiscriminator: boolean): UserAutocomplete;
export declare function UserAutocompleteToJSON(json: any): UserAutocomplete;
export declare function UserAutocompleteToJSONTyped(value?: UserAutocomplete | null, ignoreDiscriminator?: boolean): any;
