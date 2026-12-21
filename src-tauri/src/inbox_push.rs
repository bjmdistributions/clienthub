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
    // Also sync the signed-in user's personal mailbox to Smart Inbox and drain any queued personal outbox sends.
    let _ = push_personal_smart_inbox().await;
    let _ = drain_personal_smart_outbox().await;
    Ok(sent)
}

// ── Smart Personal Inbox Desktop Gateway & Personal Mailbox Bridge ───────────────────────────

fn smart_inbox_path_ok(path: &str) -> bool {
    if path.contains("..") || path.contains("//") || path.contains('\\') || path.contains('#')
        || path.chars().any(|c| c.is_control() || c == ' ')
    {
        return false;
    }
    match path.strip_prefix("/api/inbox/smart") {
        Some(rest) => rest.is_empty() || rest.starts_with('/') || rest.starts_with('?'),
        None => false,
    }
}

#[tauri::command]
pub async fn smart_inbox_request(method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let m = method.trim().to_ascii_uppercase();
    if !matches!(m.as_str(), "GET" | "POST" | "PUT") || !smart_inbox_path_ok(&path) {
        return Err("That request is not allowed here.".into());
    }
    let (status, value) = crate::netsync::server_request(&m, &path, body).await.map_err(|e| {
        let s = e.to_string();
        if s.starts_with("Sign in") {
            s
        } else {
            "Could not reach the server. Check your connection and try again.".to_string()
        }
    })?;
    if !(200..300).contains(&status) {
        let said = value.get("error").and_then(|e| e.as_str()).map(|s| s.to_string());
        return Err(said.unwrap_or_else(|| match status {
            401 => "Sign in again to open your Inbox.".to_string(),
            403 => "Your account does not have permission for that.".to_string(),
            404 => "That email was not found.".to_string(),
            _ => "The server could not finish that request. Try again in a moment.".to_string(),
        }));
    }
    Ok(value)
}

/// Resolves the mailbox on this computer that belongs specifically to the currently signed-in person
/// (`me.email` / `me.id`), never mixing in another person's or unrelated shared mailbox.
fn personal_mailbox_for_signed_in_user() -> Option<(String, String, HashMap<String, bool>)> {
    let me = crate::employees::employee_me().ok().flatten()?;
    let me_email = me.email.trim().to_ascii_lowercase();
    let mut matched_email = String::new();
    let mut allowed_labels: HashMap<String, bool> = HashMap::new();

    // 1. Personal override on this device when opted into personal settings
    if !crate::email::use_org_default() {
        if let Some(ps) = crate::email::load_personal_settings() {
            let addr = if !ps.from_email.trim().is_empty() {
                ps.from_email.trim().to_ascii_lowercase()
            } else {
                ps.user.trim().to_ascii_lowercase()
            };
            if addr.contains('@') && (me_email.is_empty() || addr == me_email) {
                matched_email = addr;
            }
        }
    }

    // 2. Personal monitored inboxes (`scope == "me"`) matching the signed-in person
    for ib in crate::email::load_personal_inboxes().into_iter().filter(|i| !i.demo) {
        let u = ib.user.trim().to_ascii_lowercase();
        if me_email.is_empty() || u == me_email || matched_email == u {
            if matched_email.is_empty() && u.contains('@') {
                matched_email = u;
            }
            allowed_labels.insert(ib.label.trim().to_ascii_lowercase(), true);
        }
    }

    // 3. Already-configured primary/org mailbox when it belongs to THIS signed-in person
    //    (either its email matches `me.email`, or `owner_staff_id == me.id`).
    if let Some(os) = crate::email::load_org_settings() {
        let os_user = os.user.trim().to_ascii_lowercase();
        let os_from = os.from_email.trim().to_ascii_lowercase();
        let is_mine = (!me_email.is_empty() && (os_user == me_email || os_from == me_email))
            || (!os.owner_staff_id.trim().is_empty() && os.owner_staff_id.trim() == me.id);
        if is_mine {
            if matched_email.is_empty() {
                matched_email = if !os_user.is_empty() { os_user.clone() } else { os_from };
            }
            allowed_labels.insert(String::new(), true);
            allowed_labels.insert(os_user, true);
        }
    }

    for ib in crate::email::load_org_inboxes().into_iter().filter(|i| !i.demo) {
        let u = ib.user.trim().to_ascii_lowercase();
        if (!me_email.is_empty() && u == me_email) || (!matched_email.is_empty() && u == matched_email) {
            if matched_email.is_empty() {
                matched_email = u;
            }
            allowed_labels.insert(ib.label.trim().to_ascii_lowercase(), true);
        }
    }

    if matched_email.is_empty() {
        None
    } else {
        Some((me.id, matched_email, allowed_labels))
    }
}

