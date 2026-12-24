//! RFC 5545 `VTODO` parser and serializer for Tasks / Reminders.

use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};

use crate::parser::{escape_text, parse_calendar, unescape_text, Component, Property};
use crate::tz::{format_ical_datetime, parse_ical_datetime, to_utc_timestamp, DateTimeValue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VTodo {
    pub uid: String,
    pub summary: String,
    pub description: String,
    /// `NEEDS-ACTION`, `IN-PROCESS`, `COMPLETED`, or `CANCELLED`.
    pub status: String,
    /// RFC 5545 priority: 0 (undefined), 1-4 (high), 5 (medium), 6-9 (low).
    pub priority: i32,
    pub due_utc: Option<i64>,
    pub completed_utc: Option<i64>,
    pub is_all_day: bool,
    pub rrule: Option<String>,
}

fn normalize_status(raw: Option<&str>) -> String {
    match raw
        .unwrap_or("NEEDS-ACTION")
        .trim()
        .to_ascii_uppercase()
        .as_str()
    {
        "IN-PROCESS" => "IN-PROCESS".to_string(),
        "COMPLETED" => "COMPLETED".to_string(),
        "CANCELLED" => "CANCELLED".to_string(),
        _ => "NEEDS-ACTION".to_string(),
    }
}

pub fn parse_vtodo_component(comp: &Component) -> Option<VTodo> {
    let uid = comp
        .prop("UID")
        .map(|p| p.value.trim().to_string())
        .filter(|s| !s.is_empty())?;
    let summary = comp
        .prop("SUMMARY")
        .map(|p| unescape_text(&p.value))
        .unwrap_or_default();
    let description = comp
        .prop("DESCRIPTION")
        .map(|p| unescape_text(&p.value))
        .unwrap_or_default();
    let status = normalize_status(comp.prop("STATUS").map(|p| p.value.as_str()));
    let priority = comp
        .prop("PRIORITY")
        .and_then(|p| p.value.trim().parse::<i32>().ok())
        .unwrap_or(0)
        .clamp(0, 9);

    let utc = TimeZone::UTC;
    let mut is_all_day = false;
    let due_utc = comp.prop("DUE").and_then(|p| {
        let tzid = p.param("TZID");
        let val = parse_ical_datetime(&p.value, tzid, p.param("VALUE")).ok()?;
        if matches!(val, DateTimeValue::AllDay(_)) {
            is_all_day = true;
        }
        to_utc_timestamp(&val, &utc).ok().map(|ts| ts.as_second())
    });

    let completed_utc = comp.prop("COMPLETED").and_then(|p| {
        let tzid = p.param("TZID");
        let val = parse_ical_datetime(&p.value, tzid, p.param("VALUE")).ok()?;
        to_utc_timestamp(&val, &utc).ok().map(|ts| ts.as_second())
    });

    let rrule = comp
        .prop("RRULE")
        .map(|p| p.value.trim().to_string())
        .filter(|s| !s.is_empty());

    Some(VTodo {
        uid,
        summary,
        description,
        status,
        priority,
        due_utc,
        completed_utc,
        is_all_day,
        rrule,
    })
}

pub fn parse_vtodos(input: &str) -> Result<Vec<VTodo>, String> {
    let cal = parse_calendar(input)?;
    Ok(cal
        .raw
        .children
        .iter()
        .filter(|c| c.name.eq_ignore_ascii_case("VTODO"))
        .filter_map(parse_vtodo_component)
        .collect())
}

pub fn build_vtodo_ics(todo: &VTodo, dtstamp: jiff::Timestamp) -> String {
    let dt_prop = |name: &str, epoch: i64, all_day: bool| {
        let ts = jiff::Timestamp::from_second(epoch).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
        let val = if all_day {
            let zdt = ts.to_zoned(TimeZone::UTC);
            DateTimeValue::AllDay(zdt.date())
        } else {
            DateTimeValue::Utc(ts)
        };
        let params = if all_day {
            vec![("VALUE".into(), vec!["DATE".into()])]
        } else {
            Vec::new()
        };
        Property {
            name: name.into(),
            params,
            value: format_ical_datetime(&val),
        }
    };

    let mut props = vec![
        Property {
            name: "UID".into(),
            params: Vec::new(),
            value: todo.uid.clone(),
        },
        Property {
            name: "DTSTAMP".into(),
            params: Vec::new(),
            value: format_ical_datetime(&DateTimeValue::Utc(dtstamp)),
        },
        Property {
            name: "SUMMARY".into(),
            params: Vec::new(),
            value: escape_text(&todo.summary),
        },
        Property {
            name: "STATUS".into(),
            params: Vec::new(),
            value: normalize_status(Some(&todo.status)),
        },
    ];
    if !todo.description.trim().is_empty() {
        props.push(Property {
            name: "DESCRIPTION".into(),
            params: Vec::new(),
            value: escape_text(&todo.description),
        });
    }
    if todo.priority > 0 {
        props.push(Property {
            name: "PRIORITY".into(),
            params: Vec::new(),
            value: todo.priority.clamp(0, 9).to_string(),
        });
    }
    if let Some(due) = todo.due_utc {
        props.push(dt_prop("DUE", due, todo.is_all_day));
    }
    if let Some(done) = todo.completed_utc {
        props.push(dt_prop("COMPLETED", done, false));
    }
    if let Some(rrule) = todo.rrule.as_deref().filter(|s| !s.trim().is_empty()) {
        props.push(Property {
            name: "RRULE".into(),
            params: Vec::new(),
            value: rrule.trim().to_string(),
        });
    }

    let cal = Component {
        name: "VCALENDAR".into(),
        properties: vec![
            Property {
                name: "VERSION".into(),
                params: Vec::new(),
                value: "2.0".into(),
            },
            Property {
                name: "PRODID".into(),
                params: Vec::new(),
                value: "-//Amalgative//Amalgative Mail//EN".into(),
            },
        ],
        children: vec![Component {
            name: "VTODO".into(),
            properties: props,
            children: Vec::new(),
        }],
    };
    cal.to_ical()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vtodo_round_trips_fields() {
        let now = jiff::Timestamp::from_second(1_798_070_400).unwrap();
        let todo = VTodo {
            uid: "task-1@amalgative.test".into(),
            summary: "Ship v0.2.34, verify gates".into(),
            description: "Line 1\nLine 2".into(),
            status: "NEEDS-ACTION".into(),
            priority: 1,
            due_utc: Some(1_798_156_800),
            completed_utc: None,
            is_all_day: false,
            rrule: Some("FREQ=WEEKLY".into()),
        };
        let ics = build_vtodo_ics(&todo, now);
        assert!(ics.contains("BEGIN:VTODO"));
        let parsed = parse_vtodos(&ics).expect("parse vtodo");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0], todo);
    }

    #[test]
    fn vtodo_parses_completed_all_day_and_defaults() {
        let ics = "\
BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
BEGIN:VTODO\r\n\
UID:t2\r\n\
SUMMARY:Renew domain\r\n\
DUE;VALUE=DATE:20261231\r\n\
STATUS:COMPLETED\r\n\
COMPLETED:20261224T010203Z\r\n\
END:VTODO\r\n\
END:VCALENDAR\r\n";
        let items = parse_vtodos(ics).expect("parse");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].status, "COMPLETED");
        assert!(items[0].is_all_day);
        assert!(items[0].due_utc.is_some());
        assert!(items[0].completed_utc.is_some());
        assert_eq!(items[0].priority, 0);
    }
}
