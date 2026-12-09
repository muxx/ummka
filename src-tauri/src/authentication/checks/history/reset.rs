//! Exercise the real keychain, the native browser grant and the HTTP identity/revocation routes.
use super::*;
use crate::authentication::{
    browser::{BrowserProvider, BrowserSignIn},
    history_reset::{Failure, PendingReset, ResetError, Resolution},
};
use crate::history::originals::OriginalStart;
use std::os::unix::fs::MetadataExt;
use std::sync::Arc;

async fn browser(
    client: &NativeAuthentication,
    sessions: &AccountSessions,
    name: &str,
) -> Arc<PendingReset> {
    let callback = format!(
        "io.github.muxx.ummka.auth://callback?MMAUTHTOKEN=fixture-grant-reset-{name}&MMCSRF=fixture-csrf"
    );
    let Err(SignInError::ResetRequired(pending)) =
        BrowserSignIn::new(client.clone(), BrowserProvider::GitLab)
            .complete(sessions, callback)
            .await
    else {
        panic!("expected confirmation for {name}");
    };
    pending
}

pub(super) async fn seed(
    client: &NativeAuthentication,
    root: &Path,
) -> Result<(crate::history::AccountHistory, std::fs::File), Box<dyn std::error::Error + Send + Sync>>
{
    let accounts = sessions(root);
    accounts
        .activate(&client.base, USER, "former-login")
        .await?;
    let old = open(client, &accounts, USER).await?;
    let mut history = old.open_history(&accounts).await?;
    history.save_draft(USER, None, None, "only on this computer")?;
    let OriginalStart::Write(attempt, file) = history.start_original(USER)? else {
        return Err("fixture attachment was already cached".into());
    };
    drop(file);
    let original = history.publish_original(attempt, || Ok(()))?;
    let keychain = security_framework::os::macos::keychain::SecKeychain::open(
        root.join("history.keychain-db"),
    )?;
    let service = format!(
        "io.github.muxx.ummka.history-test.mattermost.sessions:{}",
        client.base
    );
    keychain.find_generic_password(&service, USER)?.1.delete();
    Ok((history, original))
}

// Expire the issued session while its confirmed reset is queued at the actual profile writer.
async fn expire_at_writer(
    client: &NativeAuthentication,
    root: &Path,
    base: &str,
    pending: Arc<PendingReset>,
) -> Result<Result<Resolution, ResetError>, Box<dyn std::error::Error + Send + Sync>> {
    let path = root.join("history.keychain-db");
    let writer = std::fs::File::open(path.with_extension("writers.lock"))?;
    writer.lock()?;
    let opened = Arc::new(tokio::sync::Notify::new());
    let signal = opened.clone();
    let accounts = AccountSessions::with_store(move || {
        let store = crate::credentials::macos::MacCredentialStore::at_keychain(
            &path,
            "io.github.muxx.ummka.history-test",
        )?;
        signal.notify_one();
        Ok(Box::new(store))
    });
    let confirmation = tokio::spawn(async move { pending.resolve(&accounts, true).await });
    tokio::time::timeout(std::time::Duration::from_secs(8), opened.notified()).await?;
    let request = reqwest::Request::new(
        reqwest::Method::GET,
        format!("{base}/auth-check/expire-waiting-reset").parse()?,
    );
    assert!(client.http.send(request).await?.status().is_success());
    drop(writer);
    Ok(confirmation.await?)
}

pub(super) async fn check(client: &NativeAuthentication, base: &str, root: &Path) -> CheckResult {
    let (mut history, original) = seed(client, root).await?;
    let accounts = sessions(root);
    let cancelled = browser(client, &accounts, "cancel").await;
    assert_eq!(
        cancelled.resolve(&accounts, false).await,
        Ok(Resolution::Cancelled)
    );
    for (name, reason) in [
        ("reset-locked", Failure::Keyring),
        ("reset-expired", Failure::Verify),
    ] {
        let Err(SignInError::ResetRequired(attempt)) = client.sign_in(&accounts, input(name)).await
        else {
            return Err("missing native confirmation".into());
        };
        let result = if name == "reset-expired" {
            expire_at_writer(client, root, base, attempt).await?
        } else {
            let accounts = accounts.clone();
            let confirmation = tokio::spawn(async move { attempt.resolve(&accounts, true).await });
            sign_out::control(client, base, "lock-during-verification", "received").await?;
            refuse_write(root, true)?;
            sign_out::control(client, base, "lock-during-verification", "release").await?;
            let result = confirmation.await?;
            refuse_write(root, false)?;
            result
        };
        assert_eq!(
            result,
            Err(ResetError::Failed {
                reason,
                revocation_confirmed: true
            })
        );
        assert_eq!(
            history.read_draft(USER, None)?.message,
            "only on this computer"
        );
        assert_eq!(original.metadata()?.nlink(), 1);
    }
    let Err(SignInError::ResetRequired(expired)) = client
        .sign_in(&accounts, input("reset-stale-expired"))
        .await
    else {
        return Err("expired competing login did not reach confirmation".into());
    };
    let stale = browser(client, &accounts, "stale").await;
    let unconfirmed = browser(client, &accounts, "stale-unconfirmed").await;
    let current = browser(client, &accounts, "confirm").await;
    assert_eq!(
        current.resolve(&accounts, true).await,
        Ok(Resolution::SignedIn {
            user_id: USER.into()
        })
    );
    assert_eq!(
        current.resolve(&accounts, true).await,
        Err(ResetError::Unknown)
    );
    assert_eq!(original.metadata()?.nlink(), 0);
    assert_eq!(
        history.read_draft(USER, None),
        Err(HistoryError::StaleOwner)
    );
    let restarted = sessions(root);
    let active = open(client, &restarted, USER).await?;
    let mut fresh = active.open_history(&restarted).await?;
    assert!(fresh.read_draft(USER, None)?.message.is_empty());
    assert!(!fresh.has_cached_original(USER)?);
    fresh.save_draft(USER, None, None, "new login")?;
    assert_eq!(
        stale.resolve(&accounts, true).await,
        Ok(Resolution::Superseded {
            user_id: Some(USER.into()),
            username: Some("renamed".into()),
            revocation_confirmed: true
        })
    );
    assert_eq!(
        unconfirmed.resolve(&accounts, true).await,
        Ok(Resolution::Superseded {
            user_id: Some(USER.into()),
            username: None,
            revocation_confirmed: false
        })
    );
    assert_eq!(
        expired.resolve(&accounts, true).await,
        Err(ResetError::Failed {
            reason: Failure::Verify,
            revocation_confirmed: true
        })
    );
    assert_eq!(fresh.read_draft(USER, None)?.message, "new login");
    assert_eq!(
        active.sign_out_on_device(&restarted).await?,
        Removal::Removed
    );
    Ok(())
}
