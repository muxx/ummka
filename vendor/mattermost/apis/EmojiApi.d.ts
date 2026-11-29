import * as runtime from '../runtime.js';
import { type Emoji } from '../models/Emoji.js';
import { type SearchEmojiRequest } from '../models/SearchEmojiRequest.js';
export interface GetEmojiByNameRequest {
    emojiName: string;
}
export interface GetEmojiImageRequest {
    emojiId: string;
}
export interface GetEmojiListRequest {
    page?: number;
    perPage?: number;
    sort?: string;
}
export interface SearchEmojiOperationRequest {
    searchEmojiRequest: SearchEmojiRequest;
}
export declare class EmojiApi extends runtime.BaseAPI {
    getEmojiByNameRequestOpts(requestParameters: GetEmojiByNameRequest): Promise<runtime.RequestOpts>;
    getEmojiByNameRaw(requestParameters: GetEmojiByNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Emoji>>;
    getEmojiByName(requestParameters: GetEmojiByNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Emoji>;
    getEmojiImageRequestOpts(requestParameters: GetEmojiImageRequest): Promise<runtime.RequestOpts>;
    getEmojiImageRaw(requestParameters: GetEmojiImageRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<runtime.HttpFile>>;
    getEmojiImage(requestParameters: GetEmojiImageRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.HttpFile>;
    getEmojiListRequestOpts(requestParameters: GetEmojiListRequest): Promise<runtime.RequestOpts>;
    getEmojiListRaw(requestParameters: GetEmojiListRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Emoji>>>;
    getEmojiList(requestParameters?: GetEmojiListRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Emoji>>;
    searchEmojiRequestOpts(requestParameters: SearchEmojiOperationRequest): Promise<runtime.RequestOpts>;
    searchEmojiRaw(requestParameters: SearchEmojiOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Emoji>>>;
    searchEmoji(requestParameters: SearchEmojiOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Emoji>>;
}
