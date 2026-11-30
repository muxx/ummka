use super::*;
use serde_json::{Value, json};

fn publish(
    history: &mut AccountHistory,
    place: &DraftAddress,
    message: &str,
    version: i64,
    file_ids: &[String],
    metadata: Value,
) {
    let load = history.begin_server_draft_load(TEAM).unwrap().unwrap();
    let source = serde_json::from_value::<ServerDraftPublication>(json!({
        "kind": "available", "drafts": [{
            "userId": USER,
            "channelId": place.channel_id,
            "rootId": place.root_id,
            "message": message,
            "createAt": 100,
            "updateAt": version,
            "deleteAt": 0,
            "fileIds": file_ids,
            "metadata": metadata,
            "props": { "saved": [null, 0, false] },
            "priority": place.root_id.is_none().then(|| json!({ "priority": "important", "requestedAck": false })),
        }]
    }))
    .unwrap();
    assert!(
        history
            .publish_server_drafts(load, source, || false)
            .unwrap()
    );
}

impl Fixture {
    async fn change_retained_draft(
        &self,
        revision: Option<&str>,
        selected: &[Uuid],
        change: Value,
    ) -> Result<Value, DraftFilesError> {
        let request = serde_json::from_value(json!({
            "teamId": TEAM,
            "address": { "channelId": self.draft.channel_id, "rootId": self.draft.root_id },
            "expectedLocalRevision": revision,
            "selected": selected,
            "change": change,
        }))
        .unwrap();
        let result =
            change_working_draft(self.view().clone(), self.rid, self.workspace, request).await?;
        Ok(serde_json::to_value(result).unwrap())
    }

    async fn working(&self, addressed: bool) -> Value {
        let address = addressed.then(|| crate::rest_ipc::server_drafts::DraftAddress {
            channel_id: self.draft.channel_id.clone(),
            root_id: self.draft.root_id.clone(),
        });
        serde_json::to_value(
            read_working_drafts(
                self.view().clone(),
                self.rid,
                TEAM.into(),
                address,
                Some(self.workspace),
            )
            .await
            .unwrap(),
        )
        .unwrap()
    }

    async fn adopt_retained(&self) -> Value {
        let shown = self.working(true).await;
        let result = self
            .change_retained_draft(
                shown["draft"]["local"]["revision"].as_str(),
                &self.file_ids(),
                json!({
                    "kind": "adoptServer",
                    "serverVersion": shown["draft"]["serverVersion"],
                }),
            )
            .await
            .unwrap();
        assert_eq!(result["kind"], "adopted");
        result["draft"].clone()
    }
}

#[tokio::test]
async fn retained_removal_consumes_only_the_matching_ready_upload_and_survives_reopen_and_queue() {
    let fixture = Fixture::new().await;
    let mut other = fixture.reopen().await;
    seed_collection(&mut other);
    let unknown = "u".repeat(26);
    let shared = "i".repeat(26);
    let distinct = "j".repeat(26);
    publish(
        &mut other,
        &fixture.draft,
        "Continue this ordinary channel draft",
        100,
        &[unknown.clone(), shared.clone()],
        json!({"files": [{ "id": shared, "name": "accepted.txt", "size": 9 }]}),
    );
    let same_id = fixture.append_ready("i");
    let same_name = fixture.append_ready("j");
    let selected = [same_id, same_name];
    let adopted = fixture.adopt_retained().await;
    assert_eq!(fixture.working(false).await["drafts"][0]["fileCount"], 3);
    let remove = json!({"kind": "removeRetainedFile", "fileId": shared});

    assert_eq!(
        fixture
            .change_retained_draft(adopted["revision"].as_str(), &[same_id], remove.clone())
            .await
            .unwrap(),
        json!({"kind": "conflict"})
    );
    assert_eq!(fixture.file_ids(), selected);
    let updated = fixture
        .change_retained_draft(adopted["revision"].as_str(), &selected, remove.clone())
        .await
        .unwrap();

    assert_eq!(updated["kind"], "updated");
    assert_ne!(updated["draft"]["revision"], adopted["revision"]);
    assert_eq!(updated["draft"]["message"], adopted["message"]);
    let expected = json!({
        "files": [{ "id": unknown, "name": null, "size": null }],
        "props": { "saved": [null, 0, false] },
        "priority": { "priority": "important", "requestedAck": false },
    });
    assert_eq!(updated["draft"]["adopted"], expected);
    assert_eq!(updated["files"][0]["id"], json!(same_name));
    assert_eq!(updated["files"][0]["upload"]["id"], distinct);
    assert_eq!(updated["files"][0]["upload"]["name"], "accepted.txt");
    assert_eq!(fixture.file_ids(), [same_name]);
    assert_eq!(fixture.working(false).await["drafts"][0]["fileCount"], 2);
    drop(other);
    let mut reopened = fixture.reopen().await;
    assert_eq!(
        serde_json::to_value(reopened.read_draft(CHANNEL, None).unwrap()).unwrap(),
        updated["draft"]
    );
    assert_eq!(
        fixture
            .change_retained_draft(updated["draft"]["revision"].as_str(), &[same_name], remove,)
            .await
            .unwrap(),
        json!({"kind": "conflict"})
    );
    assert!(
        reopened
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap()
            .is_empty()
    );
    let StagePost::Created { post, .. } = fixture
        .stage(
            updated["draft"]["revision"].as_str().map(str::to_owned),
            vec![same_name],
        )
        .await
        .unwrap()
    else {
        panic!("expected the edited working copy to stage");
    };
    assert_eq!(post.message, updated["draft"]["message"].as_str().unwrap());
    assert_eq!(
        serde_json::to_value(&post.files).unwrap(),
        json!([
            {"id": unknown, "name": null, "size": null},
            {"id": distinct, "name": "accepted.txt", "size": 9},
        ])
    );
    assert_eq!(
        serde_json::to_value(&post.publication).unwrap(),
        json!({"props": expected["props"], "priority": expected["priority"]})
    );
    assert_eq!(
        fixture
            .reopen()
            .await
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap(),
        [*post]
    );
}

