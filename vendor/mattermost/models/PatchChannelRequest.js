export function instanceOfPatchChannelRequest(value) {
    return true;
}
export function PatchChannelRequestFromJSON(json) {
    return PatchChannelRequestFromJSONTyped(json, false);
}
export function PatchChannelRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'name': json['name'] == null ? undefined : json['name'],
        'displayName': json['display_name'] == null ? undefined : json['display_name'],
        'purpose': json['purpose'] == null ? undefined : json['purpose'],
        'header': json['header'] == null ? undefined : json['header'],
    };
}
export function PatchChannelRequestToJSON(json) {
    return PatchChannelRequestToJSONTyped(json, false);
}
export function PatchChannelRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'name': value['name'],
        'display_name': value['displayName'],
        'purpose': value['purpose'],
        'header': value['header'],
    };
}
