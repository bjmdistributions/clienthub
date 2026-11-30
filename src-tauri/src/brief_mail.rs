//! R-693: the desktop's half of the weekly brief ("Hey Jack"). Two things:
//!
//! 1. `brief_request`: the Brief screen's one door to the server's `/api/brief/` routes, as the signed-in
//!    account. The week itself is built on the server (`routes/brief_week.rs` in clienthub-api), so the phone
//!    and the desktop read the same page.
//! 2. The mail check: every two hours, for each inbox this desktop reads, the buyers and suppliers whose last
//!    email came in and has had no answer, judged against the inbox's own Sent folder, sent to the server as a
//!    short list (who, the subject, since when). Read only: headers fetched with BODY.PEEK, the UID cursor is
//!    never touched, nothing is marked read and nothing is logged as an interaction. Only mail from an address
//!    on a client or a supplier counts, so newsletters and strangers never reach the brief.

use anyhow::Result;
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};
use std::collections::HashMap;

/// How far back a message can be and still be waiting.
const WINDOW_DAYS: i64 = 14;
/// Headers read per folder per check, newest first.
const MAX_FETCH: usize = 400;
/// People sent per inbox.
const MAX_WAITING: usize = 50;

#[tauri::command]
pub async fn brief_request(method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let m = method.trim().to_ascii_uppercase();
    if !matches!(m.as_str(), "GET" | "PUT" | "POST") || !path.starts_with("/api/brief/") || path.contains("..") {
        return Err("That request is not allowed here.".into());
    }
    let (status, value) = crate::netsync::server_request(&m, &path, body).await.map_err(|e| {
        let s = e.to_string();
        if s.starts_with("Sign in") { s } else { "Could not reach the server. Check your connection and try again.".to_string() }
    })?;
    if !(200..300).contains(&status) {
        let said = value.get("error").and_then(|e| e.as_str()).map(|s| s.to_string());
        return Err(said.unwrap_or_else(|| match status {
            401 => "Sign in again to see your week.".to_string(),
            403 => "Your account does not have permission for that.".to_string(),
            _ => "The server could not do that. Try again in a moment.".to_string(),
        }));
    }
    Ok(value)
}

/// Every address on a client or a supplier, lower-cased, with the name the brief shows for it.
fn known_contacts() -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(conn) = crate::db::pool().get() else { return out };
    let mut add = |emails: &str, name: String| {
        for e in emails.split([',', ';', ' ']).map(|e| e.trim().to_lowercase()).filter(|e| e.contains('@')) {
            out.entry(e).or_insert_with(|| name.clone());
        }
    };
    if let Ok(mut st) = conn.prepare("SELECT name, COALESCE(company,''), COALESCE(email,'') FROM clients WHERE COALESCE(email,'')<>''") {
        if let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) {
            for (name, company, email) in rows.flatten() {
                let (name, company) = (name.trim().to_string(), company.trim().to_string());
                let shown = if !company.is_empty() && !company.eq_ignore_ascii_case(&name) { format!("{name}, {company}") } else { name };
                add(&email, shown);
            }
        }
    }
    if let Ok(mut st) = conn.prepare(
        "SELECT name, COALESCE(contact_name,''), COALESCE(email,'') FROM suppliers WHERE COALESCE(email,'')<>'' AND COALESCE(archived,0)=0",
    ) {
        if let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))) {
            for (name, contact, email) in rows.flatten() {
                let (name, contact) = (name.trim().to_string(), contact.trim().to_string());
                let shown = if !contact.is_empty() && !contact.eq_ignore_ascii_case(&name) { format!("{contact}, {name}") } else { name };
                add(&email, shown);
            }
        }
    }
    out
}

/// One message as the check reads it.
#[derive(Clone, Debug)]
pub struct Msg {
    pub from: String,
    pub to: Vec<String>,
    pub subject: String,
    pub at: DateTime<Utc>,
}

/// Who is waiting on a reply: for each known sender, the messages that came in after the last one sent to them.
/// Waiting since the first of those (two asks in a row is still the first day they asked), under the subject of
/// the latest. Oldest first. Pure, so the rule is tested without a mailbox.
pub fn waiting(inbound: &[Msg], sent: &[Msg], known: &HashMap<String, String>, since: DateTime<Utc>) -> Vec<(String, String, DateTime<Utc>)> {
    let mut last_sent: HashMap<String, DateTime<Utc>> = HashMap::new();
    for m in sent {
        for to in &m.to {
            let k = to.trim().to_lowercase();
            let e = last_sent.entry(k).or_insert(m.at);
            if m.at > *e {
                *e = m.at;
            }
        }
    }
    // sender -> (first unanswered, latest unanswered, its subject)
    let mut open: HashMap<String, (DateTime<Utc>, DateTime<Utc>, String)> = HashMap::new();
    for m in inbound {
        let k = m.from.trim().to_lowercase();
        if m.at < since || !known.contains_key(&k) {
            continue;
        }
        if last_sent.get(&k).is_some_and(|t| *t >= m.at) {
            continue;
        }
        let e = open.entry(k).or_insert((m.at, m.at, m.subject.clone()));
        if m.at < e.0 {
            e.0 = m.at;
        }
        if m.at >= e.1 {
            e.1 = m.at;
            e.2 = m.subject.clone();
        }
    }
    let mut out: Vec<(String, String, DateTime<Utc>)> = open
        .into_iter()
        .map(|(k, (first, _, subject))| (known.get(&k).cloned().unwrap_or(k), subject, first))
        .collect();
    out.sort_by(|a, b| a.2.cmp(&b.2).then(a.0.cmp(&b.0)));
    out.truncate(MAX_WAITING);
    out
}

