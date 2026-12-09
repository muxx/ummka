import * as runtime from '../runtime.js';
import { type AddChannelMemberRequest } from '../models/AddChannelMemberRequest.js';
import { type Channel } from '../models/Channel.js';
import { type ChannelJoinRequest } from '../models/ChannelJoinRequest.js';
import { type ChannelMember } from '../models/ChannelMember.js';
import { type ChannelMemberCountByGroup } from '../models/ChannelMemberCountByGroup.js';
import { type ChannelNotifyProps } from '../models/ChannelNotifyProps.js';
import { type ChannelStats } from '../models/ChannelStats.js';
import { type CreateChannelRequest } from '../models/CreateChannelRequest.js';
import { type MarkChannelsReadForUser200Response } from '../models/MarkChannelsReadForUser200Response.js';
import { type OrderedSidebarCategories } from '../models/OrderedSidebarCategories.js';
import { type PatchChannelRequest } from '../models/PatchChannelRequest.js';
import { type PostList } from '../models/PostList.js';
import { type SearchChannelsRequest } from '../models/SearchChannelsRequest.js';
import { type SidebarCategoryWithChannels } from '../models/SidebarCategoryWithChannels.js';
import { type StatusOK } from '../models/StatusOK.js';
import { type SubmitChannelJoinRequestRequest } from '../models/SubmitChannelJoinRequestRequest.js';
import { type SubmitChannelJoinRequestResult } from '../models/SubmitChannelJoinRequestResult.js';
import { type UpdateChannelMemberSchemeRolesRequest } from '../models/UpdateChannelMemberSchemeRolesRequest.js';
import { type UpdateChannelPrivacyRequest } from '../models/UpdateChannelPrivacyRequest.js';
import { type ViewChannel200Response } from '../models/ViewChannel200Response.js';
import { type ViewChannelRequest } from '../models/ViewChannelRequest.js';
export interface AddChannelMemberOperationRequest {
    channelId: string;
    addChannelMemberRequest: AddChannelMemberRequest;
}
export interface AutocompleteChannelsForTeamRequest {
    teamId: string;
    name: string;
}
export interface AutocompleteChannelsForTeamForSearchRequest {
    teamId: string;
    name: string;
}
export interface CreateChannelOperationRequest {
    createChannelRequest: CreateChannelRequest;
}
export interface CreateDirectChannelRequest {
    requestBody: Array<string>;
}
export interface CreateGroupChannelRequest {
    requestBody: Array<string>;
}
export interface CreateSidebarCategoryForTeamForUserRequest {
    teamId: string;
    userId: string;
    sidebarCategoryWithChannels: SidebarCategoryWithChannels;
}
export interface DeleteChannelRequest {
    channelId: string;
}
export interface GetChannelRequest {
    channelId: string;
}
export interface GetChannelByNameForTeamNameRequest {
    teamName: string;
    channelName: string;
    includeDeleted?: boolean;
}
export interface GetChannelMemberRequest {
    channelId: string;
    userId: string;
}
export interface GetChannelMemberCountsByGroupRequest {
    channelId: string;
    includeTimezones?: boolean;
}
export interface GetChannelMembersRequest {
    channelId: string;
    page?: number;
    perPage?: number;
}
export interface GetChannelMembersByIdsRequest {
    channelId: string;
    requestBody: Array<string>;
}
export interface GetChannelMembersForUserRequest {
    userId: string;
    teamId: string;
}
export interface GetChannelMembersTimezonesRequest {
    channelId: string;
}
export interface GetChannelStatsRequest {
    channelId: string;
    excludeFilesCount?: boolean;
}
export interface GetChannelsForTeamForUserRequest {
    userId: string;
    teamId: string;
    includeDeleted?: boolean;
    lastDeleteAt?: number;
}
export interface GetDeletedChannelsForTeamRequest {
    teamId: string;
    page?: number;
    perPage?: number;
}
export interface GetManagedCategoriesRequest {
    teamId: string;
}
export interface GetMyChannelJoinRequestRequest {
    channelId: string;
}
export interface GetPinnedPostsRequest {
    channelId: string;
}
export interface GetPublicChannelsForTeamRequest {
    teamId: string;
    page?: number;
    perPage?: number;
}
export interface GetSidebarCategoriesForTeamForUserRequest {
    teamId: string;
    userId: string;
}
export interface MarkChannelsReadForUserRequest {
    userId: string;
    requestBody: Array<string>;
}
export interface PatchChannelOperationRequest {
    channelId: string;
    patchChannelRequest: PatchChannelRequest;
}
export interface RemoveSidebarCategoryForTeamForUserRequest {
    teamId: string;
    userId: string;
    categoryId: string;
}
export interface RemoveUserFromChannelRequest {
    channelId: string;
    userId: string;
}
export interface RestoreChannelRequest {
    channelId: string;
}
export interface SearchChannelsOperationRequest {
    teamId: string;
    searchChannelsRequest: SearchChannelsRequest;
}
export interface SubmitChannelJoinRequestOperationRequest {
    channelId: string;
    submitChannelJoinRequestRequest: SubmitChannelJoinRequestRequest;
}
export interface UpdateChannelMemberSchemeRolesOperationRequest {
    channelId: string;
    userId: string;
    updateChannelMemberSchemeRolesRequest: UpdateChannelMemberSchemeRolesRequest;
}
export interface UpdateChannelNotifyPropsRequest {
    channelId: string;
    userId: string;
    channelNotifyProps: ChannelNotifyProps;
}
export interface UpdateChannelPrivacyOperationRequest {
    channelId: string;
    updateChannelPrivacyRequest: UpdateChannelPrivacyRequest;
}
export interface UpdateSidebarCategoriesForTeamForUserRequest {
    teamId: string;
    userId: string;
    sidebarCategoryWithChannels: Array<SidebarCategoryWithChannels>;
}
export interface UpdateSidebarCategoryForTeamForUserRequest {
    teamId: string;
    userId: string;
    categoryId: string;
    sidebarCategoryWithChannels: SidebarCategoryWithChannels;
}
export interface UpdateSidebarCategoryOrderForTeamForUserRequest {
    teamId: string;
    userId: string;
    requestBody: Array<string>;
}
export interface ViewChannelOperationRequest {
    userId: string;
    viewChannelRequest: ViewChannelRequest;
}
export interface WithdrawMyChannelJoinRequestRequest {
    channelId: string;
}
export declare class ChannelsApi extends runtime.BaseAPI {
    addChannelMemberRequestOpts(requestParameters: AddChannelMemberOperationRequest): Promise<runtime.RequestOpts>;
    addChannelMemberRaw(requestParameters: AddChannelMemberOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelMember>>;
    addChannelMember(requestParameters: AddChannelMemberOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelMember>;
    autocompleteChannelsForTeamRequestOpts(requestParameters: AutocompleteChannelsForTeamRequest): Promise<runtime.RequestOpts>;
    autocompleteChannelsForTeamRaw(requestParameters: AutocompleteChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    autocompleteChannelsForTeam(requestParameters: AutocompleteChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    autocompleteChannelsForTeamForSearchRequestOpts(requestParameters: AutocompleteChannelsForTeamForSearchRequest): Promise<runtime.RequestOpts>;
    autocompleteChannelsForTeamForSearchRaw(requestParameters: AutocompleteChannelsForTeamForSearchRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    autocompleteChannelsForTeamForSearch(requestParameters: AutocompleteChannelsForTeamForSearchRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    createChannelRequestOpts(requestParameters: CreateChannelOperationRequest): Promise<runtime.RequestOpts>;
    createChannelRaw(requestParameters: CreateChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    createChannel(requestParameters: CreateChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    createDirectChannelRequestOpts(requestParameters: CreateDirectChannelRequest): Promise<runtime.RequestOpts>;
    createDirectChannelRaw(requestParameters: CreateDirectChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    createDirectChannel(requestParameters: CreateDirectChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    createGroupChannelRequestOpts(requestParameters: CreateGroupChannelRequest): Promise<runtime.RequestOpts>;
    createGroupChannelRaw(requestParameters: CreateGroupChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    createGroupChannel(requestParameters: CreateGroupChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    createSidebarCategoryForTeamForUserRequestOpts(requestParameters: CreateSidebarCategoryForTeamForUserRequest): Promise<runtime.RequestOpts>;
    createSidebarCategoryForTeamForUserRaw(requestParameters: CreateSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<SidebarCategoryWithChannels>>;
    createSidebarCategoryForTeamForUser(requestParameters: CreateSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<SidebarCategoryWithChannels>;
    deleteChannelRequestOpts(requestParameters: DeleteChannelRequest): Promise<runtime.RequestOpts>;
    deleteChannelRaw(requestParameters: DeleteChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    deleteChannel(requestParameters: DeleteChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    getChannelRequestOpts(requestParameters: GetChannelRequest): Promise<runtime.RequestOpts>;
    getChannelRaw(requestParameters: GetChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    getChannel(requestParameters: GetChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    getChannelByNameForTeamNameRequestOpts(requestParameters: GetChannelByNameForTeamNameRequest): Promise<runtime.RequestOpts>;
    getChannelByNameForTeamNameRaw(requestParameters: GetChannelByNameForTeamNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    getChannelByNameForTeamName(requestParameters: GetChannelByNameForTeamNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    getChannelMemberRequestOpts(requestParameters: GetChannelMemberRequest): Promise<runtime.RequestOpts>;
    getChannelMemberRaw(requestParameters: GetChannelMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelMember>>;
    getChannelMember(requestParameters: GetChannelMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelMember>;
    getChannelMemberCountsByGroupRequestOpts(requestParameters: GetChannelMemberCountsByGroupRequest): Promise<runtime.RequestOpts>;
    getChannelMemberCountsByGroupRaw(requestParameters: GetChannelMemberCountsByGroupRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<ChannelMemberCountByGroup>>>;
    getChannelMemberCountsByGroup(requestParameters: GetChannelMemberCountsByGroupRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<ChannelMemberCountByGroup>>;
    getChannelMembersRequestOpts(requestParameters: GetChannelMembersRequest): Promise<runtime.RequestOpts>;
    getChannelMembersRaw(requestParameters: GetChannelMembersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<ChannelMember>>>;
    getChannelMembers(requestParameters: GetChannelMembersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<ChannelMember>>;
    getChannelMembersByIdsRequestOpts(requestParameters: GetChannelMembersByIdsRequest): Promise<runtime.RequestOpts>;
    getChannelMembersByIdsRaw(requestParameters: GetChannelMembersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<ChannelMember>>>;
    getChannelMembersByIds(requestParameters: GetChannelMembersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<ChannelMember>>;
    getChannelMembersForUserRequestOpts(requestParameters: GetChannelMembersForUserRequest): Promise<runtime.RequestOpts>;
    getChannelMembersForUserRaw(requestParameters: GetChannelMembersForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<ChannelMember>>>;
    getChannelMembersForUser(requestParameters: GetChannelMembersForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<ChannelMember>>;
    getChannelMembersTimezonesRequestOpts(requestParameters: GetChannelMembersTimezonesRequest): Promise<runtime.RequestOpts>;
    getChannelMembersTimezonesRaw(requestParameters: GetChannelMembersTimezonesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<string> | null>>;
    getChannelMembersTimezones(requestParameters: GetChannelMembersTimezonesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<string> | null>;
    getChannelStatsRequestOpts(requestParameters: GetChannelStatsRequest): Promise<runtime.RequestOpts>;
    getChannelStatsRaw(requestParameters: GetChannelStatsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelStats>>;
    getChannelStats(requestParameters: GetChannelStatsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelStats>;
    getChannelsForTeamForUserRequestOpts(requestParameters: GetChannelsForTeamForUserRequest): Promise<runtime.RequestOpts>;
    getChannelsForTeamForUserRaw(requestParameters: GetChannelsForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    getChannelsForTeamForUser(requestParameters: GetChannelsForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    getDeletedChannelsForTeamRequestOpts(requestParameters: GetDeletedChannelsForTeamRequest): Promise<runtime.RequestOpts>;
    getDeletedChannelsForTeamRaw(requestParameters: GetDeletedChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    getDeletedChannelsForTeam(requestParameters: GetDeletedChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    getManagedCategoriesRequestOpts(requestParameters: GetManagedCategoriesRequest): Promise<runtime.RequestOpts>;
    getManagedCategoriesRaw(requestParameters: GetManagedCategoriesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<{
        [key: string]: string;
    }>>;
    getManagedCategories(requestParameters: GetManagedCategoriesRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<{
        [key: string]: string;
    }>;
    getMyChannelJoinRequestRequestOpts(requestParameters: GetMyChannelJoinRequestRequest): Promise<runtime.RequestOpts>;
    getMyChannelJoinRequestRaw(requestParameters: GetMyChannelJoinRequestRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelJoinRequest>>;
    getMyChannelJoinRequest(requestParameters: GetMyChannelJoinRequestRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelJoinRequest>;
    getPinnedPostsRequestOpts(requestParameters: GetPinnedPostsRequest): Promise<runtime.RequestOpts>;
    getPinnedPostsRaw(requestParameters: GetPinnedPostsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<PostList>>;
    getPinnedPosts(requestParameters: GetPinnedPostsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<PostList>;
    getPublicChannelsForTeamRequestOpts(requestParameters: GetPublicChannelsForTeamRequest): Promise<runtime.RequestOpts>;
    getPublicChannelsForTeamRaw(requestParameters: GetPublicChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    getPublicChannelsForTeam(requestParameters: GetPublicChannelsForTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    getSidebarCategoriesForTeamForUserRequestOpts(requestParameters: GetSidebarCategoriesForTeamForUserRequest): Promise<runtime.RequestOpts>;
    getSidebarCategoriesForTeamForUserRaw(requestParameters: GetSidebarCategoriesForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<OrderedSidebarCategories>>;
    getSidebarCategoriesForTeamForUser(requestParameters: GetSidebarCategoriesForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<OrderedSidebarCategories>;
    markChannelsReadForUserRequestOpts(requestParameters: MarkChannelsReadForUserRequest): Promise<runtime.RequestOpts>;
    markChannelsReadForUserRaw(requestParameters: MarkChannelsReadForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<MarkChannelsReadForUser200Response>>;
    markChannelsReadForUser(requestParameters: MarkChannelsReadForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<MarkChannelsReadForUser200Response>;
    patchChannelRequestOpts(requestParameters: PatchChannelOperationRequest): Promise<runtime.RequestOpts>;
    patchChannelRaw(requestParameters: PatchChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    patchChannel(requestParameters: PatchChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    removeSidebarCategoryForTeamForUserRequestOpts(requestParameters: RemoveSidebarCategoryForTeamForUserRequest): Promise<runtime.RequestOpts>;
    removeSidebarCategoryForTeamForUserRaw(requestParameters: RemoveSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    removeSidebarCategoryForTeamForUser(requestParameters: RemoveSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    removeUserFromChannelRequestOpts(requestParameters: RemoveUserFromChannelRequest): Promise<runtime.RequestOpts>;
    removeUserFromChannelRaw(requestParameters: RemoveUserFromChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    removeUserFromChannel(requestParameters: RemoveUserFromChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    restoreChannelRequestOpts(requestParameters: RestoreChannelRequest): Promise<runtime.RequestOpts>;
    restoreChannelRaw(requestParameters: RestoreChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    restoreChannel(requestParameters: RestoreChannelRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    searchChannelsRequestOpts(requestParameters: SearchChannelsOperationRequest): Promise<runtime.RequestOpts>;
    searchChannelsRaw(requestParameters: SearchChannelsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Channel>>>;
    searchChannels(requestParameters: SearchChannelsOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Channel>>;
    submitChannelJoinRequestRequestOpts(requestParameters: SubmitChannelJoinRequestOperationRequest): Promise<runtime.RequestOpts>;
    submitChannelJoinRequestRaw(requestParameters: SubmitChannelJoinRequestOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<SubmitChannelJoinRequestResult>>;
    submitChannelJoinRequest(requestParameters: SubmitChannelJoinRequestOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<SubmitChannelJoinRequestResult>;
    updateChannelMemberSchemeRolesRequestOpts(requestParameters: UpdateChannelMemberSchemeRolesOperationRequest): Promise<runtime.RequestOpts>;
    updateChannelMemberSchemeRolesRaw(requestParameters: UpdateChannelMemberSchemeRolesOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    updateChannelMemberSchemeRoles(requestParameters: UpdateChannelMemberSchemeRolesOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    updateChannelNotifyPropsRequestOpts(requestParameters: UpdateChannelNotifyPropsRequest): Promise<runtime.RequestOpts>;
    updateChannelNotifyPropsRaw(requestParameters: UpdateChannelNotifyPropsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    updateChannelNotifyProps(requestParameters: UpdateChannelNotifyPropsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    updateChannelPrivacyRequestOpts(requestParameters: UpdateChannelPrivacyOperationRequest): Promise<runtime.RequestOpts>;
    updateChannelPrivacyRaw(requestParameters: UpdateChannelPrivacyOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Channel>>;
    updateChannelPrivacy(requestParameters: UpdateChannelPrivacyOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Channel>;
    updateSidebarCategoriesForTeamForUserRequestOpts(requestParameters: UpdateSidebarCategoriesForTeamForUserRequest): Promise<runtime.RequestOpts>;
    updateSidebarCategoriesForTeamForUserRaw(requestParameters: UpdateSidebarCategoriesForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<SidebarCategoryWithChannels>>>;
    updateSidebarCategoriesForTeamForUser(requestParameters: UpdateSidebarCategoriesForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<SidebarCategoryWithChannels>>;
    updateSidebarCategoryForTeamForUserRequestOpts(requestParameters: UpdateSidebarCategoryForTeamForUserRequest): Promise<runtime.RequestOpts>;
    updateSidebarCategoryForTeamForUserRaw(requestParameters: UpdateSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<SidebarCategoryWithChannels>>;
    updateSidebarCategoryForTeamForUser(requestParameters: UpdateSidebarCategoryForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<SidebarCategoryWithChannels>;
    updateSidebarCategoryOrderForTeamForUserRequestOpts(requestParameters: UpdateSidebarCategoryOrderForTeamForUserRequest): Promise<runtime.RequestOpts>;
    updateSidebarCategoryOrderForTeamForUserRaw(requestParameters: UpdateSidebarCategoryOrderForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<string>>>;
    updateSidebarCategoryOrderForTeamForUser(requestParameters: UpdateSidebarCategoryOrderForTeamForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<string>>;
    viewChannelRequestOpts(requestParameters: ViewChannelOperationRequest): Promise<runtime.RequestOpts>;
    viewChannelRaw(requestParameters: ViewChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ViewChannel200Response>>;
    viewChannel(requestParameters: ViewChannelOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ViewChannel200Response>;
    withdrawMyChannelJoinRequestRequestOpts(requestParameters: WithdrawMyChannelJoinRequestRequest): Promise<runtime.RequestOpts>;
    withdrawMyChannelJoinRequestRaw(requestParameters: WithdrawMyChannelJoinRequestRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<ChannelJoinRequest>>;
    withdrawMyChannelJoinRequest(requestParameters: WithdrawMyChannelJoinRequestRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<ChannelJoinRequest>;
}