async fn push_personal_smart_inbox() -> Result<usize> {
    let Some((staff_id, my_email, allowed_labels)) = personal_mailbox_for_signed_in_user() else {
        return Ok(0);
    };
    let batch: Vec<(String, Value)> = {
        let conn = crate::db::pool().get()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS smart_inbox_pushed (
               staff_id TEXT NOT NULL,
               id TEXT NOT NULL,
               pushed_at TEXT NOT NULL DEFAULT '',
               PRIMARY KEY (staff_id, id)
             )",
        )?;
        let mut st = conn.prepare(
            "SELECT id, COALESCE(inbox,''), COALESCE(message_id,''), COALESCE(from_addr,''), COALESCE(from_name,''),
                    COALESCE(to_json,'[]'), COALESCE(subject,''), COALESCE(body_text,''), COALESCE(date,''), has_attachments
             FROM inbox_messages m
             WHERE NOT EXISTS (SELECT 1 FROM smart_inbox_pushed p WHERE p.staff_id=?1 AND p.id=m.id)
             ORDER BY COALESCE(date, cached_at) DESC
             LIMIT 100",
        )?;
        let rows = st.query_map([&staff_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, i64>(9)? != 0,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows.flatten() {
            let (id, inbox_lbl, mid_hdr, from_addr, from_name, to_json, subject, body_text, date, has_att) = item;
            let lbl_low = inbox_lbl.trim().to_ascii_lowercase();
            let to_vec: Vec<String> = serde_json::from_str(&to_json).unwrap_or_default();
            let touches_my_addr = from_addr.trim().eq_ignore_ascii_case(&my_email)
                || to_vec.iter().any(|t| t.to_ascii_lowercase().contains(&my_email));
            if !allowed_labels.contains_key(&lbl_low) && !touches_my_addr {
                continue;
            }
            let dir = if from_addr.trim().eq_ignore_ascii_case(&my_email) { "out" } else { "in" };
            out.push((
                id.clone(),
                json!({
                    "id": id,
                    "message_id": mid_hdr,
                    "direction": dir,
                    "from": from_addr,
                    "from_name": from_name,
                    "to": to_vec,
                    "subject": subject,
                    "body": body_text.chars().take(MAX_TEXT).collect::<String>(),
                    "date": date,
                    "has_attachments": has_att,
                }),
            ));
        }
        out
    };

    let msgs: Vec<&Value> = batch.iter().map(|(_, v)| v).collect();
    let (status, _) = crate::netsync::server_request(
        "POST",
        "/api/inbox/smart/desktop-sync",
        Some(json!({ "email": my_email, "messages": msgs })),
    )
    .await?;
    if (200..300).contains(&status) && !batch.is_empty() {
        let conn = crate::db::pool().get()?;
        let now = chrono::Utc::now().to_rfc3339();
        for (id, _) in &batch {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO smart_inbox_pushed (staff_id, id, pushed_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![staff_id, id, now],
            );
        }
    }
    Ok(batch.len())
}

async fn drain_personal_smart_outbox() -> Result<usize> {
    let Some((_, my_email, _)) = personal_mailbox_for_signed_in_user() else {
        return Ok(0);
    };
    let (status, body) = crate::netsync::server_request("GET", "/api/inbox/smart/outbox", None).await?;
    if !(200..300).contains(&status) {
        return Ok(0);
    }
    let Some(items) = body.get("items").and_then(|v| v.as_array()) else {
        return Ok(0);
    };
    let mut sent = 0usize;
    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
        let tos: Vec<String> = item
            .get("to")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let subject = item.get("subject").and_then(|v| v.as_str()).unwrap_or("");
        let text = item.get("body_text").and_then(|v| v.as_str()).unwrap_or("");
        let irt = item.get("in_reply_to").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty());
        if tos.is_empty() {
            let _ = crate::netsync::server_request(
                "POST",
                &format!("/api/inbox/smart/outbox/{id}/done"),
                Some(json!({ "ok": false, "error": "No recipient" })),
            )
            .await;
            continue;
        }
        let mut last_err = None;
        for addr in &tos {
            if let Err(e) = crate::email::send_threaded(addr, subject, text, None, irt, Some(&my_email)).await {
                last_err = Some(e.to_string());
                break;
            }
        }
        let done_payload = match last_err {
            None => {
                sent += 1;
                json!({ "ok": true })
            }
            Some(err) => json!({ "ok": false, "error": err }),
        };
        let _ = crate::netsync::server_request("POST", &format!("/api/inbox/smart/outbox/{id}/done"), Some(done_payload)).await;
    }
    Ok(sent)
}

