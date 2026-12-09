export function instanceOfSearchChannelsRequest(value) {
    if (!('term' in value) || value['term'] === undefined)
        return false;
    return true;
}
export function SearchChannelsRequestFromJSON(json) {
    return SearchChannelsRequestFromJSONTyped(json, false);
}
export function SearchChannelsRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'term': json['term'],
    };
}
export function SearchChannelsRequestToJSON(json) {
    return SearchChannelsRequestToJSONTyped(json, false);
}
export function SearchChannelsRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'term': value['term'],
    };
}
