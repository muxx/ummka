mod delivery;
mod policy;
use delivery::Deliveries;
mod receipts;
use super::notification::{ClearFilter, DeliveryMark, PostNotice, bundled_sound, signed_owner};
use crate::sessions::Account;
use futures_util::stream::{FuturesUnordered, StreamExt};
use gtk::prelude::*;
use gtk::{gio, glib};
use receipts::Receipts;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::{Mutex, mpsc};
use std::time::Duration;
use tauri::{AppHandle, Manager, ResourceId, Runtime, Webview};
use tokio::sync::oneshot;

const SERVICE: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
const PROBE_TIMEOUT_MS: i32 = 1_000;
const WITHDRAW_BUDGET: Duration = Duration::from_secs(3);
type Result<T> = std::result::Result<T, &'static str>;

// Commands and daemon signals share one queue. A click received while Notify is
// waiting for its reply is dispatched only after its assigned ID is recorded.
type Job = Box<dyn FnOnce(&mut Center) + Send>;
struct Sender {
    jobs: mpsc::Sender<Job>,
    service: DesktopService,
    worker: Mutex<Option<std::thread::JoinHandle<()>>>,
}

struct Card {
    delivery: Option<DeliveryMark>,
    account: Account,
    href: String,
    channel: String,
    post: String,
    root: String,
    team: String,
    created: u64,
    threshold: u64,
    action: Action,
    replaced_at: u64,
}

#[derive(Default)]
struct Action {
    opened: bool,
    token: String,
}

impl Action {
    fn receive(&mut self, signal: &str, value: String) -> Option<String> {
        if self.opened {
            return None;
        }
        match signal {
            "ActivationToken" => self.token = value,
            "ActionInvoked" if value == "default" => {
                self.opened = true;
                return Some(std::mem::take(&mut self.token));
            }
            _ => {}
        }
        None
    }
}

impl Card {
    fn matches(&self, filter: &ClearFilter) -> bool {
        self.account.installation() == filter.server
            && self.account.user_id() == filter.user
            && !self
                .delivery
                .as_ref()
                .zip(filter.delivered_through.as_ref())
                .is_some_and(|(delivery, limit)| {
                    delivery.run == limit.run && delivery.sequence > limit.sequence
                })
            && filter.channel.as_ref().is_none_or(|id| id == &self.channel)
            && filter.post.as_ref().is_none_or(|id| id == &self.post)
            && filter.root.as_ref().is_none_or(|id| id == &self.root)
            && filter.thread.as_ref().is_none_or(|id| id == &self.root)
            && (filter.threads_only != Some(true) || !self.root.is_empty())
            && filter
                .visited_through
                .is_none_or(|time| self.created <= time)
            && filter
                .through
                .is_none_or(|time| self.created.max(self.threshold) <= time)
            && filter.views.as_ref().is_none_or(|views| {
                views
                    .get(&self.channel)
                    .is_some_and(|time| self.created.max(self.threshold) <= *time)
            })
    }
}

struct Center {
    signals: mpsc::Receiver<Job>,
    service: DesktopService,
    deliveries: Deliveries,
    receipts: Receipts,
    resources: PathBuf,
    // Both names and card numbers are local to this specific bus connection.
    cards: BTreeMap<(String, u32), Card>,
}

#[derive(Clone)]
struct DesktopService {
    bus: gio::DBusConnection,
    probes: gio::Cancellable,
}

impl DesktopService {
    fn call(
        &self,
        owner: &str,
        method: &str,
        params: Option<&glib::Variant>,
        reply: &str,
        cancel: Option<&gio::Cancellable>,
    ) -> Result<glib::Variant> {
        self.bus
            .call_sync(
                Some(owner),
                PATH,
                SERVICE,
                method,
                params,
                Some(glib::VariantTy::new(reply).expect("static D-Bus type")),
                gio::DBusCallFlags::NO_AUTO_START,
                if cancel.is_some() {
                    PROBE_TIMEOUT_MS
                } else {
                    -1
                },
                cancel,
            )
            .map_err(|_| "notification_service_unavailable")
    }

    fn bus_request(
        &self,
        method: &str,
        params: glib::Variant,
        reply: &str,
    ) -> Result<glib::Variant> {
        self.bus
            .call_sync(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                method,
                Some(&params),
                Some(glib::VariantTy::new(reply).expect("static D-Bus type")),
                gio::DBusCallFlags::NO_AUTO_START,
                PROBE_TIMEOUT_MS,
                Some(&self.probes),
            )
            .map_err(|_| "notification_service_unavailable")
    }

