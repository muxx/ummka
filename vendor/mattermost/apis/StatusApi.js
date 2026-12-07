import * as runtime from '../runtime.js';
import { StatusFromJSON, } from '../models/Status.js';
import { StatusOKFromJSON, } from '../models/StatusOK.js';
import { UpdateUserCustomStatusRequestToJSON, } from '../models/UpdateUserCustomStatusRequest.js';
import { UpdateUserStatusRequestToJSON, } from '../models/UpdateUserStatusRequest.js';
export class StatusApi extends runtime.BaseAPI {
    async getUsersStatusesByIdsRequestOpts(requestParameters) {
        if (requestParameters['requestBody'] == null) {
            throw new runtime.RequiredError('requestBody', 'Required parameter "requestBody" was null or undefined when calling getUsersStatusesByIds().');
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
        let urlPath = `/api/v4/users/status/ids`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: requestParameters['requestBody'],
        };
    }
    async getUsersStatusesByIdsRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getUsersStatusesByIdsRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(StatusFromJSON));
    }
    async getUsersStatusesByIds(requestParameters, initOverrides) {
        const response = await this.getUsersStatusesByIdsRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async unsetUserCustomStatusRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling unsetUserCustomStatus().');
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
        let urlPath = `/api/v4/users/{user_id}/status/custom`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'DELETE',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async unsetUserCustomStatusRaw(requestParameters, initOverrides) {
        const requestOptions = await this.unsetUserCustomStatusRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async unsetUserCustomStatus(requestParameters, initOverrides) {
        const response = await this.unsetUserCustomStatusRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async updateUserCustomStatusRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling updateUserCustomStatus().');
        }
        if (requestParameters['updateUserCustomStatusRequest'] == null) {
            throw new runtime.RequiredError('updateUserCustomStatusRequest', 'Required parameter "updateUserCustomStatusRequest" was null or undefined when calling updateUserCustomStatus().');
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
        let urlPath = `/api/v4/users/{user_id}/status/custom`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: UpdateUserCustomStatusRequestToJSON(requestParameters['updateUserCustomStatusRequest']),
        };
    }
    async updateUserCustomStatusRaw(requestParameters, initOverrides) {
        const requestOptions = await this.updateUserCustomStatusRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusOKFromJSON(jsonValue));
    }
    async updateUserCustomStatus(requestParameters, initOverrides) {
        const response = await this.updateUserCustomStatusRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async updateUserStatusRequestOpts(requestParameters) {
        if (requestParameters['userId'] == null) {
            throw new runtime.RequiredError('userId', 'Required parameter "userId" was null or undefined when calling updateUserStatus().');
        }
        if (requestParameters['updateUserStatusRequest'] == null) {
            throw new runtime.RequiredError('updateUserStatusRequest', 'Required parameter "updateUserStatusRequest" was null or undefined when calling updateUserStatus().');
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
        let urlPath = `/api/v4/users/{user_id}/status`;
        urlPath = urlPath.replace('{user_id}', encodeURIComponent(String(requestParameters['userId'])));
        return {
            path: urlPath,
            method: 'PUT',
            headers: headerParameters,
            query: queryParameters,
            body: UpdateUserStatusRequestToJSON(requestParameters['updateUserStatusRequest']),
        };
    }
    async updateUserStatusRaw(requestParameters, initOverrides) {
        const requestOptions = await this.updateUserStatusRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => StatusFromJSON(jsonValue));
    }
    async updateUserStatus(requestParameters, initOverrides) {
        const response = await this.updateUserStatusRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
