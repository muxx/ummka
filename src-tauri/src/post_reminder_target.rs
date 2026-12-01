use crate::rest::is_mattermost_id;

fn slug_letter(byte: u8) -> bool {
    byte.is_ascii_lowercase() || byte.is_ascii_digit()
}

fn valid_team(name: &str) -> bool {
    const RESERVED_PREFIXES: [&str; 16] = [
        "admin",
        "api",
        "channel",
        "claim",
        "error",
        "files",
        "help",
        "landing",
        "login",
        "mfa",
        "oauth",
        "plug",
        "post",
        "signup",
        "boards",
        "playbooks",
    ];
    if name.is_empty() {
        return true;
    }
    let [first, .., last] = name.as_bytes() else {
        return false;
    };
    name.len() <= 64
        && name != "preparing-workspace"
        && !RESERVED_PREFIXES
            .iter()
            .any(|&prefix| name.starts_with(prefix))
        && slug_letter(*first)
        && slug_letter(*last)
        && match name.split_once("__") {
            Some((left, right)) => left.bytes().chain(right.bytes()).all(slug_letter),
            None => name.bytes().all(|byte| slug_letter(byte) || byte == b'-'),
        }
}

pub(crate) fn valid_target(post_id: &str, team_name: &str, reminder_id: &str) -> bool {
    is_mattermost_id(post_id) && post_id != reminder_id && valid_team(team_name)
}

pub(crate) fn valid_username(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|byte| slug_letter(byte) || b".-_:".contains(&byte))
}