    fn server(&self) -> Result<String> {
        self.bus_request("GetNameOwner", (SERVICE,).to_variant(), "(s)")?
            .get::<(String,)>()
            .map(|(owner,)| owner)
            .ok_or("invalid_notification_reply")
    }

    fn capabilities(&self, owner: &str) -> Result<Vec<String>> {
        self.call(owner, "GetCapabilities", None, "(as)", Some(&self.probes))?
            .get::<(Vec<String>,)>()
            .map(|(names,)| names)
            .ok_or("invalid_notification_reply")
    }

    fn available(&self) -> Result<bool> {
        // Activation belongs to preflight, outside the ordered card worker.
        self.bus_request("StartServiceByName", (SERVICE, 0u32).to_variant(), "(u)")?;
        let owner = self.server()?;
        Ok(self.banners_allowed(&owner)?
            && self
                .capabilities(&owner)?
                .iter()
                .any(|name| name == "actions"))
    }
}

impl Center {
    fn post(&mut self, account: Account, notice: PostNotice) -> Result<bool> {
        let href = notice.href(&account)?;
        let owner = self.service.server()?;
        let caps = self.service.capabilities(&owner)?;
        if !caps.iter().any(|name| name == "actions") || !self.service.banners_allowed(&owner)? {
            return Ok(false);
        }
        let body = if caps.iter().any(|name| name == "body-markup") {
            glib::markup_escape_text(&notice.body).to_string()
        } else {
            notice.body
        };
        let previous = self
            .cards
            .iter()
            .find(|((sender, _), card)| {
                sender == &owner && card.account == account && card.post == notice.post_id
            })
            .map_or(0, |((_, id), _)| *id);
        let mut hints = BTreeMap::from([("desktop-entry", "Ummka".to_variant())]);
        if let Some(sound) = bundled_sound(notice.sound.as_deref()) {
            let file = self.resources.join("sounds").join(format!("{sound}.wav"));
            hints.insert(
                "sound-file",
                file.to_str()
                    .ok_or("notification_sound_unavailable")?
                    .to_variant(),
            );
        } else {
            hints.insert("suppress-sound", true.to_variant());
        }
        let params = (
            "Ummka",
            previous,
            "ummka",
            notice.title,
            body,
            vec!["default", ""],
            hints,
            -1i32,
        )
            .to_variant();
        let (id,) = self
            .service
            .call(&owner, "Notify", Some(&params), "(u)", None)?
            .get::<(u32,)>()
            .ok_or("invalid_notification_reply")?;
        if id == 0 {
            return Err("invalid_notification_reply");
        }
        if let Err(problem) = self.receipts.replace(&owner, previous, id) {
            self.close_card(&owner, id)?;
            return Err(problem);
        }
        let action = self
            .cards
            .remove(&(owner.clone(), previous))
            .filter(|_| previous == id)
            .map(|card| card.action)
            .unwrap_or_default();
        self.cards.insert(
            (owner, id),
            Card {
                delivery: notice.delivery,
                account,
                href,
                channel: notice.channel_id,
                post: notice.post_id,
                root: notice.root_id.unwrap_or_default(),
                team: notice.delivery_team_id,
                created: notice.create_at,
                threshold: notice.clear_on_read_at,
                action,
                replaced_at: if id == previous {
                    self.deliveries.confirmed()
                } else {
                    0
                },
            },
        );
        Ok(true)
    }

    fn clear(&mut self, filter: &ClearFilter) -> Result<()> {
        let keys: Vec<_> = self
            .cards
            .iter()
            .filter(|(_, card)| card.matches(filter))
            .map(|(key, _)| key.clone())
            .collect();
        self.close_keys(keys)
    }

    fn withdraw_pending(&mut self) -> Result<()> {
        self.close_keys(self.receipts.pending()?)
    }

    fn close_keys(&mut self, keys: Vec<(String, u32)>) -> Result<()> {
        let cancelled = self.service.probes.future();
        glib::MainContext::new().block_on(async {
            tokio::select! {
                biased;
                _ = cancelled => Err("notification_service_unavailable"),
                result = self.withdraw_keys(keys) => result,
            }
        })
    }

