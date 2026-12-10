use crate::app_error;
use crate::rest::{ErrorBodyPolicy, TransportError};
use crate::sessions::{AccountSession, SessionToken, is_credential_header};
use reqwest::{Response, StatusCode};
use serde::Serialize;
use std::sync::Arc;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResponseHead {
    status: u16,
    headers: Vec<(String, String)>,
    pub(super) has_body: bool,
}

pub(super) enum ResponseBody {
    Wire(Response),
    AccountError {
        response: Response,
        account: Arc<AccountSession>,
        policy: ErrorBodyPolicy,
    },
    End,
}

pub(super) fn split(
    response: Response,
    auth: Option<(&Arc<AccountSession>, &SessionToken)>,
    policy: ErrorBodyPolicy,
) -> (ResponseHead, ResponseBody) {
    let status = response.status();
    let account_error = auth.is_some() && (status.is_client_error() || status.is_server_error());
    let mut headers = Vec::new();
    for (name, value) in response.headers() {
        let name = name.as_str();
        if is_credential_header(name)
            || auth.is_some_and(|(_, token)| token.appears_in(value.as_bytes()))
        {
            continue;
        }
        let retention_marker = app_error::retention_marker(status, name, value.as_bytes());
        if account_error
            && !retention_marker
            && !matches!(
                name,
                "www-authenticate"
                    | "retry-after"
                    | "x-request-id"
                    | "x-ratelimit-limit"
                    | "x-ratelimit-remaining"
                    | "x-ratelimit-reset"
            )
        {
            continue;
        }
        headers.push((
            name.to_owned(),
            value.as_bytes().iter().copied().map(char::from).collect(),
        ));
    }
    let body = match auth {
        Some((account, _)) if account_error => {
            headers.push(("content-type".into(), "application/json".into()));
            ResponseBody::AccountError {
                response,
                account: account.clone(),
                policy,
            }
        }
        _ => ResponseBody::Wire(response),
    };
    let head = ResponseHead {
        status: status.as_u16(),
        headers,
        has_body: !matches!(
            status,
            StatusCode::NO_CONTENT | StatusCode::RESET_CONTENT | StatusCode::NOT_MODIFIED
        ),
    };
    (head, body)
}

