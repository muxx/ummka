import * as runtime from '../runtime.js';
import { type CreateScheduledPostRequest } from '../models/CreateScheduledPostRequest.js';
import { type ScheduledPost } from '../models/ScheduledPost.js';
import { type UpdateScheduledPostRequest } from '../models/UpdateScheduledPostRequest.js';
export interface CreateScheduledPostOperationRequest {
    createScheduledPostRequest: CreateScheduledPostRequest;
    connectionId?: string;
}
export interface DeleteScheduledPostRequest {
    scheduledPostId: string;
    connectionId?: string;
}
export interface GetUserScheduledPostsRequest {
    teamId: string;
    includeDirectChannels?: boolean;
}
export interface UpdateScheduledPostOperationRequest {
    scheduledPostId: string;
    updateScheduledPostRequest: UpdateScheduledPostRequest;
    connectionId?: string;
}
export declare class ScheduledPostApi extends runtime.BaseAPI {
    createScheduledPostRequestOpts(requestParameters: CreateScheduledPostOperationRequest): Promise<runtime.RequestOpts>;
    createScheduledPostRaw(requestParameters: CreateScheduledPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ScheduledPost>>;
    createScheduledPost(requestParameters: CreateScheduledPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ScheduledPost>;
    deleteScheduledPostRequestOpts(requestParameters: DeleteScheduledPostRequest): Promise<runtime.RequestOpts>;
    deleteScheduledPostRaw(requestParameters: DeleteScheduledPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ScheduledPost>>;
    deleteScheduledPost(requestParameters: DeleteScheduledPostRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ScheduledPost>;
    getUserScheduledPostsRequestOpts(requestParameters: GetUserScheduledPostsRequest): Promise<runtime.RequestOpts>;
    getUserScheduledPostsRaw(requestParameters: GetUserScheduledPostsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<{
        [key: string]: Array<ScheduledPost>;
    }>>;
    getUserScheduledPosts(requestParameters: GetUserScheduledPostsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<{
        [key: string]: Array<ScheduledPost>;
    }>;
    updateScheduledPostRequestOpts(requestParameters: UpdateScheduledPostOperationRequest): Promise<runtime.RequestOpts>;
    updateScheduledPostRaw(requestParameters: UpdateScheduledPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ScheduledPost>>;
    updateScheduledPost(requestParameters: UpdateScheduledPostOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ScheduledPost>;
}