    async fn withdraw_keys(&mut self, keys: Vec<(String, u32)>) -> Result<()> {
        let bus = self.service.bus.clone();
        let mut pending = keys
            .into_iter()
            .map(|(owner, id)| {
                let bus = &bus;
                async move {
                    let result = Self::withdraw(bus, &owner, id).await;
                    (owner, id, result)
                }
            })
            .collect::<FuturesUnordered<_>>();
        let mut result = Ok(());
        while let Some((owner, id, closed)) = pending.next().await {
            // An action can precede the close reply on the same connection.
            // Resolve it against this card before retiring its route.
            if !self.service.probes.is_cancelled() {
                self.dispatch_signals();
            }
            match closed.and_then(|_| self.receipts.remove(&owner, id)) {
                Ok(()) => {
                    self.cards.remove(&(owner, id));
                }
                Err(problem) => result = Err(problem),
            }
        }
        result
    }

    fn close_card(&self, owner: &str, id: u32) -> Result<()> {
        glib::MainContext::new().block_on(Self::withdraw(&self.service.bus, owner, id))
    }

    async fn withdraw(bus: &gio::DBusConnection, owner: &str, id: u32) -> Result<()> {
        if !gio::dbus_is_unique_name(owner) || id == 0 {
            return Err("invalid_notification_receipt");
        }
        match bus
            .call_future(
                Some(owner),
                PATH,
                SERVICE,
                "CloseNotification",
                Some(&(id,).to_variant()),
                Some(glib::VariantTy::UNIT),
                gio::DBusCallFlags::NO_AUTO_START,
                WITHDRAW_BUDGET.as_millis() as i32,
            )
            .await
        {
            Ok(_) => Ok(()),
            Err(error) => {
                let name = crate::linux_launch::remote_error_name(&error);
                match name.as_deref() {
                    Some(
                        "org.freedesktop.Notifications.Error.UnknownNotification"
                        | "org.freedesktop.Notifications.InvalidId"
                        | "org.freedesktop.DBus.Error.NameHasNoOwner"
                        | "org.freedesktop.DBus.Error.ServiceUnknown",
                    ) => Ok(()),
                    _ => Err("notification_service_unavailable"),
                }
            }
        }
    }

    fn signal(
        &mut self,
        owner: String,
        name: &str,
        params: glib::Variant,
        delivered: u64,
    ) -> Option<(Account, String, String)> {
        if name == "NotificationClosed" {
            let (id, _) = params.get::<(u32, u32)>()?;
            let key = (owner, id);
            let card = self.cards.get_mut(&key)?;
            if delivered < card.replaced_at {
                // A dismissed ID was reused for a new instance of the same post.
                card.action = Action::default();
                return None;
            }
            self.cards.remove(&key);
            if self.receipts.remove(&key.0, id).is_err() {
                eprintln!("Could not retire a closed notification receipt");
            }
            return None;
        }
        let (id, value) = params.get::<(u32, String)>()?;
        let card = self.cards.get_mut(&(owner, id))?;
        let token = card.action.receive(name, value)?;
        Some((card.account.clone(), card.href.clone(), token))
    }
}

fn bus_id(bus: &gio::DBusConnection) -> Result<String> {
    bus.call_sync(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "GetId",
        None,
        Some(glib::VariantTy::new("(s)").unwrap()),
        gio::DBusCallFlags::NO_AUTO_START,
        -1,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|v| v.get::<(String,)>().map(|(id,)| id))
    .ok_or("invalid_notification_bus")
}

fn listen_for_actions(
    bus: &gio::DBusConnection,
    deliveries: &Deliveries,
    wake: mpsc::Sender<Job>,
    open: impl Fn(Account, String, String) + Send + Sync + 'static,
) -> mpsc::Receiver<Job> {
    let (signals, pending) = mpsc::channel::<Job>();
    let open = std::sync::Arc::new(open);
    deliveries.listen(bus, move |owner, name, params, delivered| {
        let open = open.clone();
        let _ = signals.send(Box::new(move |center| {
            if let Some((account, href, token)) = center.signal(owner, &name, params, delivered) {
                open(account, href, token);
            }
        }));
        let _ = wake.send(Box::new(Center::dispatch_signals));
    });
    pending
}

