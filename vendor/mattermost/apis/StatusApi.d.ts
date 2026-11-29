import * as runtime from '../runtime.js';
import { type Status } from '../models/Status.js';
import { type UpdateUserStatusRequest } from '../models/UpdateUserStatusRequest.js';
export interface GetUsersStatusesByIdsRequest {
    requestBody: Array<string>;
}
export interface UpdateUserStatusOperationRequest {
    userId: string;
    updateUserStatusRequest: UpdateUserStatusRequest;
}
export declare class StatusApi extends runtime.BaseAPI {
    getUsersStatusesByIdsRequestOpts(requestParameters: GetUsersStatusesByIdsRequest): Promise<runtime.RequestOpts>;
    getUsersStatusesByIdsRaw(requestParameters: GetUsersStatusesByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Status>>>;
    getUsersStatusesByIds(requestParameters: GetUsersStatusesByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Status>>;
    updateUserStatusRequestOpts(requestParameters: UpdateUserStatusOperationRequest): Promise<runtime.RequestOpts>;
    updateUserStatusRaw(requestParameters: UpdateUserStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Status>>;
    updateUserStatus(requestParameters: UpdateUserStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Status>;
}
