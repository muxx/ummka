import { UserFromJSON, UserToJSON, } from './User.js';
export function instanceOfUserAutocomplete(value) {
    if (!('users' in value) || value['users'] === undefined)
        return false;
    return true;
}
export function UserAutocompleteFromJSON(json) {
    return UserAutocompleteFromJSONTyped(json, false);
}
export function UserAutocompleteFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'users': (json['users'].map(UserFromJSON)),
        'outOfChannel': json['out_of_channel'] == null ? undefined : (json['out_of_channel'].map(UserFromJSON)),
    };
}
export function UserAutocompleteToJSON(json) {
    return UserAutocompleteToJSONTyped(json, false);
}
export function UserAutocompleteToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'users': (value['users'].map(UserToJSON)),
        'out_of_channel': value['outOfChannel'] == null ? undefined : (value['outOfChannel'].map(UserToJSON)),
    };
}