pub(crate) fn install(app: &AppHandle, bus: gio::DBusConnection) {
    let (send, receive) = mpsc::channel::<Job>();
    let handle = app.clone();
    let deliveries = Deliveries::default();
    let signals = listen_for_actions(
        &bus,
        &deliveries,
        send.clone(),
        move |account, href, token| {
            let handle = handle.clone();
            let app = handle.clone();
            let _ = app.run_on_main_thread(move || {
                crate::channels_links::open_notification(
                    &handle,
                    account.installation(),
                    account.user_id(),
                    &href,
                    || {
                        if let Some(window) = handle.get_webview_window("main")
                            && let Ok(native) = window.gtk_window()
                        {
                            crate::linux_launch::present(&native, &token);
                        }
                    },
                );
            });
        },
    );
    let changes = send.clone();
    bus.signal_subscribe(
        Some("org.freedesktop.DBus"),
        Some("org.freedesktop.DBus"),
        Some("NameOwnerChanged"),
        Some("/org/freedesktop/DBus"),
        Some(SERVICE),
        gio::DBusSignalFlags::NONE,
        move |_, _, _, _, _, params| {
            if let Some((_, old, _)) = params.get::<(String, String, String)>()
                && !old.is_empty()
            {
                let _ = changes.send(Box::new(move |center| {
                    let result = center.receipts.pending().and_then(|keys| {
                        center.close_keys(
                            keys.into_iter()
                                .filter(|(owner, _)| owner == &old)
                                .collect(),
                        )
                    });
                    if result.is_err() {
                        eprintln!("Could not withdraw notifications from the previous service");
                    }
                }));
            }
        },
    );
    let resources = app
        .path()
        .resource_dir()
        .expect("missing application resources");
    let application = app.config().identifier.clone();
    let service = DesktopService {
        bus,
        probes: gio::Cancellable::new(),
    };
    let worker_service = service.clone();
    let worker = std::thread::spawn(move || {
        let receipts = crate::linux_profile::LinuxProfile::open(&application)
            .map_err(|_| "notification_profile_unavailable")
            .and_then(|profile| Receipts::open(&profile.root, bus_id(&worker_service.bus)?));
        let Ok(receipts) = receipts else {
            eprintln!("Could not open Linux notification receipts");
            return;
        };
        let mut center = Center {
            signals,
            service: worker_service,
            deliveries,
            receipts,
            resources,
            cards: BTreeMap::new(),
        };
        center.run(receive);
    });
    app.manage(Sender {
        jobs: send,
        service,
        worker: Mutex::new(Some(worker)),
    });
}

impl Center {
    fn dispatch_signals(&mut self) {
        while let Ok(signal) = self.signals.try_recv() {
            signal(self);
        }
    }

    fn run(&mut self, jobs: mpsc::Receiver<Job>) {
        if self.withdraw_pending().is_err() {
            eprintln!("Could not withdraw all notifications from the previous process");
        }
        for job in jobs {
            if self.service.probes.is_cancelled() {
                break;
            }
            job(self);
        }
        // Ordinary sweeps yield when quit starts. Only this final sweep gets
        // a full withdrawal budget after a started Notify has finished.
        let result = self
            .receipts
            .pending()
            .and_then(|keys| glib::MainContext::new().block_on(self.withdraw_keys(keys)));
        if result.is_err() {
            eprintln!("Notification cleanup will resume on the next launch");
        }
    }
}

impl Sender {
    fn shutdown(&self) {
        let Some(worker) = self.worker.lock().unwrap().take() else {
            return;
        };
        // Cancel reads, wake the receiver, and leave the one in-flight Notify
        // uninterrupted until the worker has its ID and can withdraw it.
        self.service.probes.cancel();
        let _ = self.jobs.send(Box::new(|_| {}));
        if worker.join().is_err() {
            eprintln!("The notification worker stopped before cleanup completed");
        }
    }
}

pub(crate) fn shutdown(app: &AppHandle) {
    if let Some(sender) = app.try_state::<Sender>() {
        sender.shutdown();
    }
}

async fn with_center<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    operation: impl FnOnce(&mut Center) -> Result<T> + Send + 'static,
) -> Result<T> {
    let sender = app
        .try_state::<Sender>()
        .ok_or("notification_service_unavailable")?;
    let (reply, result) = oneshot::channel();
    sender
        .jobs
        .send(Box::new(move |center| {
            let _ = reply.send(operation(center));
        }))
        .map_err(|_| "notification_service_unavailable")?;
    result
        .await
        .map_err(|_| "notification_service_unavailable")?
}

