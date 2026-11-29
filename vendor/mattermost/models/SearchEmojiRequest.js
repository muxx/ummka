export function instanceOfSearchEmojiRequest(value) {
    if (!('term' in value) || value['term'] === undefined)
        return false;
    return true;
}
export function SearchEmojiRequestFromJSON(json) {
    return SearchEmojiRequestFromJSONTyped(json, false);
}
export function SearchEmojiRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'term': json['term'],
        'prefixOnly': json['prefix_only'] == null ? undefined : json['prefix_only'],
    };
}
export function SearchEmojiRequestToJSON(json) {
    return SearchEmojiRequestToJSONTyped(json, false);
}
export function SearchEmojiRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'term': value['term'],
        'prefix_only': value['prefixOnly'],
    };
}
