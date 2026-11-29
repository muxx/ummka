import * as runtime from '../runtime.js';
import { DraftFromJSON, } from '../models/Draft.js';
import { DraftUpsertRequestToJSON, } from '../models/DraftUpsertRequest.js';
import { StatusOKFromJSON, } from '../models/StatusOK.js';
export class DraftsApi extends runtime.BaseAPI {
    async deleteDraftRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling deleteDraft().');
        }
        if (requestParameters['channelId'] == null) {
            throw new runtime.RequiredError('channelId', 'Required parameter "channelId" was null or undefined when calling deleteDraft().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (requestParameters['connectionId'] != null) {
            headerParameters['Connection-Id'] = String(requestParameters['connectionId']);
        }
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/channels/{channel_id}/drafts`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{channel_id}', encodeURIComponent(String(requestParameters['channelId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async deleteDraftRaw(requestParameters, initOverrides) {
        const requestOptions = await this.deleteDraftRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async deleteDraft(requestParameters, initOverrides) {
        const response = await this.deleteDraftRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async deleteDraftForThreadRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling deleteDraftForThread().');
        }
        if (requestParameters['channelId'] == null) {
            throw new runtime.RequiredError('channelId', 'Required parameter "channelId" was null or undefined when calling deleteDraftForThread().');
        }
        if (requestParameters['threadId'] == null) {
            throw new runtime.RequiredError('threadId', 'Required parameter "threadId" was null or undefined when calling deleteDraftForThread().');
        }
        const queryParameters = {};
        const headerParameters = {};
        if (requestParameters['connectionId'] != null) {
            headerParameters['Connection-Id'] = String(requestParameters['connectionId']);
        }
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/users/{user_id}/channels/{channel_id}/drafts/{thread_id}`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{channel_id}', encodeURIComponent(String(requestParameters['channelId'])));
        urlPath = urlPath.replace('{thread_id}', encodeURIComponent(String(requestParameters['threadId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async deleteDraftForThreadRaw(requestParameters, initOverrides) {
        const requestOptions = await this.deleteDraftForThreadRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async deleteDraftForThread(requestParameters, initOverrides) {
        const response = await this.deleteDraftForThreadRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getDraftsRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling getDrafts().');
        }
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getDrafts().');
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
        let urlPath = `/api/v4/users/{user_id}/teams/{team_id}/drafts`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getDraftsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getDraftsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue === null ? null : jsonValue.map(DraftFromJSON));
    }
    async getDrafts(requestParameters, initOverrides) {
        const response = await this.getDraftsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async upsertDraftRequestOpts(requestParameters) {
        if (requestParameters['draftUpsertRequest'] == null) {
            throw new runtime.RequiredError('draftUpsertRequest', 'Required parameter "draftUpsertRequest" was null or undefined when calling upsertDraft().');
        }
        const queryParameters = {};
        const headerParameters = {};
        headerParameters['Content-Type'] = 'application/json';
        if (requestParameters['connectionId'] != null) {
            headerParameters['Connection-Id'] = String(requestParameters['connectionId']);
        }
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/drafts`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: DraftUpsertRequestToJSON(requestParameters['draftUpsertRequest']),
        };
    }
    async upsertDraftRaw(requestParameters, initOverrides) {
        const requestOptions = await this.upsertDraftRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => DraftFromJSON(jsonValue));
    }
    async upsertDraft(requestParameters, initOverrides) {
        const response = await this.upsertDraftRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