// Read-only desktop queries do not need the ordered card and receipt queue.
async fn check_service<R: Runtime>(
    app: &AppHandle<R>,
    check: fn(&DesktopService) -> Result<bool>,
) -> bool {
    let Some(sender) = app.try_state::<Sender>() else {
        return false;
    };
    let service = sender.service.clone();
    tokio::task::spawn_blocking(move || check(&service))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn linux_notification_audio_allowed<R: Runtime>(app: AppHandle<R>) -> bool {
    check_service(&app, DesktopService::app_audio_allowed).await
}

#[tauri::command]
pub(crate) async fn linux_notifications_available<R: Runtime>(app: AppHandle<R>) -> bool {
    check_service(&app, DesktopService::available).await
}

#[tauri::command]
pub(crate) async fn post_linux_notification<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    notice: PostNotice,
) -> Result<bool> {
    let owner = signed_owner(&webview, rid)?;
    with_center(webview.app_handle(), move |center| {
        center.post(owner, notice)
    })
    .await
}

#[tauri::command]
pub(crate) async fn clear_linux_notifications<R: Runtime>(
    app: AppHandle<R>,
    filter: ClearFilter,
) -> Result<()> {
    filter.validate()?;
    with_center(&app, move |center| center.clear(&filter)).await
}

#[tauri::command]
pub(crate) async fn delivered_linux_posts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Vec<Value>> {
    let owner = signed_owner(&webview, rid)?;
    with_center(webview.app_handle(), move |center| {
        let posts = center
            .cards
            .values()
            .filter(|card| card.account == owner)
            .map(|card| {
                json!({
                    "channelId": card.channel,
                    "postId": card.post,
                    "teamId": card.team,
                    "rootId": card.root,
                })
            })
            .collect();
        Ok(posts)
    })
    .await
}

