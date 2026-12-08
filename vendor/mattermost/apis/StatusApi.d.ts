import * as runtime from '../runtime.js';
import { type Status } from '../models/Status.js';
import { type StatusOK } from '../models/StatusOK.js';
import { type UpdateUserCustomStatusRequest } from '../models/UpdateUserCustomStatusRequest.js';
import { type UpdateUserStatusRequest } from '../models/UpdateUserStatusRequest.js';
export interface GetUsersStatusesByIdsRequest {
    requestBody: Array<string>;
}
export interface UnsetUserCustomStatusRequest {
    userId: string;
}
export interface UpdateUserCustomStatusOperationRequest {
    userId: string;
    updateUserCustomStatusRequest: UpdateUserCustomStatusRequest;
}
export interface UpdateUserStatusOperationRequest {
    userId: string;
    updateUserStatusRequest: UpdateUserStatusRequest;
}
export declare class StatusApi extends runtime.BaseAPI {
    getUsersStatusesByIdsRequestOpts(requestParameters: GetUsersStatusesByIdsRequest): Promise<runtime.RequestOpts>;
    getUsersStatusesByIdsRaw(requestParameters: GetUsersStatusesByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Status>>>;
    getUsersStatusesByIds(requestParameters: GetUsersStatusesByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Status>>;
    unsetUserCustomStatusRequestOpts(requestParameters: UnsetUserCustomStatusRequest): Promise<runtime.RequestOpts>;
    unsetUserCustomStatusRaw(requestParameters: UnsetUserCustomStatusRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    unsetUserCustomStatus(requestParameters: UnsetUserCustomStatusRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    updateUserCustomStatusRequestOpts(requestParameters: UpdateUserCustomStatusOperationRequest): Promise<runtime.RequestOpts>;
    updateUserCustomStatusRaw(requestParameters: UpdateUserCustomStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    updateUserCustomStatus(requestParameters: UpdateUserCustomStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    updateUserStatusRequestOpts(requestParameters: UpdateUserStatusOperationRequest): Promise<runtime.RequestOpts>;
    updateUserStatusRaw(requestParameters: UpdateUserStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Status>>;
    updateUserStatus(requestParameters: UpdateUserStatusOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Status>;
}
