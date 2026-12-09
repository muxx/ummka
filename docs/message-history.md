# Message history

Ummka saves messages it has fetched from Mattermost. A post body answers “what does this message contain?” A history window answers “which messages did the server return together, and where can reading continue?” The same reply can appear in a flat channel timeline and in its thread. Both views read the same stored body.

## What lives where

| Data | Owner | Lifetime |
| --- | --- | --- |
| Published posts and their metadata | SQLite, keyed by Mattermost post ID within the history owner. A reply records its channel and root ID. | Across visits and process restarts, subject to ownership, access and deletion. |
| Channel order and continuation | Channel history windows, including the collapsed-threads mode. | Across restarts. A focused read can establish a window separate from the latest page. |
| Thread order and continuation | Thread windows, scoped to channel, root and request mode. Members reference the shared post bodies. | Across restarts once a signed thread page has committed. |
| Open discussion | The active reply reader owns rendered rows, outstanding requests, current edges and signed observations for read receipts. | One visit. |
| Reading place | The workspace inbox owns the anchor ID, neighboring IDs, pixel offset, end position and focus. | Within the current connection, team and mode. |
| Draft and read mark | The draft store owns unsent text. Mattermost owns the user's read mark. | Independent of the reader's scroll position. |

The Rust host opens an installation-specific SQLite file and binds access to the current account owner. A Tauri resource ID (RID) identifies an open account connection. The native operation checks the owner before serving data. Opening another connection for the same owner can reuse committed history. [Account history](../src-tauri/src/history.rs) · [Native history commands](../src-tauri/src/rest_ipc/history.rs)

## Reading a conversation

The channel reader asks SQLite for the latest window, an unread boundary, or the area around a specific post. It can paint available rows while refreshing. A focused channel link resolves its destination and reads the saved window around the target. For a missing window it requests the relevant server page and reads the committed rows. [Channel reader](../src/channels/timeline-reader.ts) · [Focused channel navigation](../src/channels/prepare-focused-conversation.ts)

Selecting a row in **Threads** starts a local thread read and a server check of the destination. An explicit reply target takes precedence over the saved reading place. Otherwise the reader uses the place, the known unread boundary, or the latest page. When the root is visible, the reader saves the scroll offset within it and the first reply in the displayed window. A refresh or its retry keeps the reading position even when the unread boundary is outside that window. The inbox can show a saved root and replies while Mattermost is still checking the destination. A read receipt requires the current visit and the existing foreground and visibility checks. [Inbox selection](../src/channels/use-workspace-thread-inbox.ts) · [Local selection](../src/channels/read-saved-thread.ts) · [Thread pane](../src/channels/ThreadPane.tsx)

| SQLite result | Meaning |
| --- | --- |
| `ready` | A visible root and a bounded, ordered slice of a confirmed window. A saved empty thread has zero replies and two confirmed ends. |
| `missing` | The requested position has no confirmed local window. The signed server request can establish it. |
| `unavailable` | The host returns a reason and no bodies. A confirmed root deletion lets an already open editor keep its own text for copying. The Threads list can retain a deletion observed in this session. Reopening its row requires fresh channel access and the stored deletion reason. A new session has no retained row. A subsequent access refusal closes the editor. |

Opening a link to a reply in a joined channel saves the signed reply body. The next thread page can include that reply at its edge even when Mattermost excludes the request cursor from the response. Only the signed page establishes the local window.

A refusal for one reply ends paging at that reply. The pane keeps the permitted side of the window and the draft. An empty forward page refreshes the latest saved window even if its former cursor has since been deleted.

The native thread query accepts 1–120 replies. It selects a window, pages its member index in `(create_at, post_id)` order, and hydrates the selected IDs in one SQLite snapshot. A local continuation can be read from disk. A server cursor or timestamp marks where another REST request is needed. A response about one interval gives no evidence about messages across a gap. [Thread query](../src-tauri/src/history/thread_windows/read.rs) · [TypeScript contract](../src/mattermost/local-history.ts)

## Writing and invalidating history

1. The account connection reserves a native observation before dispatching a request. The server may finish requests in a different order.
2. The transport validates the page and passes its direction, cursor or time boundary, continuation and visible posts to the host. A SQLite transaction writes accepted body versions and the evidence for their order.
3. Pages can join when the server confirms overlap or an exact continuation. A newer page can withdraw an earlier claim about the end. The thread reader keeps gaps explicit and rereads committed bodies before displaying the refresh.
4. A confirmed deletion, destination refusal, channel departure or history cutoff changes what subsequent reads may expose. An earlier response cannot grant a newer observation's revoked access. The active pane receives committed changes and removes affected content.

