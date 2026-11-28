export function instanceOfCreateChannelRequest(value) {
    if ((!('teamId' in value) && !('team_id' in value)) || (value['teamId'] === undefined && value['team_id'] === undefined))
        return false;
    if (!('name' in value) || value['name'] === undefined)
        return false;
    if ((!('displayName' in value) && !('display_name' in value)) || (value['displayName'] === undefined && value['display_name'] === undefined))
        return false;
    if (!('type' in value) || value['type'] === undefined)
        return false;
    return true;
}
export function CreateChannelRequestFromJSON(json) {
    return CreateChannelRequestFromJSONTyped(json, false);
}
export function CreateChannelRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'teamId': json['team_id'],
        'name': json['name'],
        'displayName': json['display_name'],
        'purpose': json['purpose'] == null ? undefined : json['purpose'],
        'header': json['header'] == null ? undefined : json['header'],
        'type': json['type'],
    };
}
export function CreateChannelRequestToJSON(json) {
    return CreateChannelRequestToJSONTyped(json, false);
}
export function CreateChannelRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'team_id': value['teamId'],
        'name': value['name'],
        'display_name': value['displayName'],
        'purpose': value['purpose'],
        'header': value['header'],
        'type': value['type'],
    };
}
