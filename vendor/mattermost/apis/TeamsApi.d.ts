import * as runtime from '../runtime.js';
import { type AddTeamMemberRequest } from '../models/AddTeamMemberRequest.js';
import { type EmailInviteWithError } from '../models/EmailInviteWithError.js';
import { type InviteGuestsToTeamRequest } from '../models/InviteGuestsToTeamRequest.js';
import { type InviteUsersToTeamRequest } from '../models/InviteUsersToTeamRequest.js';
import { type PatchTeamRequest } from '../models/PatchTeamRequest.js';
import { type StatusOK } from '../models/StatusOK.js';
import { type Team } from '../models/Team.js';
import { type TeamMember } from '../models/TeamMember.js';
import { type TeamMemberWithError } from '../models/TeamMemberWithError.js';
import { type UpdateTeamMemberSchemeRolesRequest } from '../models/UpdateTeamMemberSchemeRolesRequest.js';
export interface AddTeamMemberOperationRequest {
    teamId: string;
    addTeamMemberRequest: AddTeamMemberRequest;
}
export interface AddTeamMembersRequest {
    teamId: string;
    graceful: true;
    addTeamMemberRequest: Array<AddTeamMemberRequest>;
}
export interface GetTeamRequest {
    teamId: string;
}
export interface GetTeamByNameRequest {
    name: string;
}
export interface GetTeamIconRequest {
    teamId: string;
    u?: number;
}
export interface GetTeamMemberRequest {
    teamId: string;
    userId: string;
}
export interface GetTeamMembersByIdsRequest {
    teamId: string;
    requestBody: Array<string>;
}
export interface GetTeamMembersForUserRequest {
    userId: string;
}
export interface GetTeamsForUserRequest {
    userId: string;
}
export interface InviteGuestsToTeamOperationRequest {
    teamId: string;
    graceful: true;
    inviteGuestsToTeamRequest: InviteGuestsToTeamRequest;
}
export interface InviteUsersToTeamOperationRequest {
    teamId: string;
    graceful: true;
    inviteUsersToTeamRequest: InviteUsersToTeamRequest;
}
export interface PatchTeamOperationRequest {
    teamId: string;
    patchTeamRequest: PatchTeamRequest;
}
export interface RegenerateTeamInviteIdRequest {
    teamId: string;
}
export interface RemoveTeamIconRequest {
    teamId: string;
}
export interface RemoveTeamMemberRequest {
    teamId: string;
    userId: string;
}
export interface SetTeamIconRequest {
    teamId: string;
    image: Blob;
}
export interface UpdateTeamMemberSchemeRolesOperationRequest {
    teamId: string;
    userId: string;
    updateTeamMemberSchemeRolesRequest: UpdateTeamMemberSchemeRolesRequest;
}
export declare class TeamsApi extends runtime.BaseAPI {
    addTeamMemberRequestOpts(requestParameters: AddTeamMemberOperationRequest): Promise<runtime.RequestOpts>;
    addTeamMemberRaw(requestParameters: AddTeamMemberOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<TeamMember>>;
    addTeamMember(requestParameters: AddTeamMemberOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<TeamMember>;
    addTeamMembersRequestOpts(requestParameters: AddTeamMembersRequest): Promise<runtime.RequestOpts>;
    addTeamMembersRaw(requestParameters: AddTeamMembersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<TeamMemberWithError>>>;
    addTeamMembers(requestParameters: AddTeamMembersRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<TeamMemberWithError>>;
    getTeamRequestOpts(requestParameters: GetTeamRequest): Promise<runtime.RequestOpts>;
    getTeamRaw(requestParameters: GetTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Team>>;
    getTeam(requestParameters: GetTeamRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Team>;
    getTeamByNameRequestOpts(requestParameters: GetTeamByNameRequest): Promise<runtime.RequestOpts>;
    getTeamByNameRaw(requestParameters: GetTeamByNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Team>>;
    getTeamByName(requestParameters: GetTeamByNameRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Team>;
    getTeamIconRequestOpts(requestParameters: GetTeamIconRequest): Promise<runtime.RequestOpts>;
    getTeamIconRaw(requestParameters: GetTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<runtime.HttpFile>>;
    getTeamIcon(requestParameters: GetTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.HttpFile>;
    getTeamMemberRequestOpts(requestParameters: GetTeamMemberRequest): Promise<runtime.RequestOpts>;
    getTeamMemberRaw(requestParameters: GetTeamMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<TeamMember>>;
    getTeamMember(requestParameters: GetTeamMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<TeamMember>;
    getTeamMembersByIdsRequestOpts(requestParameters: GetTeamMembersByIdsRequest): Promise<runtime.RequestOpts>;
    getTeamMembersByIdsRaw(requestParameters: GetTeamMembersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<TeamMember>>>;
    getTeamMembersByIds(requestParameters: GetTeamMembersByIdsRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<TeamMember>>;
    getTeamMembersForUserRequestOpts(requestParameters: GetTeamMembersForUserRequest): Promise<runtime.RequestOpts>;
    getTeamMembersForUserRaw(requestParameters: GetTeamMembersForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<TeamMember>>>;
    getTeamMembersForUser(requestParameters: GetTeamMembersForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<TeamMember>>;
    getTeamsForUserRequestOpts(requestParameters: GetTeamsForUserRequest): Promise<runtime.RequestOpts>;
    getTeamsForUserRaw(requestParameters: GetTeamsForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<Team>>>;
    getTeamsForUser(requestParameters: GetTeamsForUserRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<Team>>;
    inviteGuestsToTeamRequestOpts(requestParameters: InviteGuestsToTeamOperationRequest): Promise<runtime.RequestOpts>;
    inviteGuestsToTeamRaw(requestParameters: InviteGuestsToTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<EmailInviteWithError>>>;
    inviteGuestsToTeam(requestParameters: InviteGuestsToTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<EmailInviteWithError>>;
    inviteUsersToTeamRequestOpts(requestParameters: InviteUsersToTeamOperationRequest): Promise<runtime.RequestOpts>;
    inviteUsersToTeamRaw(requestParameters: InviteUsersToTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Array<EmailInviteWithError>>>;
    inviteUsersToTeam(requestParameters: InviteUsersToTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Array<EmailInviteWithError>>;
    patchTeamRequestOpts(requestParameters: PatchTeamOperationRequest): Promise<runtime.RequestOpts>;
    patchTeamRaw(requestParameters: PatchTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Team>>;
    patchTeam(requestParameters: PatchTeamOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Team>;
    regenerateTeamInviteIdRequestOpts(requestParameters: RegenerateTeamInviteIdRequest): Promise<runtime.RequestOpts>;
    regenerateTeamInviteIdRaw(requestParameters: RegenerateTeamInviteIdRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<Team>>;
    regenerateTeamInviteId(requestParameters: RegenerateTeamInviteIdRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<Team>;
    removeTeamIconRequestOpts(requestParameters: RemoveTeamIconRequest): Promise<runtime.RequestOpts>;
    removeTeamIconRaw(requestParameters: RemoveTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    removeTeamIcon(requestParameters: RemoveTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    removeTeamMemberRequestOpts(requestParameters: RemoveTeamMemberRequest): Promise<runtime.RequestOpts>;
    removeTeamMemberRaw(requestParameters: RemoveTeamMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    removeTeamMember(requestParameters: RemoveTeamMemberRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    setTeamIconRequestOpts(requestParameters: SetTeamIconRequest): Promise<runtime.RequestOpts>;
    setTeamIconRaw(requestParameters: SetTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    setTeamIcon(requestParameters: SetTeamIconRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
    updateTeamMemberSchemeRolesRequestOpts(requestParameters: UpdateTeamMemberSchemeRolesOperationRequest): Promise<runtime.RequestOpts>;
    updateTeamMemberSchemeRolesRaw(requestParameters: UpdateTeamMemberSchemeRolesOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<runtime.ApiResponse<StatusOK>>;
    updateTeamMemberSchemeRoles(requestParameters: UpdateTeamMemberSchemeRolesOperationRequest, initOverrides?: RequestInit | runtime.InitOverrideFunction): Promise<StatusOK>;
}
