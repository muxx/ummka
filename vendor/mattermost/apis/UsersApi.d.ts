import * as runtime from '../runtime.js';
import { type PatchUserRequest } from '../models/PatchUserRequest.js';
import { type SearchUsersRequest } from '../models/SearchUsersRequest.js';
import { type User } from '../models/User.js';
import { type UserAutocomplete } from '../models/UserAutocomplete.js';
export interface AutocompleteUsersRequest {
    inTeam: string;
    name: string;
    limit: number;
    inChannel?: string;
}
export interface GetProfileImageRequest {
    userId: string;
    u?: number;
}
export interface GetUserRequest {
    userId: string;
}
export interface GetUserByEmailRequest {
    email: string;
}
export interface GetUserByUsernameRequest {
    username: string;
}
export interface GetUsersRequest {
    page?: number;
    perPage?: number;
    inTeam?: string;
    notInTeam?: string;
    inChannel?: string;
    notInChannel?: string;
    inGroup?: string;
    groupConstrained?: boolean;
    withoutTeam?: boolean;
    active?: boolean;
    inactive?: boolean;
    role?: string;
    sort?: string;
    roles?: string;
    channelRoles?: string;
    teamRoles?: string;
    cursorId?: string;
    abacMatchOnly?: boolean;
    term?: string;
}
export interface GetUsersByIdsRequest {
    requestBody: Array<string>;
    since?: number;
}
export interface GetUsersByUsernamesRequest {
    requestBody: Array<string>;
}
export interface PatchUserOperationRequest {
    userId: PatchUserOperationUserIdEnum;
    patchUserRequest: PatchUserRequest;
}
export interface SearchUsersOperationRequest {
    searchUsersRequest: SearchUsersRequest;
}
export declare class UsersApi extends runtime.BaseAPI {
    autocompleteUsersRequestOpts(requestParameters: AutocompleteUsersRequest): Promise<runtime.RequestOpts>;
    autocompleteUsersRaw(requestParameters: AutocompleteUsersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<UserAutocomplete>>;
    autocompleteUsers(requestParameters: AutocompleteUsersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<UserAutocomplete>;
    getProfileImageRequestOpts(requestParameters: GetProfileImageRequest): Promise<runtime.RequestOpts>;
    getProfileImageRaw(requestParameters: GetProfileImageRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<runtime.HttpFile>>;
    getProfileImage(requestParameters: GetProfileImageRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.HttpFile>;
    getUserRequestOpts(requestParameters: GetUserRequest): Promise<runtime.RequestOpts>;
    getUserRaw(requestParameters: GetUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<User>>;
    getUser(requestParameters: GetUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<User>;
    getUserByEmailRequestOpts(requestParameters: GetUserByEmailRequest): Promise<runtime.RequestOpts>;
    getUserByEmailRaw(requestParameters: GetUserByEmailRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<User>>;
    getUserByEmail(requestParameters: GetUserByEmailRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<User>;
    getUserByUsernameRequestOpts(requestParameters: GetUserByUsernameRequest): Promise<runtime.RequestOpts>;
    getUserByUsernameRaw(requestParameters: GetUserByUsernameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<User>>;
    getUserByUsername(requestParameters: GetUserByUsernameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<User>;
    getUsersRequestOpts(requestParameters: GetUsersRequest): Promise<runtime.RequestOpts>;
    getUsersRaw(requestParameters: GetUsersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<User>>>;
    getUsers(requestParameters?: GetUsersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<User>>;
    getUsersByIdsRequestOpts(requestParameters: GetUsersByIdsRequest): Promise<runtime.RequestOpts>;
    getUsersByIdsRaw(requestParameters: GetUsersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<User>>>;
    getUsersByIds(requestParameters: GetUsersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<User>>;
    getUsersByUsernamesRequestOpts(requestParameters: GetUsersByUsernamesRequest): Promise<runtime.RequestOpts>;
    getUsersByUsernamesRaw(requestParameters: GetUsersByUsernamesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<User>>>;
    getUsersByUsernames(requestParameters: GetUsersByUsernamesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<User>>;
    patchUserRequestOpts(requestParameters: PatchUserOperationRequest): Promise<runtime.RequestOpts>;
    patchUserRaw(requestParameters: PatchUserOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<User>>;
    patchUser(requestParameters: PatchUserOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<User>;
    searchUsersRequestOpts(requestParameters: SearchUsersOperationRequest): Promise<runtime.RequestOpts>;
    searchUsersRaw(requestParameters: SearchUsersOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<User>>>;
    searchUsers(requestParameters: SearchUsersOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<User>>;
}
export declare const PatchUserOperationUserIdEnum: {
    readonly Me: 'me';
};
export type PatchUserOperationUserIdEnum = typeof PatchUserOperationUserIdEnum[keyof typeof PatchUserOperationUserIdEnum];
