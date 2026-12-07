//! R-728: the Inbox on the phone. The server never reads mail, so this desktop sends the reading copy it
//! already keeps for its own Inbox tab (`inbox_messages`, email.rs) to the server (`PUT /api/inbox/mail`,
//! `routes/inbox_mail.rs` in clienthub-api), and the phone lists it.
//!
//! Each message goes once: what was sent is remembered in `inbox_pushed`, device-local like the cache it
//! follows. Nothing is marked until the server takes it, so a server that does not have the route yet, or
//! no connection, just means the same messages go at the next pass.

use anyhow::Result;
use serde_json::{json, Value};
use std::collections::HashMap;

/// Messages in one request, and requests in one pass (newest first; older mail follows on later passes).
const BATCH: i64 = 50;
const MAX_BATCHES: usize = 6;
/// Characters of a message's text sent for the phone.
const MAX_TEXT: usize = 20_000;

/// One cached message as the server takes it. A label no inbox carries any more (it was renamed or removed)
/// goes as this login's own, so mail is never shown to more people than its inbox was shared with.
fn to_wire(id: &str, label: &str, scopes: &HashMap<String, String>, from: &str, from_name: &str, to_json: &str, subject: &str, body: &str, date: &str, attachments: bool) -> Value {
    let shown = if label.trim().is_empty() { "Inbox" } else { label.trim() };
    let scope = scopes.get(&label.trim().to_lowercase()).map(String::as_str).unwrap_or("me");
    let to: Value = serde_json::from_str(to_json).unwrap_or_else(|_| json!([]));
    json!({
        "id": id, "label": shown, "scope": if scope == "me" { "me" } else { "org" },
        "from": from, "from_name": from_name, "to": to, "subject": subject,
        "body": body.chars().take(MAX_TEXT).collect::<String>(), "date": date, "has_attachments": attachments,
    })
}

/// The next messages not sent yet, newest first: (id, wire form).
fn pending(scopes: &HashMap<String, String>) -> Result<Vec<(String, Value)>> {
    let conn = crate::db::pool().get()?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS inbox_pushed (id TEXT PRIMARY KEY, pushed_at TEXT NOT NULL DEFAULT '')")?;
    let mut st = conn.prepare(
        "SELECT id, COALESCE(inbox,''), COALESCE(from_addr,''), COALESCE(from_name,''), COALESCE(to_json,'[]'), COALESCE(subject,''),
                COALESCE(body_text,''), COALESCE(date,''), has_attachments
         FROM inbox_messages m WHERE NOT EXISTS (SELECT 1 FROM inbox_pushed p WHERE p.id = m.id)
         ORDER BY COALESCE(date, cached_at) DESC LIMIT ?1",
    )?;
    let rows = st.query_map([BATCH], |r| {
        let id: String = r.get(0)?;
        let wire = to_wire(
            &id, &r.get::<_, String>(1)?, scopes, &r.get::<_, String>(2)?, &r.get::<_, String>(3)?, &r.get::<_, String>(4)?,
            &r.get::<_, String>(5)?, &r.get::<_, String>(6)?, &r.get::<_, String>(7)?, r.get::<_, i64>(8)? != 0,
        );
        Ok((id, wire))
    })?;
    Ok(rows.flatten().collect())
}

/// One pass. Returns how many messages the server took. `report` sends an empty list when there is nothing
/// new, so the phone can say when this computer last checked in.
pub async fn push(report: bool) -> Result<usize> {
    if crate::netsync::logistics_only_device() {
        return Ok(0);
    }
    let inboxes = crate::email::distinct_watchable();
    if inboxes.is_empty() {
        return Ok(0);
    }
    let scopes: HashMap<String, String> = inboxes.iter().map(|ib| (ib.label.trim().to_lowercase(), ib.scope.clone())).collect();
    let mut sent = 0;
    for round in 0..MAX_BATCHES {
        let batch = pending(&scopes)?;
        if batch.is_empty() && !(report && round == 0) {
            break;
        }
        let messages: Vec<&Value> = batch.iter().map(|(_, w)| w).collect();
        let (status, body) = crate::netsync::server_request("PUT", "/api/inbox/mail", Some(json!({ "messages": messages }))).await?;
        if !(200..300).contains(&status) {
            anyhow::bail!("the server answered {status}: {body}");
        }
        if batch.is_empty() {
            break;
        }
        let conn = crate::db::pool().get()?;
        let now = chrono::Utc::now().to_rfc3339();
        for (id, _) in &batch {
            conn.execute("INSERT OR IGNORE INTO inbox_pushed (id, pushed_at) VALUES (?1, ?2)", rusqlite::params![id, now])?;
        }
        sent += batch.len();
    }
    Ok(sent)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_goes_with_its_inboxes_scope_and_an_unknown_inbox_stays_private() {
        let scopes: HashMap<String, String> = [("sales".to_string(), "org".to_string()), ("mine".to_string(), "me".to_string())].into();
        let long = "x".repeat(MAX_TEXT + 500);
        let shared = to_wire("mid:1", " Sales ", &scopes, "dana@north.test", "Dana", r#"["sales@co.test"]"#, "Count?", &long, "2026-12-07T10:00:00+00:00", true);
        assert_eq!(shared["scope"], "org");
        assert_eq!(shared["label"], "Sales");
        assert_eq!(shared["to"], json!(["sales@co.test"]));
        assert_eq!(shared["body"].as_str().unwrap().chars().count(), MAX_TEXT);
        assert_eq!(shared["has_attachments"], true);
        assert_eq!(to_wire("mid:2", "Mine", &scopes, "", "", "[]", "", "", "", false)["scope"], "me");
        let gone = to_wire("mid:3", "", &scopes, "", "", "not json", "", "", "", false);
        assert_eq!((gone["scope"].as_str().unwrap(), gone["label"].as_str().unwrap()), ("me", "Inbox"));
        assert_eq!(gone["to"], json!([]));
    }
}