A WebSocket event can announce a reply or change a known body. A single event does not establish a page of consecutive replies. A followed-thread list supplies a root preview and unread counts. Receiving the preview does not populate that thread's reply window. Databases upgraded from an earlier format can contain individual replies before any window has been established. [REST and native bridge](../src/mattermost/native-rest.ts) · [Post writes](../src-tauri/src/history/posts.rs) · [Thread window writes](../src-tauri/src/history/thread_windows.rs) · [Body access](../src-tauri/src/history/read_access.rs)

## What happens before a visit

The account observer starts synchronization when the account can make network requests. Desktop observers remain active with the window hidden. Mobile observers resume when the app returns to the foreground. Signed REST reads can prepare history before the WebSocket connects. It reads joined teams and their channel memberships, then pages through each team's followed discussions in collapsed-threads mode. A joined channel starts with its latest 60 posts. Each followed thread starts at the most recent signed window and works back to the earliest accessible reply. Selecting any other thread also starts this work. Sixty is the size of one network page. An open thread can require several pages without any scrolling.

Background channel and thread page requests share one slot per account. The fill worker rotates between threads after every page. A visit can promote its thread for the next turn. When the pane and worker need the same page, they share the signed request. A transient failure schedules another attempt from the saved progress. The scheduler honors a server rate limit across threads. Closing the pane releases its interest while the account can continue. Unfollowing stops a fill started solely by the subscription. A fill requested by a visit can finish while access still holds. Confirmed channel departure stops both kinds of work for that channel. SQLite commits each page separately, so a restart resumes from the remaining boundaries. The mounted reader holds a bounded slice and its reading position. [Thread worker](../src/mattermost/thread-history-sync.ts) · [Shared requests](../src/mattermost/shared-thread-page.ts)

## Events and reconnects

A full post event enters the SQLite work queue before the native observer acknowledges it. On Android the open workspace consumes the journal result separately, so a held REST read can finish after the native cursor advances. Entries record the channel, root, post, operation and revision. A delete removes the body and retires its pending edit in the same SQLite transaction. It can complete while another post waits for REST. The worker applies the signed change and removes only the revision it actually processed. The open workspace consumes that commit even when it receives the event through another account connection. For a newly published channel message, the same receipt carries the signed latest-page result and its history cutoff. The screen can update from SQLite with one page request for that event. The fast activity notification can update a badge independently. Read receipts remain owned by the active reader. [Account events](../src/mattermost/account-channel-events.ts) · [Work journal](../src-tauri/src/history/sync.rs) · [Workspace receipts](../src/mattermost/channel-event-receipts.ts)

After reconnect, the worker checks the saved beginning of each followed thread. An unfinished thread resumes even when no new message arrived while offline. A complete thread needs only the local check. After replacing a WebSocket queue, a visited thread resumes from its saved edge once the channel membership is confirmed again. On the first sweep after an upgrade, the earliest saved channel member bounds the initial checkpoint. The account reads channel changes from one millisecond before the oldest reconciliation mark among the channel and its followed threads. On upgrade, a followed thread with an old saved window and no reconciliation mark first verifies its signed history. When retention cuts the initial channel head, the channel keeps its open checkpoint and its followed threads verify their accessible pages independently. A fresh WebSocket queue triggers a second sweep to cover changes after the first REST read. SQLite also records the IDs seen at that millisecond. A quiet channel takes a single change query after membership confirmation. New posts require checking the ordered channel head. A changed followed reply also wakes its thread.

A channel change response can be capped at 1000. Mattermost 10.10.3's channel cursor excludes every post at the anchor's creation time. The worker asks for overlapping pages where possible, rechecks previously stored posts, and refreshes the affected followed threads. When it cannot establish completeness, SQLite retains the earlier checkpoint and records the open gap. A restart retries from that checkpoint. The independent thread cursor includes the post ID, so replies created at the same millisecond can be paged individually. [Recovery](../src/mattermost/account-history-sync.ts) · [SQLite checkpoint](../src-tauri/src/history/migrations/0090_history_sync_checkpoint.sql)

## Tracing a visible reload

Check the selected RID, team, channel, root, collapsed-threads mode and requested position. Distinguish the local `read_thread_window` result from the network destination check and the signed page request. A network request during a warm switch is expected. The regression is a saved, permitted window disappearing while that request is pending. Exercise a return with the network held, a fresh connection, a known empty page, a gap and a revoked root. [Reply reader](../src/channels/thread-reply-window.ts) · [Workspace integration tests](../src/channels/ChannelsWorkspace.thread.test.tsx) · [Native window tests](../src-tauri/src/history/checks/windows.rs)
