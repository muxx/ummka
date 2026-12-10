import * as runtime from '../runtime.js';
import { AddTeamMemberRequestToJSON, } from '../models/AddTeamMemberRequest.js';
import { EmailInviteWithErrorFromJSON, } from '../models/EmailInviteWithError.js';
import { InviteGuestsToTeamRequestToJSON, } from '../models/InviteGuestsToTeamRequest.js';
import { InviteUsersToTeamRequestToJSON, } from '../models/InviteUsersToTeamRequest.js';
import { PatchTeamRequestToJSON, } from '../models/PatchTeamRequest.js';
import { StatusOKFromJSON, } from '../models/StatusOK.js';
import { TeamFromJSON, } from '../models/Team.js';
import { TeamMemberFromJSON, } from '../models/TeamMember.js';
import { TeamMemberWithErrorFromJSON, } from '../models/TeamMemberWithError.js';
import { UpdateTeamMemberSchemeRolesRequestToJSON, } from '../models/UpdateTeamMemberSchemeRolesRequest.js';
export class TeamsApi extends runtime.BaseAPI {
    async addTeamMemberRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling addTeamMember().');
        }
        if (requestParameters['addTeamMemberRequest'] == null) {
            throw new runtime.RequiredError('addTeamMemberRequest', 'Required parameter "addTeamMemberRequest" was null or undefined when calling addTeamMember().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: AddTeamMemberRequestToJSON(requestParameters['addTeamMemberRequest']),
        };
    }
    async addTeamMemberRaw(requestParameters, initOverrides) {
        const requestOptions = await this.addTeamMemberRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamMemberFromJSON(jsonValue));
    }
    async addTeamMember(requestParameters, initOverrides) {
        const response = await this.addTeamMemberRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async addTeamMembersRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling addTeamMembers().');
        }
        if (requestParameters['graceful'] == null) {
            throw new runtime.RequiredError('graceful', 'Required parameter "graceful" was null or undefined when calling addTeamMembers().');
        }
        if (requestParameters['addTeamMemberRequest'] == null) {
            throw new runtime.RequiredError('addTeamMemberRequest', 'Required parameter "addTeamMemberRequest" was null or undefined when calling addTeamMembers().');
        }
        if (!Array.isArray(requestParameters['addTeamMemberRequest']) || requestParameters['addTeamMemberRequest'].length < 1) {
            throw new runtime.RequiredError('addTeamMemberRequest', 'Parameter "addTeamMemberRequest" requires at least 1 item(s).');
        }
        const queryParameters = {};
        if (requestParameters['graceful'] !== true) {
            throw new runtime.RequiredError('graceful', 'Parameter "graceful" must be true.');
        }
        if (requestParameters['graceful'] != null) {
            queryParameters['graceful'] = requestParameters['graceful'];
        }
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members/batch`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: requestParameters['addTeamMemberRequest'].map(AddTeamMemberRequestToJSON),
        };
    }
    async addTeamMembersRaw(requestParameters, initOverrides) {
        const requestOptions = await this.addTeamMembersRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(TeamMemberWithErrorFromJSON));
    }
    async addTeamMembers(requestParameters, initOverrides) {
        const response = await this.addTeamMembersRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getTeam().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamFromJSON(jsonValue));
    }
    async getTeam(requestParameters, initOverrides) {
        const response = await this.getTeamRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamByNameRequestOpts(requestParameters) {
        if (requestParameters['name'] == null) {
            throw new runtime.RequiredError('name', 'Required parameter "name" was null or undefined when calling getTeamByName().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/name/{name}`;
        urlPath = urlPath.replace('{name}', encodeURIComponent(String(requestParameters['name'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamByNameRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamByNameRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamFromJSON(jsonValue));
    }
    async getTeamByName(requestParameters, initOverrides) {
        const response = await this.getTeamByNameRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamIconRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getTeamIcon().');
        }
        const queryParameters = {};
        if (requestParameters['u'] != null) {
            queryParameters['_'] = requestParameters['u'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/image`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamIconRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamIconRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.BlobApiResponse(response);
    }
    async getTeamIcon(requestParameters, initOverrides) {
        const response = await this.getTeamIconRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamMemberRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getTeamMember().');
        }
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getTeamMember().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members/{user_id}`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamMemberRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamMemberRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamMemberFromJSON(jsonValue));
    }
    async getTeamMember(requestParameters, initOverrides) {
        const response = await this.getTeamMemberRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamMembersByIdsRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getTeamMembersByIds().');
        }
        if (requestParameters['requestBody'] == null) {
            throw new runtime.RequiredError('requestBody', 'Required parameter "requestBody" was null or undefined when calling getTeamMembersByIds().');
        }
        if (!Array.isArray(requestParameters['requestBody']) || requestParameters['requestBody'].length < 1) {
            throw new runtime.RequiredError('requestBody', 'Parameter "requestBody" requires at least 1 item(s).');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members/ids`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: requestParameters['requestBody'],
        };
    }
    async getTeamMembersByIdsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamMembersByIdsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(TeamMemberFromJSON));
    }
    async getTeamMembersByIds(requestParameters, initOverrides) {
        const response = await this.getTeamMembersByIdsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamMembersForUserRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getTeamMembersForUser().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/teams/members`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamMembersForUserRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamMembersForUserRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(TeamMemberFromJSON));
    }
    async getTeamMembersForUser(requestParameters, initOverrides) {
        const response = await this.getTeamMembersForUserRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getTeamsForUserRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getTeamsForUser().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/teams`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getTeamsForUserRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getTeamsForUserRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(TeamFromJSON));
    }
    async getTeamsForUser(requestParameters, initOverrides) {
        const response = await this.getTeamsForUserRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async inviteGuestsToTeamRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling inviteGuestsToTeam().');
        }
        if (requestParameters['graceful'] == null) {
            throw new runtime.RequiredError('graceful', 'Required parameter "graceful" was null or undefined when calling inviteGuestsToTeam().');
        }
        if (requestParameters['inviteGuestsToTeamRequest'] == null) {
            throw new runtime.RequiredError('inviteGuestsToTeamRequest', 'Required parameter "inviteGuestsToTeamRequest" was null or undefined when calling inviteGuestsToTeam().');
        }
        if (!Array.isArray(requestParameters['inviteGuestsToTeamRequest']['emails']) || requestParameters['inviteGuestsToTeamRequest']['emails'].length < 1) {
            throw new runtime.RequiredError('inviteGuestsToTeamRequest.emails', 'Parameter "inviteGuestsToTeamRequest.emails" requires at least 1 item(s).');
        }
        if (!Array.isArray(requestParameters['inviteGuestsToTeamRequest']['channels']) || requestParameters['inviteGuestsToTeamRequest']['channels'].length < 1) {
            throw new runtime.RequiredError('inviteGuestsToTeamRequest.channels', 'Parameter "inviteGuestsToTeamRequest.channels" requires at least 1 item(s).');
        }
        const queryParameters = {};
        if (requestParameters['graceful'] !== true) {
            throw new runtime.RequiredError('graceful', 'Parameter "graceful" must be true.');
        }
        if (requestParameters['graceful'] != null) {
            queryParameters['graceful'] = requestParameters['graceful'];
        }
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/invite-guests/email`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: InviteGuestsToTeamRequestToJSON(requestParameters['inviteGuestsToTeamRequest']),
        };
    }
    async inviteGuestsToTeamRaw(requestParameters, initOverrides) {
        const requestOptions = await this.inviteGuestsToTeamRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(EmailInviteWithErrorFromJSON));
    }
    async inviteGuestsToTeam(requestParameters, initOverrides) {
        const response = await this.inviteGuestsToTeamRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async inviteUsersToTeamRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling inviteUsersToTeam().');
        }
        if (requestParameters['graceful'] == null) {
            throw new runtime.RequiredError('graceful', 'Required parameter "graceful" was null or undefined when calling inviteUsersToTeam().');
        }
        if (requestParameters['inviteUsersToTeamRequest'] == null) {
            throw new runtime.RequiredError('inviteUsersToTeamRequest', 'Required parameter "inviteUsersToTeamRequest" was null or undefined when calling inviteUsersToTeam().');
        }
        const queryParameters = {};
        if (requestParameters['graceful'] !== true) {
            throw new runtime.RequiredError('graceful', 'Parameter "graceful" must be true.');
        }
        if (requestParameters['graceful'] != null) {
            queryParameters['graceful'] = requestParameters['graceful'];
        }
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/invite/email`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: InviteUsersToTeamRequestToJSON(requestParameters['inviteUsersToTeamRequest']),
        };
    }
    async inviteUsersToTeamRaw(requestParameters, initOverrides) {
        const requestOptions = await this.inviteUsersToTeamRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(EmailInviteWithErrorFromJSON));
    }
    async inviteUsersToTeam(requestParameters, initOverrides) {
        const response = await this.inviteUsersToTeamRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async patchTeamRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling patchTeam().');
        }
        if (requestParameters['patchTeamRequest'] == null) {
            throw new runtime.RequiredError('patchTeamRequest', 'Required parameter "patchTeamRequest" was null or undefined when calling patchTeam().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/patch`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: PatchTeamRequestToJSON(requestParameters['patchTeamRequest']),
        };
    }
    async patchTeamRaw(requestParameters, initOverrides) {
        const requestOptions = await this.patchTeamRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamFromJSON(jsonValue));
    }
    async patchTeam(requestParameters, initOverrides) {
        const response = await this.patchTeamRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async regenerateTeamInviteIdRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling regenerateTeamInviteId().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/regenerate_invite_id`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async regenerateTeamInviteIdRaw(requestParameters, initOverrides) {
        const requestOptions = await this.regenerateTeamInviteIdRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => TeamFromJSON(jsonValue));
    }
    async regenerateTeamInviteId(requestParameters, initOverrides) {
        const response = await this.regenerateTeamInviteIdRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async removeTeamIconRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling removeTeamIcon().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/image`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async removeTeamIconRaw(requestParameters, initOverrides) {
        const requestOptions = await this.removeTeamIconRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async removeTeamIcon(requestParameters, initOverrides) {
        const response = await this.removeTeamIconRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async removeTeamMemberRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling removeTeamMember().');
        }
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling removeTeamMember().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members/{user_id}`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async removeTeamMemberRaw(requestParameters, initOverrides) {
        const requestOptions = await this.removeTeamMemberRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async removeTeamMember(requestParameters, initOverrides) {
        const response = await this.removeTeamMemberRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async setTeamIconRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling setTeamIcon().');
        }
        if (requestParameters['image'] == null) {
            throw new runtime.RequiredError('image', 'Required parameter "image" was null or undefined when calling setTeamIcon().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        const consumes = [
            { contentType: 'multipart/form-data' },
        ];
        const canConsumeForm = runtime.canConsumeForm(consumes);
        let formParams;
        let useForm = false;
        useForm = canConsumeForm;
        if (useForm) {
            formParams = new FormData();
        }
        else {
            formParams = new URLSearchParams();
        }
        if (requestParameters['image'] != null) {
            formParams.append('image', requestParameters['image']);
        }
        let urlPath = `/api/v4/teams/{team_id}/image`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: formParams,
        };
    }
    async setTeamIconRaw(requestParameters, initOverrides) {
        const requestOptions = await this.setTeamIconRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async setTeamIcon(requestParameters, initOverrides) {
        const response = await this.setTeamIconRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async updateTeamMemberSchemeRolesRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling updateTeamMemberSchemeRoles().');
        }
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling updateTeamMemberSchemeRoles().');
        }
        if (requestParameters['updateTeamMemberSchemeRolesRequest'] == null) {
            throw new runtime.RequiredError('updateTeamMemberSchemeRolesRequest', 'Required parameter "updateTeamMemberSchemeRolesRequest" was null or undefined when calling updateTeamMemberSchemeRoles().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/teams/{team_id}/members/{user_id}/schemeRoles`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: UpdateTeamMemberSchemeRolesRequestToJSON(requestParameters['updateTeamMemberSchemeRolesRequest']),
        };
    }
    async updateTeamMemberSchemeRolesRaw(requestParameters, initOverrides) {
        const requestOptions = await this.updateTeamMemberSchemeRolesRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async updateTeamMemberSchemeRoles(requestParameters, initOverrides) {
        const response = await this.updateTeamMemberSchemeRolesRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
