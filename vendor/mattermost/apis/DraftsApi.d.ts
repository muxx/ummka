import * as runtime from '../runtime.js';
import { type Draft } from '../models/Draft.js';
import { type DraftUpsertRequest } from '../models/DraftUpsertRequest.js';
import { type StatusOK } from '../models/StatusOK.js';
export interface DeleteDraftRequest {
    userId: string;
    channelId: string;
    connectionId?: string;
}
export interface DeleteDraftForThreadRequest {
    userId: string;
    channelId: string;
    threadId: string;
    connectionId?: string;
}
export interface GetDraftsRequest {
    userId: string;
    teamId: string;
}
export interface UpsertDraftRequest {
    draftUpsertRequest: DraftUpsertRequest;
    connectionId?: string;
}
export declare class DraftsApi extends runtime.BaseAPI {
    deleteDraftRequestOpts(requestParameters: DeleteDraftRequest): Promise<runtime.RequestOpts>;
    deleteDraftRaw(requestParameters: DeleteDraftRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    deleteDraft(requestParameters: DeleteDraftRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    deleteDraftForThreadRequestOpts(requestParameters: DeleteDraftForThreadRequest): Promise<runtime.RequestOpts>;
    deleteDraftForThreadRaw(requestParameters: DeleteDraftForThreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    deleteDraftForThread(requestParameters: DeleteDraftForThreadRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    getDraftsRequestOpts(requestParameters: GetDraftsRequest): Promise<runtime.RequestOpts>;
    getDraftsRaw(requestParameters: GetDraftsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Draft> | null>>;
    getDrafts(requestParameters: GetDraftsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Draft> | null>;
    upsertDraftRequestOpts(requestParameters: UpsertDraftRequest): Promise<runtime.RequestOpts>;
    upsertDraftRaw(requestParameters: UpsertDraftRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Draft | null>>;
    upsertDraft(requestParameters: UpsertDraftRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Draft | null>;
}