#[tauri::command]
pub(crate) async fn delivered_linux_recipients<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<Value>> {
    if app.try_state::<Sender>().is_none() {
        return Ok(Vec::new());
    }
    with_center(&app, |center| {
        Ok(center
            .cards
            .values()
            .map(|c| (c.account.installation(), c.account.user_id()))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(|(server, user)| json!({"server":server,"user":user}))
            .collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_first_default_action_consumes_the_cards_activation_token() {
        let mut action = Action::default();
        assert_eq!(action.receive("ActivationToken", "launch".into()), None);
        assert_eq!(action.receive("ActionInvoked", "other".into()), None);
        assert_eq!(
            action.receive("ActionInvoked", "default".into()),
            Some("launch".into())
        );
        assert_eq!(action.receive("ActivationToken", "late".into()), None);
        assert_eq!(action.receive("ActionInvoked", "default".into()), None);
        let mut other = Action::default();
        assert_eq!(
            other.receive("ActionInvoked", "default".into()),
            Some(String::new())
        );
    }
}

#[cfg(test)]
mod service_tests {
    use super::*;
    const POST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const CHANNEL: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn notice() -> PostNotice {
        PostNotice {
            delivery: None,
            post_id: POST.into(),
            channel_id: CHANNEL.into(),
            root_id: None,
            delivery_team_id: "cccccccccccccccccccccccccc".into(),
            team: "preview".into(),
            create_at: 20,
            clear_on_read_at: 30,
            title: "south.example · Channel".into(),
            body: "Test post".into(),
            sound: None,
        }
    }

    #[test]
    #[ignore = "runs with Dunst on a private session bus"]
    fn retried_local_visit_preserves_a_replacement_with_the_same_daemon_id() {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let mut center = Center {
            signals: mpsc::channel().1,
            receipts: Receipts::open(profile.path(), bus_id(&bus).unwrap()).unwrap(),
            service: DesktopService {
                bus,
                probes: gio::Cancellable::new(),
            },
            deliveries: Deliveries::default(),
            cards: BTreeMap::new(),
            resources: PathBuf::new(),
        };
        let account = Account::new("https://south.example", "eeeeeeeeeeeeeeeeeeeeeeeeee").unwrap();
        let mut original = notice();
        original.delivery = Some(DeliveryMark {
            run: "current".into(),
            sequence: 1,
        });
        assert!(center.post(account.clone(), original).unwrap());
        let key = center.cards.keys().next().unwrap().clone();
        let mut reminder = notice();
        reminder.delivery = Some(DeliveryMark {
            run: "current".into(),
            sequence: 2,
        });
        reminder.clear_on_read_at = 201;
        assert!(center.post(account.clone(), reminder).unwrap());
        assert_eq!(center.cards.keys().collect::<Vec<_>>(), vec![&key]);
        let mut visit: ClearFilter=serde_json::from_value(json!({"server":account.installation(), "user":account.user_id(),
            "channel":CHANNEL,"visitedThrough":200,"deliveredThrough":{"run":"current","sequence":1}
        })).unwrap();
        center.clear(&visit).unwrap();
        assert!(center.cards.contains_key(&key));
        visit.delivered_through = None;
        center.clear(&visit).unwrap();
        assert!(center.cards.is_empty());
    }

    #[test]
    #[ignore = "runs with a name-releasing service and an activation marker on a private bus"]
    fn worker_withdraws_from_the_previous_owner_without_activating_a_replacement() {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let mut center = Center {
            signals: mpsc::channel().1,
            receipts: Receipts::open(profile.path(), bus_id(&bus).unwrap()).unwrap(),
            service: DesktopService {
                bus,
                probes: gio::Cancellable::new(),
            },
            deliveries: Deliveries::default(),
            cards: BTreeMap::new(),
            resources: PathBuf::new(),
        };
        let account = Account::new("https://south.example", "eeeeeeeeeeeeeeeeeeeeeeeeee").unwrap();
        assert!(center.service.available().unwrap());
        assert!(center.post(account.clone(), notice()).unwrap());
        assert!(center.post(account.clone(), notice()).is_err());
        let filter = serde_json::from_value(
            json!({"server":account.installation(), "user":account.user_id()}),
        )
        .unwrap();
        center.clear(&filter).unwrap();
        assert!(center.receipts.pending().unwrap().is_empty());
        let marker = PathBuf::from(std::env::var_os("UMMKA_ACTIVATION_MARKER").unwrap());
        assert!(!marker.exists(), "delivery tried to start another daemon");
        // Verify that the bus really has an activatable replacement.
        assert!(center.service.available().is_err());
        assert!(marker.is_file());
    }

    #[test]
    #[ignore = "runs with an action before the close reply on a private bus"]
    fn read_withdrawal_routes_the_click_that_preceded_its_reply() {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let receipts = Receipts::open(profile.path(), bus_id(&bus).unwrap()).unwrap();
        let deliveries = Deliveries::default();
        let (wake, _jobs) = mpsc::channel();
        let (open, opened) = mpsc::channel();
        let signals = listen_for_actions(&bus, &deliveries, wake, move |account, href, token| {
            open.send((account, href, token)).unwrap();
        });
        let mut center = Center {
            signals,
            deliveries,
            receipts,
            cards: BTreeMap::new(),
            resources: PathBuf::new(),
            service: DesktopService {
                bus,
                probes: gio::Cancellable::new(),
            },
        };
        let account = Account::new("https://south.example", "eeeeeeeeeeeeeeeeeeeeeeeeee").unwrap();
        assert!(center.post(account.clone(), notice()).unwrap());
        let filter = serde_json::from_value(json!({
            "server": account.installation(), "user": account.user_id(), "post": POST
        }))
        .unwrap();
        center.clear(&filter).unwrap();
        let (recipient, href, token) = opened.try_recv().unwrap();
        assert!(recipient == account);
        assert_eq!(href, notice().href(&account).unwrap());
        assert_eq!(token, "click-before-close");
        assert!(center.cards.is_empty());
        assert!(center.receipts.pending().unwrap().is_empty());
        assert!(opened.try_recv().is_err());
    }

    #[test]
    #[ignore = "runs with a stalled capability probe on a private bus"]
    fn quitting_cancels_the_probe_before_withdrawing_a_delivered_card() {
        during_stalled_request(Stall::ProbeAtQuit);
    }

    #[test]
    #[ignore = "runs with a stalled close on a private bus"]
    fn quitting_during_withdrawal_spends_one_budget_and_preserves_receipts() {
        during_stalled_request(Stall::WithdrawalAtQuit);
    }

    #[test]
    #[ignore = "runs with a stalled capability probe on a private bus"]
    fn signout_withdraws_while_the_notification_service_withholds_capabilities() {
        during_stalled_request(Stall::ProbeAtSignout);
    }

    #[derive(Copy, Clone)]
    enum Stall {
        ProbeAtQuit,
        WithdrawalAtQuit,
        ProbeAtSignout,
    }

    fn during_stalled_request(stall: Stall) {
        let stalled_close = matches!(stall, Stall::WithdrawalAtQuit);
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let bus_id = bus_id(&bus).unwrap();
        let service = DesktopService {
            bus: bus.clone(),
            probes: gio::Cancellable::new(),
        };
        let mut center = Center {
            signals: mpsc::channel().1,
            service: service.clone(),
            receipts: Receipts::open(profile.path(), bus_id.clone()).unwrap(),
            cards: BTreeMap::new(),
            resources: PathBuf::new(),
            deliveries: Deliveries::default(),
        };
        let owner = center.service.server().unwrap();
        let (jobs, receive) = mpsc::channel::<Job>();
        let worker = std::thread::spawn(move || center.run(receive));
        let queue = Sender {
            jobs,
            service,
            worker: Mutex::new(Some(worker)),
        };
        queue
            .jobs
            .send(Box::new(|center| {
                let account =
                    Account::new("https://north.example", "dddddddddddddddddddddddddd").unwrap();
                assert!(center.post(account, notice()).unwrap());
            }))
            .unwrap();
        queue
            .jobs
            .send(Box::new(move |center| {
                let pending = if stalled_close {
                    center.withdraw_pending()
                } else {
                    center
                        .service
                        .capabilities(&center.service.server().unwrap())
                        .map(|_| ())
                };
                assert!(pending.is_err());
            }))
            .unwrap();
        let deadline = std::time::Instant::now() + WITHDRAW_BUDGET;
        loop {
            let info = bus
                .call_sync(
                    Some(&owner),
                    PATH,
                    SERVICE,
                    "GetServerInformation",
                    None,
                    None,
                    gio::DBusCallFlags::NO_AUTO_START,
                    1000,
                    gio::Cancellable::NONE,
                )
                .unwrap();
            if info.child_get::<String>(0) == "Request pending" {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "probe never reached the daemon"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        let receipts = Receipts::open(profile.path(), bus_id).unwrap();
        assert_eq!(receipts.pending().unwrap(), vec![(owner, 10)]);
        if matches!(stall, Stall::ProbeAtSignout) {
            let (done, withdrawn) = mpsc::channel();
            queue
                .jobs
                .send(Box::new(move |center| {
                    let filter = serde_json::from_value(json!({
                        "server": "https://north.example", "user": "dddddddddddddddddddddddddd"
                    }))
                    .unwrap();
                    done.send(center.clear(&filter)).unwrap();
                }))
                .unwrap();
            withdrawn
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap();
            assert!(receipts.pending().unwrap().is_empty());
        }
        let start = std::time::Instant::now();
        queue.shutdown();
        // Allow scheduler overhead, but not a second three-second sweep.
        assert!(start.elapsed() < WITHDRAW_BUDGET + Duration::from_secs(2));
        assert_eq!(
            receipts.pending().unwrap().len(),
            usize::from(stalled_close)
        );
    }

    #[test]
    #[ignore = "runs with the unresponsive withdrawal fixture on a private bus"]
    fn recovery_preserves_stalled_receipts_and_accepts_new_delivery() {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let bus_id = bus_id(&bus).unwrap();
        let mut center = Center {
            signals: mpsc::channel().1,
            service: DesktopService {
                bus,
                probes: gio::Cancellable::new(),
            },
            receipts: Receipts::open(profile.path(), bus_id.clone()).unwrap(),
            cards: BTreeMap::new(),
            deliveries: Deliveries::default(),
            resources: PathBuf::new(),
        };
        let owner = center.service.server().unwrap();
        for id in 1..=4 {
            center.receipts.replace(&owner, 0, id).unwrap();
        }
        center.receipts = Receipts::open(profile.path(), bus_id).unwrap();
        let start = std::time::Instant::now();
        assert!(center.withdraw_pending().is_err());
        assert_eq!(center.receipts.pending().unwrap().len(), 4);
        let account = Account::new("https://north.example", "dddddddddddddddddddddddddd").unwrap();
        assert!(center.post(account, notice()).unwrap());
        assert!(start.elapsed() < WITHDRAW_BUDGET * 3);
        assert!(center.cards.contains_key(&(owner.clone(), 10)));
        assert_eq!(center.receipts.pending().unwrap().len(), 5);
    }

    #[test]
    #[ignore = "runs with a notification service on a private session bus"]
    fn two_recipients_can_replace_read_and_activate_one_post_independently() {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).unwrap();
        let profile = tempfile::tempdir().unwrap();
        let receipts = Receipts::open(profile.path(), bus_id(&bus).unwrap()).unwrap();
        let mut center = Center {
            signals: mpsc::channel().1,
            service: DesktopService {
                bus,
                probes: gio::Cancellable::new(),
            },
            deliveries: Deliveries::default(),
            receipts,
            cards: BTreeMap::new(),
            resources: PathBuf::new(),
        };
        let (signals, received) = mpsc::channel();
        center
            .deliveries
            .listen(&center.service.bus, move |owner, name, params, order| {
                let _ = signals.send((owner, name, params, order));
            });
        let owner = center.service.server().unwrap();
        let north = Account::new("https://north.example", "dddddddddddddddddddddddddd").unwrap();
        let south = Account::new("https://south.example", "eeeeeeeeeeeeeeeeeeeeeeeeee").unwrap();
        let mut north_notice = notice();
        north_notice.title = "north.example · Channel".into();
        assert!(center.post(north.clone(), north_notice).unwrap());
        assert!(center.post(south.clone(), notice()).unwrap());
        let key = center
            .cards
            .iter()
            .find(|(_, card)| card.account == south)
            .unwrap()
            .0
            .clone();
        for _ in 0..2 {
            assert!(center.post(south.clone(), notice()).unwrap());
            assert_eq!(center.cards.len(), 2);
            assert!(center.cards.contains_key(&key));
        }
        // Dunst reuses a dismissed replaces_id. Deliver its queued close only
        // after posting the reminder, exactly as with a blocked worker.
        center.close_card(&key.0, key.1).unwrap();
        assert!(center.post(south.clone(), notice()).unwrap());
        let (sender, name, params, order) = received
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert_eq!(name, "NotificationClosed");
        assert!(order < center.deliveries.confirmed());
        center.signal(sender, &name, params, order);
        assert!(center.cards.contains_key(&key));
        assert!(center.receipts.pending().unwrap().contains(&key));
        // A dismissed card's closed signal can already be queued behind a read sweep.
        let mut earlier = notice();
        earlier.post_id = "ffffffffffffffffffffffffff".into();
        earlier.title = "north.example · Channel".into();
        earlier.body = "Earlier message".into();
        assert!(center.post(north.clone(), earlier).unwrap());
        let stale = center
            .cards
            .iter()
            .find(|(_, card)| card.account == north && card.post == POST)
            .unwrap()
            .0
            .clone();
        center.close_card(&stale.0, stale.1).unwrap();
        let mut filter: ClearFilter = serde_json::from_value(json!({
            "server": north.installation(), "user": north.user_id(), "through": 25
        }))
        .unwrap();
        center.clear(&filter).unwrap();
        assert_eq!(center.cards.len(), 3);
        filter.through = Some(30);
        center.clear(&filter).unwrap();
        assert_eq!(center.cards.len(), 1);
        let action = (key.1, "default").to_variant();
        assert!(
            center
                .signal(":1.other".into(), "ActionInvoked", action.clone(), u64::MAX)
                .is_none()
        );
        assert!(
            center
                .signal(
                    owner.clone(),
                    "ActivationToken",
                    (key.1, "launch").to_variant(),
                    u64::MAX
                )
                .is_none()
        );
        assert!(
            std::process::Command::new("dunstctl")
                .arg("action")
                .status()
                .unwrap()
                .success()
        );
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let (account, href, token) = loop {
            assert!(
                std::time::Instant::now() < deadline,
                "Dunst did not deliver the click"
            );
            glib::MainContext::default().iteration(false);
            if let Ok((sender, name, params, order)) = received.try_recv()
                && let Some(target) = center.signal(sender, &name, params, order)
            {
                break target;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        assert!(account == south);
        assert_eq!(href, notice().href(&south).unwrap());
        assert_eq!(token, "launch");
        assert!(
            center
                .signal(owner.clone(), "ActionInvoked", action, u64::MAX)
                .is_none()
        );
        center.signal(
            owner,
            "NotificationClosed",
            (key.1, 2u32).to_variant(),
            u64::MAX,
        );
        assert!(center.cards.is_empty());
    }
}
