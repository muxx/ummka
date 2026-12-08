export function instanceOfUpdateChannelMemberSchemeRolesRequest(value) {
    if ((!('schemeAdmin' in value) && !('scheme_admin' in value)) || (value['schemeAdmin'] === undefined && value['scheme_admin'] === undefined))
        return false;
    if ((!('schemeUser' in value) && !('scheme_user' in value)) || (value['schemeUser'] === undefined && value['scheme_user'] === undefined))
        return false;
    return true;
}
export function UpdateChannelMemberSchemeRolesRequestFromJSON(json) {
    return UpdateChannelMemberSchemeRolesRequestFromJSONTyped(json, false);
}
export function UpdateChannelMemberSchemeRolesRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null) {
        return json;
    }
    return {
        'schemeAdmin': json['scheme_admin'],
        'schemeUser': json['scheme_user'],
    };
}
export function UpdateChannelMemberSchemeRolesRequestToJSON(json) {
    return UpdateChannelMemberSchemeRolesRequestToJSONTyped(json, false);
}
export function UpdateChannelMemberSchemeRolesRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'scheme_admin': value['schemeAdmin'],
        'scheme_user': value['schemeUser'],
    };
}