fn to_msgs(list: Vec<crate::email::ParsedEmail>) -> Vec<Msg> {
    list.into_iter()
        .filter_map(|p| {
            let at = p.date.as_deref().and_then(|d| DateTime::parse_from_rfc3339(d).ok())?.with_timezone(&Utc);
            Some(Msg { from: p.from, to: p.to, subject: p.subject, at })
        })
        .collect()
}

/// One pass over every inbox this desktop reads. Returns how many inboxes were sent. An inbox whose Sent folder
/// cannot be found is left out: without it, every message would look unanswered.
pub async fn check_mail() -> Result<usize> {
    if crate::netsync::logistics_only_device() {
        return Ok(0);
    }
    let inboxes = crate::email::distinct_watchable();
    if inboxes.is_empty() {
        return Ok(0);
    }
    let known = known_contacts();
    let since = Utc::now() - Duration::days(WINDOW_DAYS);
    let query = format!("SINCE {}", since.format("%d-%b-%Y"));
    let mut out: Vec<Value> = Vec::new();
    for ib in &inboxes {
        let inbound = match crate::email::search_inbox(&ib.id, query.clone(), MAX_FETCH, 0).await {
            Ok(v) => to_msgs(v),
            Err(e) => {
                tracing::warn!("brief mail: inbox {} not read: {}", ib.id, e);
                continue;
            }
        };
        let sent = match crate::email::search_folder(&ib.id, &crate::email::SENT_FOLDERS, query.clone(), MAX_FETCH, 0).await {
            Ok(v) => to_msgs(v),
            Err(e) => {
                tracing::warn!("brief mail: inbox {} has no Sent folder we can read ({}); left out", ib.id, e);
                continue;
            }
        };
        let items: Vec<Value> = waiting(&inbound, &sent, &known, since)
            .into_iter()
            .map(|(name, subject, at)| json!({ "name": name, "subject": subject, "received_at": at.to_rfc3339() }))
            .collect();
        let label = if ib.label.trim().is_empty() { ib.user.clone() } else { ib.label.clone() };
        out.push(json!({ "label": label, "scope": if ib.scope == "me" { "me" } else { "org" }, "items": items }));
    }
    if out.is_empty() {
        return Ok(0);
    }
    let n = out.len();
    let (status, body) = crate::netsync::server_request("PUT", "/api/brief/mail", Some(json!({ "inboxes": out }))).await?;
    if !(200..300).contains(&status) {
        anyhow::bail!("the server answered {status}: {body}");
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(day: u32, hour: u32) -> DateTime<Utc> {
        chrono::NaiveDate::from_ymd_opt(2026, 12, day).unwrap().and_hms_opt(hour, 0, 0).unwrap().and_utc()
    }
    fn m(from: &str, to: &[&str], subject: &str, at: DateTime<Utc>) -> Msg {
        Msg { from: from.into(), to: to.iter().map(|s| s.to_string()).collect(), subject: subject.into(), at }
    }

    #[test]
    fn only_known_senders_with_no_reply_since_are_waiting() {
        let known: HashMap<String, String> = [("dana@north.test".to_string(), "Dana, Northfield".to_string()), ("ops@bay.test".to_string(), "Bayline".to_string())].into();
        let inbound = vec![
            m("Dana@North.test", &["me@co.test"], "Pallet count?", t(2, 9)),
            m("dana@north.test", &["me@co.test"], "Re: Pallet count?", t(6, 20)),
            m("ops@bay.test", &["me@co.test"], "40 more cases?", t(4, 10)),
            m("news@shop.test", &["me@co.test"], "Sale", t(5, 10)),
        ];
        // Bayline was answered after it wrote; Dana was answered before her first ask only.
        let sent = vec![m("me@co.test", &["ops@bay.test"], "Re: 40 more cases?", t(4, 15)), m("me@co.test", &["dana@north.test"], "Hi", t(1, 9))];
        let w = waiting(&inbound, &sent, &known, t(1, 0));
        assert_eq!(w.len(), 1);
        assert_eq!(w[0].0, "Dana, Northfield");
        assert_eq!(w[0].1, "Re: Pallet count?");
        assert_eq!(w[0].2, t(2, 9));
    }

    #[test]
    fn mail_before_the_window_is_not_waiting() {
        let known: HashMap<String, String> = [("a@b.test".to_string(), "A".to_string())].into();
        let w = waiting(&[m("a@b.test", &[], "old", t(1, 0))], &[], &known, t(3, 0));
        assert!(w.is_empty());
    }
}