#[tokio::test]
async fn the_last_reply_file_survives_stale_access_and_commit_refusal_then_clears_only_its_copy() {
    let mut fixture = Fixture::new().await;
    fixture.draft = DraftAddress::new(CHANNEL.into(), Some("r".repeat(26))).unwrap();
    let root = fixture.draft.root_id.as_deref();
    let mut other = fixture.reopen().await;
    seed_collection(&mut other);
    let shared = "i".repeat(26);
    publish(
        &mut other,
        &fixture.draft,
        "",
        100,
        std::slice::from_ref(&shared),
        Value::Null,
    );
    let selected = [fixture.append_ready("i")];
    let adopted = fixture.adopt_retained().await;
    let original = adopted["revision"].as_str();
    let DraftSave::Saved(newer) = other
        .save_draft(CHANNEL, root, original, "Changed in another window")
        .unwrap()
    else {
        panic!("expected a concurrent text edit");
    };
    let DraftSave::Saved(newer) = other
        .save_draft(CHANNEL, root, newer.revision.as_deref(), "")
        .unwrap()
    else {
        panic!("expected to clear that text while preserving the ready file");
    };
    let remove = json!({"kind": "removeRetainedFile", "fileId": shared});
    let result = fixture
        .change_retained_draft(original, &selected, remove.clone())
        .await
        .unwrap();
    assert_eq!(result, json!({"kind": "conflict"}));
    assert_eq!(other.read_draft(CHANNEL, root).unwrap(), newer);
    assert_eq!(fixture.file_ids(), selected);

    other
        .write(|tx| {
            tx.execute(
                "UPDATE sidebar_team SET published=0 WHERE team_id=?1",
                [TEAM],
            )?;
            Ok(())
        })
        .unwrap();
    let attempt = async || {
        fixture
            .change_retained_draft(newer.revision.as_deref(), &selected, remove.clone())
            .await
    };
    assert_eq!(attempt().await.unwrap(), json!({"kind": "conflict"}));
    assert_eq!(other.read_draft(CHANNEL, root).unwrap(), newer);
    assert_eq!(fixture.file_ids(), selected);

    other.write(|tx| {
        tx.execute("UPDATE sidebar_team SET published=1 WHERE team_id=?1", [TEAM])?;
        tx.execute_batch(
            "CREATE TABLE fixture_parent(id INTEGER PRIMARY KEY);
             CREATE TABLE fixture_refusal(parent INTEGER REFERENCES fixture_parent(id) DEFERRABLE INITIALLY DEFERRED);
             CREATE TRIGGER fail_fixture_commit AFTER UPDATE ON composer_draft BEGIN
                 INSERT INTO fixture_refusal VALUES (1);
             END;",
        )
    }).unwrap();
    assert_eq!(attempt().await, Err(DraftFilesError::HistoryUnavailable));
    assert_eq!(other.read_draft(CHANNEL, root).unwrap(), newer);
    assert_eq!(fixture.file_ids(), selected);
    other.write(|tx| {
        let rows: i64 = tx.query_row("SELECT count(*) FROM fixture_refusal", [], |row| row.get(0))?;
        assert_eq!(rows, 0);
        tx.execute_batch("DROP TRIGGER fail_fixture_commit; DROP TABLE fixture_refusal; DROP TABLE fixture_parent;")
    }).unwrap();

    let cleared = attempt().await.unwrap();
    assert_eq!(cleared["kind"], "updated");
    assert_ne!(
        cleared["draft"]["revision"],
        newer.revision.as_deref().unwrap()
    );
    assert_eq!(cleared["draft"]["message"], "");
    assert!(cleared["draft"].get("adopted").is_none());
    assert_eq!(cleared["files"], json!([]));
    assert_eq!(fixture.working(false).await["drafts"], json!([]));
    assert!(fixture.working(true).await["draft"]["serverDraft"].is_null());
    assert!(
        fixture
            .reopen()
            .await
            .pending_posts(CHANNEL, root, 0, 10)
            .unwrap()
            .is_empty()
    );

    publish(
        &mut other,
        &fixture.draft,
        "Independent newer server reply",
        200,
        &["b".repeat(26)],
        Value::Null,
    );
    let list = fixture.working(false).await;
    assert_eq!(list["drafts"][0]["origin"], "empty");
    assert_eq!(list["drafts"][0]["fileCount"], 0);
    assert_eq!(
        list["drafts"][0]["serverAlternative"]["message"],
        "Independent newer server reply"
    );
    assert_eq!(list["drafts"][0]["serverAlternative"]["fileCount"], 1);
    assert_eq!(
        fixture.working(true).await["draft"]["local"],
        cleared["draft"]
    );
}
