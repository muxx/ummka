import * as runtime from '../runtime.js';
import { EmojiFromJSON, } from '../models/Emoji.js';
import { SearchEmojiRequestToJSON, } from '../models/SearchEmojiRequest.js';
export class EmojiApi extends runtime.BaseAPI {
    async getEmojiByNameRequestOpts(requestParameters) {
        if (requestParameters['emojiName'] == null) {
            throw new runtime.RequiredError('emojiName', 'Required parameter "emojiName" was null or undefined when calling getEmojiByName().');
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
        let urlPath = `/api/v4/emoji/name/{emoji_name}`;
        urlPath = urlPath.replace('{emoji_name}', encodeURIComponent(String(requestParameters['emojiName'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getEmojiByNameRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getEmojiByNameRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => EmojiFromJSON(jsonValue));
    }
    async getEmojiByName(requestParameters, initOverrides) {
        const response = await this.getEmojiByNameRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getEmojiImageRequestOpts(requestParameters) {
        if (requestParameters['emojiId'] == null) {
            throw new runtime.RequiredError('emojiId', 'Required parameter "emojiId" was null or undefined when calling getEmojiImage().');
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
        let urlPath = `/api/v4/emoji/{emoji_id}/image`;
        urlPath = urlPath.replace('{emoji_id}', encodeURIComponent(String(requestParameters['emojiId'])));
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getEmojiImageRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getEmojiImageRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.BlobApiResponse(response);
    }
    async getEmojiImage(requestParameters, initOverrides) {
        const response = await this.getEmojiImageRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async getEmojiListRequestOpts(requestParameters) {
        const queryParameters = {};
        if (requestParameters['page'] != null) {
            queryParameters['page'] = requestParameters['page'];
        }
        if (requestParameters['perPage'] != null) {
            queryParameters['per_page'] = requestParameters['perPage'];
        }
        if (requestParameters['sort'] != null) {
            queryParameters['sort'] = requestParameters['sort'];
        }
        const headerParameters = {};
        if (this.configuration && this.configuration.accessToken) {
            const token = this.configuration.accessToken;
            const tokenString = await token("bearerAuth", []);
            if (tokenString) {
                headerParameters["Authorization"] = `Bearer ${tokenString}`;
            }
        }
        let urlPath = `/api/v4/emoji`;
        return {
            path: urlPath,
            method: 'GET',
            headers: headerParameters,
            query: queryParameters,
        };
    }
    async getEmojiListRaw(requestParameters, initOverrides) {
        const requestOptions = await this.getEmojiListRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(EmojiFromJSON));
    }
    async getEmojiList(requestParameters = {}, initOverrides) {
        const response = await this.getEmojiListRaw(requestParameters, initOverrides);
        return await response.value();
    }
    async searchEmojiRequestOpts(requestParameters) {
        if (requestParameters['searchEmojiRequest'] == null) {
            throw new runtime.RequiredError('searchEmojiRequest', 'Required parameter "searchEmojiRequest" was null or undefined when calling searchEmoji().');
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
        let urlPath = `/api/v4/emoji/search`;
        return {
            path: urlPath,
            method: 'POST',
            headers: headerParameters,
            query: queryParameters,
            body: SearchEmojiRequestToJSON(requestParameters['searchEmojiRequest']),
        };
    }
    async searchEmojiRaw(requestParameters, initOverrides) {
        const requestOptions = await this.searchEmojiRequestOpts(requestParameters);
        const response = await this.request(requestOptions, initOverrides);
        return new runtime.JSONApiResponse(response, (jsonValue) => jsonValue.map(EmojiFromJSON));
    }
    async searchEmoji(requestParameters, initOverrides) {
        const response = await this.searchEmojiRaw(requestParameters, initOverrides);
        return await response.value();
    }
}
