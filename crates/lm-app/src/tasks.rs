//! Tasks / Reminders (`VTODO` — RFC 5545) storage, IPC DTOs, and CalDAV sync.

use lm_caldav::CalDavClient;
use lm_ical::vtodo::{build_vtodo_ics, parse_vtodos, VTodo};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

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

pub fn toggle_task_complete(
    conn: &Connection,
    id: i64,
    completed: bool,
    now_utc: i64,
) -> Result<TaskDto, String> {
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

/// Sync `VTODO` collections from a CalDAV endpoint into SQLite.
#[allow(dead_code)]
pub fn sync_caldav_tasks(
    client: &CalDavClient<'_>,
    base_url: &str,
    conn: &Connection,
    now_utc: i64,
) -> Result<usize, String> {
    let cols = client.discover_tasks(base_url).map_err(|e| e.to_string())?;
    let mut total = 0usize;
    for col in cols {
        let delta = client
            .sync_collection(&col.url, None, &[])
            .map_err(|e| e.to_string())?;
        let hrefs: Vec<String> = delta.changed.into_iter().map(|(h, _)| h).collect();
        if hrefs.is_empty() {
            continue;
        }
        let resources = client
            .fetch_multiget(&col.url, &hrefs)
            .map_err(|e| e.to_string())?;
        let cal_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM calendars WHERE url = ?1 LIMIT 1",
                [&col.url],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        for res in resources {
            if let Ok(vtodos) = parse_vtodos(&res.ical_data) {
                let refs: Vec<(&str, &str, &VTodo)> = vtodos
                    .iter()
                    .map(|t| (res.href.as_str(), res.etag.as_deref().unwrap_or(""), t))
                    .collect();
                total += upsert_vtodos(conn, cal_id, &refs, now_utc)?;
            }
        }
    }
    Ok(total)
}

/// Serialize a local task to RFC 5545 `VTODO` iCalendar text for CalDAV PUT.
#[allow(dead_code)]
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
}
