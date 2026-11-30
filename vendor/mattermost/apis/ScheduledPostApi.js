import * as runtime from '../runtime.js';
import { CreateScheduledPostRequestToJSON, } from '../models/CreateScheduledPostRequest.js';
import { ScheduledPostFromJSON, } from '../models/ScheduledPost.js';
import { UpdateScheduledPostRequestToJSON, } from '../models/UpdateScheduledPostRequest.js';
export class ScheduledPostApi extends runtime.BaseAPI {
    async createScheduledPostRequestOpts(requestParameters) {
        if (requestParameters['createScheduledPostRequest'] == null) {
            throw new runtime.RequiredError('createScheduledPostRequest', 'Required parameter "createScheduledPostRequest" was null or undefined when calling createScheduledPost().');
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
        let urlPath = `/api/v4/posts/schedule`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: CreateScheduledPostRequestToJSON(requestParameters['createScheduledPostRequest']),
        };
    }
    async createScheduledPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.createScheduledPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => ScheduledPostFromJSON(jsonValue));
    }
    async createScheduledPost(requestParameters, initOverrides) {
        const response = await this.createScheduledPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async deleteScheduledPostRequestOpts(requestParameters) {
        if (requestParameters['scheduledPostId'] == null) {
            throw new runtime.RequiredError('scheduledPostId', 'Required parameter "scheduledPostId" was null or undefined when calling deleteScheduledPost().');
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
        let urlPath = `/api/v4/posts/schedule/{scheduled_post_id}`;
        urlPath = urlPath.replace('{scheduled_post_id}', encodeURIComponent(String(requestParameters['scheduledPostId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async deleteScheduledPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.deleteScheduledPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => ScheduledPostFromJSON(jsonValue));
    }
    async deleteScheduledPost(requestParameters, initOverrides) {
        const response = await this.deleteScheduledPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getUserScheduledPostsRequestOpts(requestParameters) {
        if (requestParameters['teamId'] == null) {
            throw new runtime.RequiredError('teamId', 'Required parameter "teamId" was null or undefined when calling getUserScheduledPosts().');
        }
        const queryParameters = {};
        if (requestParameters['includeDirectChannels'] != null) {
            queryParameters['includeDirectChannels'] = requestParameters['includeDirectChannels'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/posts/scheduled/team/{team_id}`;
        urlPath = urlPath.replace('{team_id}', encodeURIComponent(String(requestParameters['teamId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getUserScheduledPostsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getUserScheduledPostsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, json => Object.fromEntries(Object.keys(json).map(key => [key, json[key].map(ScheduledPostFromJSON)])));
    }
    async getUserScheduledPosts(requestParameters, initOverrides) {
        const response = await this.getUserScheduledPostsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async updateScheduledPostRequestOpts(requestParameters) {
        if (requestParameters['scheduledPostId'] == null) {
            throw new runtime.RequiredError('scheduledPostId', 'Required parameter "scheduledPostId" was null or undefined when calling updateScheduledPost().');
        }
        if (requestParameters['updateScheduledPostRequest'] == null) {
            throw new runtime.RequiredError('updateScheduledPostRequest', 'Required parameter "updateScheduledPostRequest" was null or undefined when calling updateScheduledPost().');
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
        let urlPath = `/api/v4/posts/schedule/{scheduled_post_id}`;
        urlPath = urlPath.replace('{scheduled_post_id}', encodeURIComponent(String(requestParameters['scheduledPostId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: UpdateScheduledPostRequestToJSON(requestParameters['updateScheduledPostRequest']),
        };
    }
    async updateScheduledPostRaw(requestParameters, initOverrides) {
        const requestOptions = await this.updateScheduledPostRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => ScheduledPostFromJSON(jsonValue));
    }
    async updateScheduledPost(requestParameters, initOverrides) {
        const response = await this.updateScheduledPostRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