impl ResponseBody {
    pub(super) async fn next(&mut self) -> Result<Vec<u8>, TransportError> {
        match self {
            Self::Wire(response) => loop {
                match response
                    .chunk()
                    .await
                    .map_err(|_| TransportError::Network)?
                {
                    Some(bytes) if bytes.is_empty() => continue,
                    Some(bytes) => return Ok(bytes.to_vec()),
                    None => return Ok(Vec::new()),
                }
            },
            Self::AccountError {
                response,
                account,
                policy,
            } => {
                let preserve_empty = *policy == ErrorBodyPolicy::PreserveEmptyNotFound
                    && response.status() == StatusCode::NOT_FOUND;
                let require_matching_status = *policy == ErrorBodyPolicy::ConfirmMutationRefusal;
                let (public, empty) = account
                    .dispatch(|token| async move {
                        Ok(
                            app_error::read_with_presence(response, require_matching_status, |b| {
                                token.appears_in(b)
                            })
                            .await,
                        )
                    })
                    .await?;
                *self = Self::End;
                if preserve_empty && empty {
                    return Ok(Vec::new());
                }
                Ok(serde_json::to_vec(&public)
                    .expect("public strings and HTTP status serialize as JSON"))
            }
            Self::End => Ok(Vec::new()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn status_mutations_preserve_only_confirmed_refusal_ids() {
        let sessions = crate::sessions::AccountSessions::default();
        let base = "https://chat.example.test";
        let user = "u".repeat(26);
        sessions
            .activate(base, &user, "synthetic-account")
            .await
            .unwrap();
        let account = sessions.restore(base, &user).await.unwrap();
        let token = SessionToken::new("synthetic-account").unwrap();
        for (code, mime, confirmed) in [
            (None, "application/json", false),
            (Some(504), "application/json", false),
            (Some(408), "text/plain", false),
            (Some(408), "application/json; charset=utf-8", true),
        ] {
            let mut document = serde_json::json!({"id":"api.status.refused"});
            if let Some(code) = code {
                document["status_code"] = code.into();
            }
            let response = Response::from(
                tauri::http::Response::builder()
                    .status(408)
                    .header("content-type", mime)
                    .body(document.to_string())
                    .unwrap(),
            );
            let (_, mut body) = split(
                response,
                Some((&account, &token)),
                ErrorBodyPolicy::ConfirmMutationRefusal,
            );
            let projected: serde_json::Value =
                serde_json::from_slice(&body.next().await.unwrap()).unwrap();
            assert_eq!(projected["status_code"], 408);
            assert_eq!(projected.get("id").is_some(), confirmed);
        }
    }

    #[tokio::test]
    async fn signed_mutations_and_membership_reads_project_only_confirmed_errors() {
        let sessions = crate::sessions::AccountSessions::default();
        let base = "https://chat.example.test/team";
        let user = "u".repeat(26);
        let channel = "c".repeat(26);
        sessions
            .activate(base, &user, "synthetic-account")
            .await
            .unwrap();
        let account = sessions.restore(base, &user).await.unwrap();
        let token = SessionToken::new("synthetic-account").unwrap();
        let connection = crate::rest::RestConnection::new(base).unwrap();
        let members = format!("{base}/api/v4/channels/{channel}/members");
        let member = format!("{members}/{user}");
        let team = "t".repeat(26);
        let team_member = format!("{base}/api/v4/teams/{team}/members/{user}");
        let team_profile = format!("{base}/api/v4/teams/{team}/patch");
        for (method, url, json, status, id) in [
            (
                reqwest::Method::GET,
                member.clone(),
                None,
                404,
                "app.channel.get_member.missing.app_error",
            ),
            (
                reqwest::Method::POST,
                members,
                Some(serde_json::json!({"user_id": user})),
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::DELETE,
                member.clone(),
                None,
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::PUT,
                format!("{member}/schemeRoles"),
                Some(serde_json::json!({"scheme_user": true, "scheme_admin": false})),
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::GET,
                team_member.clone(),
                None,
                404,
                "app.team.get_member.missing.app_error",
            ),
            (
                reqwest::Method::DELETE,
                team_member.clone(),
                None,
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::PUT,
                format!("{team_member}/schemeRoles"),
                Some(serde_json::json!({"scheme_user": true, "scheme_admin": false})),
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::PUT,
                team_profile.clone(),
                Some(serde_json::json!({"display_name": "New name"})),
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::PUT,
                team_profile,
                Some(serde_json::json!({"description": ""})),
                408,
                "api.context.request_timeout.app_error",
            ),
            (
                reqwest::Method::DELETE,
                format!("{base}/api/v4/teams/{team}/image"),
                None,
                403,
                "api.context.permissions.app_error",
            ),
            (
                reqwest::Method::POST,
                format!("{base}/api/v4/teams/{team}/regenerate_invite_id"),
                None,
                403,
                "api.context.permissions.app_error",
            ),
        ] {
            let mut request = reqwest::Request::new(method, reqwest::Url::parse(&url).unwrap());
            if let Some(json) = json {
                request.headers_mut().insert(
                    reqwest::header::CONTENT_TYPE,
                    "application/json".parse().unwrap(),
                );
                *request.body_mut() = Some(json.to_string().into());
            }
            let policy = connection.check_request(&request).unwrap();
            for (code, expected) in [(None, false), (Some(400), false), (Some(status), true)] {
                let mut upstream = serde_json::json!({"id": id});
                if let Some(code) = code {
                    upstream["status_code"] = code.into();
                }
                let response = Response::from(
                    tauri::http::Response::builder()
                        .status(status)
                        .header("Content-Type", "application/json")
                        .body(upstream.to_string())
                        .unwrap(),
                );
                let (head, mut body) = split(response, Some((&account, &token)), policy);
                let projected: serde_json::Value =
                    serde_json::from_slice(&body.next().await.unwrap()).unwrap();
                assert_eq!(head.status, status);
                assert_eq!(projected["status_code"], status);
                assert_eq!(projected["id"].as_str(), expected.then_some(id), "{url}");
            }
        }
    }

    #[tokio::test]
    async fn forwards_only_the_exact_retention_marker_on_a_signed_forbidden_response() {
        let sessions = crate::sessions::AccountSessions::default();
        let base = "https://chat.example.test";
        let user = "u".repeat(26);
        sessions
            .activate(base, &user, "synthetic-account")
            .await
            .unwrap();
        let account = sessions.restore(base, &user).await.unwrap();
        let token = SessionToken::new("synthetic-account").unwrap();
        for name in [
            "first-inaccessible-post-time",
            "first-inaccessible-file-time",
        ] {
            for (status, value, visible) in [
                (403, "1", true),
                (401, "1", false),
                (403, "0", false),
                (403, "synthetic-account", false),
            ] {
                let response = tauri::http::Response::builder()
                    .status(status)
                    .header(name, value)
                    .body(Vec::<u8>::new())
                    .unwrap();
                let (head, _) = split(
                    Response::from(response),
                    Some((&account, &token)),
                    ErrorBodyPolicy::PublicError,
                );
                let marker = head.headers.iter().find(|(key, _)| key == name);
                assert_eq!(
                    marker.map(|(_, value)| value.as_str()),
                    visible.then_some("1")
                );
            }
        }
    }

    #[tokio::test]
    async fn signed_profile_conflict_keeps_the_mattermost_error_identifier() {
        use serde_json::json;

        let sessions = crate::sessions::AccountSessions::default();
        let base = "https://chat.example.test";
        let user = "u".repeat(26);
        let credential = "synthetic-account";
        sessions.activate(base, &user, credential).await.unwrap();
        let account = sessions.restore(base, &user).await.unwrap();
        let token = SessionToken::new(credential).unwrap();
        for id in [
            "api.user.patch_user.login_provider_attribute_set.app_error",
            "api.user.patch_user.profile_field_locked.app_error",
        ] {
            let upstream = json!({"id": id, "status_code": 409, "message": credential});
            let response = tauri::http::Response::builder()
                .status(409)
                .body(serde_json::to_vec(&upstream).unwrap())
                .unwrap();
            let (head, mut body) = split(
                Response::from(response),
                Some((&account, &token)),
                ErrorBodyPolicy::PublicError,
            );
            assert_eq!(head.status, 409);
            let public: serde_json::Value =
                serde_json::from_slice(&body.next().await.unwrap()).unwrap();
            assert_eq!(public, json!({"status_code": 409, "id": id}));
            assert!(body.next().await.unwrap().is_empty());
        }
    }

    #[test]
    fn ipc_response_hides_all_values_of_session_headers() {
        let mut response = tauri::http::Response::builder()
            .status(401)
            .header("X-Request-Id", "request-1")
            .header("WWW-Authenticate", "Bearer");
        for name in [
            "Cookie",
            "Cookie2",
            "SeT-CoOkIe",
            "Set-Cookie2",
            "ToKeN",
            "Authorization",
            "Proxy-Authorization",
            "X-Cloud-Token",
            "X-RemoteCluster-Token",
        ] {
            response = response
                .header(name, "private-one")
                .header(name, "private-two");
        }
        let response = Response::from(response.body(Vec::<u8>::new()).unwrap());
        let head =
            serde_json::to_value(split(response, None, ErrorBodyPolicy::PublicError).0).unwrap();
        let headers = head["headers"].as_array().unwrap();
        assert_eq!(headers.len(), 2);
        assert!(headers.contains(&serde_json::json!(["x-request-id", "request-1"])));
        assert!(headers.contains(&serde_json::json!(["www-authenticate", "Bearer"])));
        assert_eq!(head["status"], 401);
        assert_eq!(head["hasBody"], true);
    }
}
