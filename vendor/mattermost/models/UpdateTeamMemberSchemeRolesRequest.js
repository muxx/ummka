export function instanceOfUpdateTeamMemberSchemeRolesRequest(value) {
    if ((!('schemeAdmin' in value) && !('scheme_admin' in value)) || (value['schemeAdmin'] === undefined && value['scheme_admin'] === undefined))
        return false;
    if (typeof value['schemeAdmin'] !== 'boolean')
        return false;
    if ((!('schemeUser' in value) && !('scheme_user' in value)) || (value['schemeUser'] === undefined && value['scheme_user'] === undefined))
        return false;
    if (value['schemeUser'] !== true)
        return false;
    if (value['schemeGuest'] !== undefined && value['schemeGuest'] !== false)
        return false;
    return true;
}
export function UpdateTeamMemberSchemeRolesRequestFromJSON(json) {
    return UpdateTeamMemberSchemeRolesRequestFromJSONTyped(json, false);
}
export function UpdateTeamMemberSchemeRolesRequestFromJSONTyped(json, ignoreDiscriminator) {
    if (json == null || typeof json !== 'object') {
        throw new TypeError('Invalid UpdateTeamMemberSchemeRolesRequest JSON');
    }
    if (json['scheme_user'] !== true) {
        throw new TypeError('Invalid UpdateTeamMemberSchemeRolesRequest field scheme_user');
    }
    if (json['scheme_guest'] !== false && json['scheme_guest'] !== undefined) {
        throw new TypeError('Invalid UpdateTeamMemberSchemeRolesRequest field scheme_guest');
    }
    const decoded = {
        'schemeAdmin': json['scheme_admin'],
        'schemeUser': json['scheme_user'],
        'schemeGuest': json['scheme_guest'] == null ? undefined : json['scheme_guest'],
    };
    if (!instanceOfUpdateTeamMemberSchemeRolesRequest(decoded)) {
        throw new TypeError('Invalid UpdateTeamMemberSchemeRolesRequest JSON');
    }
    return decoded;
}
export function UpdateTeamMemberSchemeRolesRequestToJSON(json) {
    return UpdateTeamMemberSchemeRolesRequestToJSONTyped(json, false);
}
export function UpdateTeamMemberSchemeRolesRequestToJSONTyped(value, ignoreDiscriminator = false) {
    if (value == null) {
        return value;
    }
    return {
        'scheme_admin': value['schemeAdmin'],
        'scheme_user': value['schemeUser'],
        'scheme_guest': value['schemeGuest'],
    };
}
