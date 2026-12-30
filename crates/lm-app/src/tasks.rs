//! Tasks / Reminders (`VTODO` — RFC 5545) storage, IPC DTOs, and CalDAV sync.

use lm_caldav::CalDavClient;
use lm_ical::vtodo::{build_vtodo_ics, parse_vtodos, VTodo};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct TaskListDto {
    pub id: i64,
    pub name: String,
    pub colour: String,
    pub kind: String,
    pub account_id: Option<i64>,
    pub account_label: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct TaskDto {
    pub id: i64,
    pub calendar_id: Option<i64>,
    pub uid: String,
    pub summary: String,
    pub description: String,
    pub status: String,
    pub priority: i32,
    pub due_utc: Option<i64>,
    pub completed_utc: Option<i64>,
    pub is_all_day: bool,
    pub rrule: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../../apps/ui-next/src/ipc/")]
#[serde(rename_all = "camelCase")]
pub struct TaskInput {
    pub id: Option<i64>,
    pub calendar_id: Option<i64>,
    pub summary: String,
    pub description: String,
    pub status: Option<String>,
    pub priority: i32,
    pub due_utc: Option<i64>,
    pub is_all_day: bool,
    pub rrule: Option<String>,
}

fn norm_status(raw: Option<&str>) -> &'static str {
    match raw
        .unwrap_or("NEEDS-ACTION")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "IN-PROCESS" => "IN-PROCESS",
        "COMPLETED" => "COMPLETED",
        "CANCELLED" => "CANCELLED",
        _ => "NEEDS-ACTION",
    }
}