#[tauri::command]
pub async fn smart_inbox_desktop_sync(refresh_imap: Option<bool>) -> Result<Value, String> {
    if refresh_imap.unwrap_or(false) && personal_mailbox_for_signed_in_user().is_some() {
        let _ = crate::email::backfill_inbox_cache(14).await;
    }
    let pushed = push_personal_smart_inbox().await.unwrap_or(0);
    let _ = drain_personal_smart_outbox().await;
    let boot = smart_inbox_request("POST".into(), "/api/inbox/smart/sync".into(), Some(json!({}))).await?;
    Ok(json!({ "pushed": pushed, "sync": boot }))
}

#[tauri::command]
pub async fn smart_inbox_desktop_send(
    thread_id: Option<String>,
    in_reply_to: Option<String>,
    to: Vec<String>,
    cc: Option<Vec<String>>,
    bcc: Option<Vec<String>>,
    subject: String,
    body_text: String,
    draft_id: Option<String>,
    attachment_path: Option<String>,
) -> Result<Value, String> {
    let Some((_, my_email, _)) = personal_mailbox_for_signed_in_user() else {
        return Err("Connect your Google email first to send from your account.".into());
    };
    if to.is_empty() {
        return Err("Enter at least one recipient email address.".into());
    }
    let irt = in_reply_to.as_deref().filter(|s| !s.trim().is_empty());
    let att = attachment_path.as_deref().filter(|s| !s.trim().is_empty());
    for addr in &to {
        crate::email::send_threaded(addr, &subject, &body_text, att, irt, Some(&my_email))
            .await
            .map_err(|e| format!("Could not send email: {e}"))?;
    }
    for addr in cc.as_ref().into_iter().flatten() {
        if !addr.trim().is_empty() {
            let _ = crate::email::send_threaded(addr, &subject, &body_text, att, irt, Some(&my_email)).await;
        }
    }
    for addr in bcc.as_ref().into_iter().flatten() {
        if !addr.trim().is_empty() {
            let _ = crate::email::send_threaded(addr, &subject, &body_text, att, irt, Some(&my_email)).await;
        }
    }
    let msg_id = format!("<{}.desktop@ecliptr>", uuid::Uuid::new_v4());
    smart_inbox_request(
        "POST".into(),
        "/api/inbox/smart/send".into(),
        Some(json!({
            "thread_id": thread_id.unwrap_or_default(),
            "in_reply_to": in_reply_to.unwrap_or_default(),
            "to": to,
            "cc": cc.unwrap_or_default(),
            "bcc": bcc.unwrap_or_default(),
            "subject": subject,
            "body_text": body_text,
            "draft_id": draft_id.unwrap_or_default(),
            "sent_via_desktop": true,
            "message_id_header": msg_id,
        })),
    )
    .await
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

    #[test]
    fn smart_inbox_path_guard_allows_only_smart_inbox_routes() {
        assert!(smart_inbox_path_ok("/api/inbox/smart/bootstrap"));
        assert!(smart_inbox_path_ok("/api/inbox/smart/threads?view=needs_reply"));
        assert!(!smart_inbox_path_ok("/api/inbox/mail"));
        assert!(!smart_inbox_path_ok("/api/inbox/smart/../bank"));
        assert!(!smart_inbox_path_ok("/api/bank/txns"));
    }
}