pub fn list_tasks(
    conn: &Connection,
    include_completed: bool,
) -> Result<Vec<TaskDto>, rusqlite::Error> {
    let sql = if include_completed {
        "SELECT id, calendar_id, uid, summary, description, status, priority,
                due_utc, completed_utc, is_all_day, rrule, updated_at
           FROM tasks
          ORDER BY CASE status WHEN 'COMPLETED' THEN 1 WHEN 'CANCELLED' THEN 2 ELSE 0 END ASC,
                   CASE WHEN due_utc IS NULL THEN 1 ELSE 0 END ASC,
                   due_utc ASC,
                   CASE WHEN priority = 0 THEN 99 ELSE priority END ASC,
                   id DESC"
    } else {
        "SELECT id, calendar_id, uid, summary, description, status, priority,
                due_utc, completed_utc, is_all_day, rrule, updated_at
           FROM tasks
          WHERE status NOT IN ('COMPLETED', 'CANCELLED')
          ORDER BY CASE WHEN due_utc IS NULL THEN 1 ELSE 0 END ASC,
                   due_utc ASC,
                   CASE WHEN priority = 0 THEN 99 ELSE priority END ASC,
                   id DESC"
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(TaskDto {
                id: r.get(0)?,
                calendar_id: r.get(1)?,
                uid: r.get(2)?,
                summary: r.get(3)?,
                description: r.get(4)?,
                status: r.get(5)?,
                priority: r.get(6)?,
                due_utc: r.get(7)?,
                completed_utc: r.get(8)?,
                is_all_day: r.get::<_, i64>(9)? != 0,
                rrule: r.get(10)?,
                updated_at: r.get(11)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn save_task(conn: &Connection, input: &TaskInput, now_utc: i64) -> Result<TaskDto, String> {
    let summary = input.summary.trim();
    if summary.is_empty() {
        return Err("task summary cannot be empty".into());
    }
    let status = norm_status(input.status.as_deref());
    let priority = input.priority.clamp(0, 9);
    let completed_utc = if status == "COMPLETED" {
        Some(now_utc)
    } else {
        None
    };

    let task_id = if let Some(id) = input.id {
        conn.execute(
            "UPDATE tasks
                SET calendar_id = ?1, summary = ?2, description = ?3, status = ?4,
                    priority = ?5, due_utc = ?6,
                    completed_utc = CASE WHEN ?4 = 'COMPLETED' THEN COALESCE(completed_utc, ?7) ELSE NULL END,
                    is_all_day = ?8, rrule = ?9, updated_at = ?10
              WHERE id = ?11",
            params![
                input.calendar_id,
                summary,
                input.description.trim(),
                status,
                priority,
                input.due_utc,
                completed_utc,
                i64::from(input.is_all_day),
                input.rrule.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                now_utc,
                id
            ],
        )
        .map_err(|e| e.to_string())?;
        id
    } else {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let uid = format!(
            "task-{}@amalgative.local",
            lm_blob::hash(format!("{summary}:{now_utc}:{nanos}").as_bytes())
                .get(..16)
                .unwrap_or("task")
        );
        conn.execute(
            "INSERT INTO tasks
               (calendar_id, uid, summary, description, status, priority, due_utc,
                completed_utc, is_all_day, rrule, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
            params![
                input.calendar_id,
                uid,
                summary,
                input.description.trim(),
                status,
                priority,
                input.due_utc,
                completed_utc,
                i64::from(input.is_all_day),
                input
                    .rrule
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                now_utc
            ],
        )
        .map_err(|e| e.to_string())?;
        conn.last_insert_rowid()
    };

    load_task(conn, task_id)?.ok_or_else(|| "saved task not found".into())
}

pub fn load_task(conn: &Connection, id: i64) -> Result<Option<TaskDto>, String> {
    conn.query_row(
        "SELECT id, calendar_id, uid, summary, description, status, priority,
                due_utc, completed_utc, is_all_day, rrule, updated_at
           FROM tasks WHERE id = ?1",
        [id],
        |r| {
            Ok(TaskDto {
                id: r.get(0)?,
                calendar_id: r.get(1)?,
                uid: r.get(2)?,
                summary: r.get(3)?,
                description: r.get(4)?,
                status: r.get(5)?,
                priority: r.get(6)?,
                due_utc: r.get(7)?,
                completed_utc: r.get(8)?,
                is_all_day: r.get::<_, i64>(9)? != 0,
                rrule: r.get(10)?,
                updated_at: r.get(11)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_task_lists(conn: &Connection) -> Result<Vec<TaskListDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.name, c.colour, c.kind, c.account_id, c.read_only,
                    a.email, ds.username, ds.name, c.url
               FROM calendars c
               LEFT JOIN accounts a ON a.id = c.account_id
               LEFT JOIN dav_sources ds ON ds.id = c.source_id
              WHERE c.kind IN ('local_tasks', 'google_tasks', 'ms_todo', 'caldav')
              ORDER BY CASE c.kind
                         WHEN 'local_tasks' THEN 0
                         WHEN 'google_tasks' THEN 1
                         WHEN 'ms_todo' THEN 2
                         ELSE 3
                       END, c.name ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let kind: String = r.get(3)?;
            let acct_email: Option<String> = r.get(6)?;
            let dav_user: Option<String> = r.get(7)?;
            let dav_name: Option<String> = r.get(8)?;
            let url: Option<String> = r.get(9)?;
            let account_label = if kind == "local_tasks" {
                "On My Computer".to_string()
            } else {
                crate::calendar::resolve_account_label(
                    &kind,
                    acct_email.as_deref(),
                    dav_user.as_deref(),
                    dav_name.as_deref(),
                    url.as_deref(),
                )
            };
            Ok(TaskListDto {
                id: r.get(0)?,
                name: r.get(1)?,
                colour: r.get(2)?,
                kind,
                account_id: r.get(4)?,
                account_label,
                read_only: r.get::<_, i64>(5)? != 0,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

pub fn create_task_list(
    conn: &Connection,
    name: &str,
    colour: &str,
) -> Result<TaskListDto, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("list name cannot be empty".into());
    }
    let col = {
        let c = colour.trim();
        if c.is_empty() {
            "#3B82F6"
        } else {
            c
        }
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let uuid = format!(
        "tasklist-{}",
        lm_blob::hash(format!("{trimmed}:{nanos}").as_bytes())
            .get(..16)
            .unwrap_or("list")
    );
    conn.execute(
        "INSERT INTO calendars (uuid, name, colour, kind, read_only, visible)
         VALUES (?1, ?2, ?3, 'local_tasks', 0, 0)",
        params![uuid, trimmed, col],
    )
    .map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    Ok(TaskListDto {
        id,
        name: trimmed.to_string(),
        colour: col.to_string(),
        kind: "local_tasks".to_string(),
        account_id: None,
        account_label: "On My Computer".to_string(),
        read_only: false,
    })
}

pub fn delete_task_list(conn: &Connection, list_id: i64) -> Result<(), String> {
    let n = conn
        .execute(
            "DELETE FROM calendars WHERE id = ?1 AND kind = 'local_tasks'",
            [list_id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("only local task lists can be deleted".into());
    }
    Ok(())
}

pub fn clear_completed_tasks(conn: &Connection, calendar_id: Option<i64>) -> Result<usize, String> {
    let n = if let Some(cid) = calendar_id {
        conn.execute(
            "DELETE FROM tasks WHERE status = 'COMPLETED' AND calendar_id = ?1",
            [cid],
        )
    } else {
        conn.execute("DELETE FROM tasks WHERE status = 'COMPLETED'", [])
    }
    .map_err(|e| e.to_string())?;
    Ok(n)
}

fn next_recurring_due(due_utc: i64, rrule: &str) -> Option<i64> {
    let upper = rrule.to_ascii_uppercase();
    if upper.contains("FREQ=DAILY") {
        Some(due_utc + 86_400)
    } else if upper.contains("FREQ=WEEKLY") {
        Some(due_utc + 7 * 86_400)
    } else if upper.contains("FREQ=MONTHLY") {
        Some(due_utc + 30 * 86_400)
    } else if upper.contains("FREQ=YEARLY") {
        Some(due_utc + 365 * 86_400)
    } else {
        None
    }
}

pub fn toggle_task_complete(
    conn: &Connection,
    id: i64,
    completed: bool,
    now_utc: i64,
) -> Result<TaskDto, String> {
    if completed {
        if let Some(existing) = load_task(conn, id)? {
            if let (Some(due), Some(rule)) = (
                existing.due_utc,
                existing.rrule.as_deref().filter(|s| !s.trim().is_empty()),
            ) {
                if let Some(next_due) = next_recurring_due(due, rule) {
                    let nanos = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0);
                    let hist_uid = format!(
                        "task-done-{}@amalgative.local",
                        lm_blob::hash(format!("{}:{nanos}", existing.uid).as_bytes())
                            .get(..16)
                            .unwrap_or("done")
                    );
                    let _ = conn.execute(
                        "INSERT INTO tasks
                           (calendar_id, uid, summary, description, status, priority, due_utc,
                            completed_utc, is_all_day, rrule, created_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, 'COMPLETED', ?5, ?6, ?7, ?8, NULL, ?7, ?7)",
                        params![
                            existing.calendar_id,
                            hist_uid,
                            existing.summary,
                            existing.description,
                            existing.priority,
                            due,
                            now_utc,
                            i64::from(existing.is_all_day),
                        ],
                    );
                    conn.execute(
                        "UPDATE tasks SET due_utc = ?1, status = 'NEEDS-ACTION', completed_utc = NULL, updated_at = ?2 WHERE id = ?3",
                        params![next_due, now_utc, id],
                    )
                    .map_err(|e| e.to_string())?;
                    return load_task(conn, id)?.ok_or_else(|| "task not found".into());
                }
            }
        }
    }
    let status = if completed {
        "COMPLETED"
    } else {
        "NEEDS-ACTION"
    };
    let completed_utc = if completed { Some(now_utc) } else { None };
    let n = conn
        .execute(
            "UPDATE tasks
                SET status = ?1, completed_utc = ?2, updated_at = ?3
              WHERE id = ?4",
            params![status, completed_utc, now_utc, id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("task not found".into());
    }
    load_task(conn, id)?.ok_or_else(|| "task not found".into())
}

pub fn delete_task(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM tasks WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Upsert a batch of parsed `VTODO` items into SQLite.
pub fn upsert_vtodos(
    conn: &Connection,
    calendar_id: Option<i64>,
    items: &[(&str, &str, &VTodo)],
    now_utc: i64,
) -> Result<usize, String> {
    let mut count = 0usize;
    for (href, etag, todo) in items {
        conn.execute(
            "INSERT INTO tasks
               (calendar_id, uid, remote_href, etag, summary, description, status,
                priority, due_utc, completed_utc, is_all_day, rrule, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)
             ON CONFLICT(uid) DO UPDATE SET
               calendar_id = COALESCE(excluded.calendar_id, tasks.calendar_id),
               remote_href = excluded.remote_href,
               etag = excluded.etag,
               summary = excluded.summary,
               description = excluded.description,
               status = excluded.status,
               priority = excluded.priority,
               due_utc = excluded.due_utc,
               completed_utc = excluded.completed_utc,
               is_all_day = excluded.is_all_day,
               rrule = excluded.rrule,
               updated_at = excluded.updated_at",
            params![
                calendar_id,
                todo.uid,
                href,
                etag,
                todo.summary,
                todo.description,
                todo.status,
                todo.priority,
                todo.due_utc,
                todo.completed_utc,
                i64::from(todo.is_all_day),
                todo.rrule,
                now_utc
            ],
        )
        .map_err(|e| e.to_string())?;
        count += 1;
    }
    Ok(count)
}

/// Sync `VTODO` collections from a CalDAV endpoint into SQLite without holding
/// the single writer thread during HTTP requests.
pub fn sync_caldav_tasks(
    client: &CalDavClient<'_>,
    base_url: &str,
    writer: &lm_store::Writer,
    now_utc: i64,
) -> Result<usize, String> {
    let cols = client.discover_tasks(base_url).map_err(|e| e.to_string())?;
    let mut total = 0usize;
    for col in cols {
        let col_url = col.url.clone();
        let (cal_id, local_etags): (Option<i64>, Vec<(String, String)>) = writer
            .write_blocking(move |conn| {
                let cal_id: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM calendars WHERE url = ?1 LIMIT 1",
                        [&col_url],
                        |r| r.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten();
                let mut etags = Vec::new();
                if let Some(cid) = cal_id {
                    if let Ok(mut stmt) = conn.prepare(
                        "SELECT remote_href, etag FROM tasks
                          WHERE calendar_id = ?1 AND remote_href IS NOT NULL AND etag IS NOT NULL",
                    ) {
                        if let Ok(rows) = stmt.query_map([cid], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                        }) {
                            etags.extend(rows.filter_map(Result::ok));
                        }
                    }
                }
                Ok((cal_id, etags))
            })
            .map_err(|e| e.to_string())?;
        let delta = client
            .etag_diff(&col.url, &local_etags)
            .or_else(|_| client.sync_collection(&col.url, None, &local_etags))
            .map_err(|e| e.to_string())?;
        let hrefs: Vec<String> = delta.changed.into_iter().map(|(h, _)| h).collect();
        let deleted = delta.deleted;
        if hrefs.is_empty() && deleted.is_empty() {
            continue;
        }
        let resources = if hrefs.is_empty() {
            Vec::new()
        } else {
            client
                .fetch_multiget(&col.url, &hrefs)
                .map_err(|e| e.to_string())?
        };
        let n = writer
            .write_blocking(move |conn| {
                let mut written = 0usize;
                if let Some(cid) = cal_id {
                    for href in &deleted {
                        let _ = conn.execute(
                            "DELETE FROM tasks WHERE calendar_id = ?1 AND remote_href = ?2",
                            params![cid, href],
                        );
                    }
                }
                for res in resources {
                    if let Ok(vtodos) = parse_vtodos(&res.ical_data) {
                        let refs: Vec<(&str, &str, &VTodo)> = vtodos
                            .iter()
                            .map(|t| (res.href.as_str(), res.etag.as_deref().unwrap_or(""), t))
                            .collect();
                        if let Ok(k) = upsert_vtodos(conn, cal_id, &refs, now_utc) {
                            written += k;
                        }
                    }
                }
                Ok(written)
            })
            .map_err(|e| e.to_string())?;
        total += n;
    }
    Ok(total)
}

/// Serialize a local task to RFC 5545 `VTODO` iCalendar text for CalDAV PUT.
pub fn task_to_ics(task: &TaskDto, now_utc: i64) -> String {
    let ts = jiff::Timestamp::from_second(now_utc).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
    build_vtodo_ics(
        &VTodo {
            uid: task.uid.clone(),
            summary: task.summary.clone(),
            description: task.description.clone(),
            status: task.status.clone(),
            priority: task.priority,
            due_utc: task.due_utc,
            completed_utc: task.completed_utc,
            is_all_day: task.is_all_day,
            rrule: task.rrule.clone(),
        },
        ts,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tasks_crud_toggle_and_vtodo_upsert_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();

        let created = save_task(
            conn,
            &TaskInput {
                id: None,
                calendar_id: None,
                summary: "Review blueprints".into(),
                description: "Check floor 3".into(),
                status: None,
                priority: 1,
                due_utc: Some(1_798_156_800),
                is_all_day: false,
                rrule: None,
            },
            1_798_070_400,
        )
        .unwrap();
        assert_eq!(created.status, "NEEDS-ACTION");
        assert_eq!(created.priority, 1);

        let active = list_tasks(conn, false).unwrap();
        assert_eq!(active.len(), 1);

        let done = toggle_task_complete(conn, created.id, true, 1_798_071_000).unwrap();
        assert_eq!(done.status, "COMPLETED");
        assert_eq!(done.completed_utc, Some(1_798_071_000));
        assert!(list_tasks(conn, false).unwrap().is_empty());
        assert_eq!(list_tasks(conn, true).unwrap().len(), 1);

        let ics = task_to_ics(&done, 1_798_071_000);
        let parsed = parse_vtodos(&ics).unwrap();
        assert_eq!(parsed[0].summary, "Review blueprints");
        assert_eq!(parsed[0].status, "COMPLETED");

        let refs = vec![("/dav/tasks/1.ics", "\"etag1\"", &parsed[0])];
        assert_eq!(upsert_vtodos(conn, None, &refs, 1_798_072_000).unwrap(), 1);
        assert_eq!(list_tasks(conn, true).unwrap().len(), 1);

        delete_task(conn, created.id).unwrap();
        assert!(list_tasks(conn, true).unwrap().is_empty());
    }

    #[test]
    fn task_lists_crud_and_clear_completed_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();
        let list = create_task_list(conn, "Errands", "#10B981").unwrap();
        assert_eq!(list.name, "Errands");
        assert_eq!(list.kind, "local_tasks");
        assert_eq!(list.account_label, "On My Computer");

        let lists = list_task_lists(conn).unwrap();
        assert!(lists.iter().any(|l| l.id == list.id));

        let t = save_task(
            conn,
            &TaskInput {
                id: None,
                calendar_id: Some(list.id),
                summary: "Buy milk".into(),
                description: String::new(),
                status: None,
                priority: 5,
                due_utc: None,
                is_all_day: false,
                rrule: None,
            },
            1000,
        )
        .unwrap();
        toggle_task_complete(conn, t.id, true, 1100).unwrap();
        assert_eq!(clear_completed_tasks(conn, Some(list.id)).unwrap(), 1);

        delete_task_list(conn, list.id).unwrap();
        assert!(!list_task_lists(conn)
            .unwrap()
            .iter()
            .any(|l| l.id == list.id));
    }

    #[test]
    fn completing_recurring_task_advances_due_date() {
        let dir = tempfile::tempdir().unwrap();
        let store = lm_store::Store::open(dir.path().join("store.db")).unwrap();
        let conn = store.conn();
        let t = save_task(
            conn,
            &TaskInput {
                id: None,
                calendar_id: None,
                summary: "Weekly standup prep".into(),
                description: String::new(),
                status: None,
                priority: 1,
                due_utc: Some(1_800_000_000),
                is_all_day: true,
                rrule: Some("FREQ=WEEKLY".into()),
            },
            1_799_999_000,
        )
        .unwrap();
        let next = toggle_task_complete(conn, t.id, true, 1_800_000_500).unwrap();
        assert_eq!(next.status, "NEEDS-ACTION");
        assert_eq!(next.due_utc, Some(1_800_000_000 + 7 * 86_400));
        let all = list_tasks(conn, true).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|x| x.status == "COMPLETED"));
    }
}
