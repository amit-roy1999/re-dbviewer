//! Pure schedule maths (local time). No I/O.
use chrono::{DateTime, Duration, Local, LocalResult, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Schedule {
    /// 1..=10080 minutes.
    Interval { minutes: u32 },
    /// "HH:MM" local.
    Daily { at: String },
    /// 0=Mon..6=Sun, non-empty.
    Weekly { days: Vec<u8>, at: String },
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum MissedPolicy {
    Skip,
    RunOnce,
}

#[derive(Debug, PartialEq)]
pub enum MissedAction {
    RunNow,
    SkipTo(DateTime<Local>),
}

fn parse_at(at: &str) -> Result<NaiveTime, String> {
    let b = at.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return Err("time must be HH:MM".into());
    }
    let (h, m) = (at[..2].parse::<u32>(), at[3..].parse::<u32>());
    match (h, m) {
        (Ok(h), Ok(m)) => NaiveTime::from_hms_opt(h, m, 0).ok_or_else(|| "time out of range".into()),
        _ => Err("time must be HH:MM".into()),
    }
}

pub fn validate(s: &Schedule) -> Result<(), String> {
    match s {
        Schedule::Interval { minutes } if (1..=10080).contains(minutes) => Ok(()),
        Schedule::Interval { .. } => Err("interval must be 1..=10080 minutes".into()),
        Schedule::Daily { at } => parse_at(at).map(|_| ()),
        Schedule::Weekly { days, at } => {
            if days.is_empty() || days.iter().any(|d| *d > 6) {
                return Err("weekly schedule needs days in 0..=6".into());
            }
            parse_at(at).map(|_| ())
        }
    }
}

/// First valid instant for a local wall time; `None` only if even the
/// "+1h" fallback is unresolvable.
fn pick<T>(first: LocalResult<T>, retry: impl FnOnce() -> LocalResult<T>) -> Option<T> {
    match first {
        LocalResult::None => retry().earliest(),
        r => r.earliest(), // Ambiguous (fall-back) -> first occurrence
    }
}

fn at_local<Tz: TimeZone>(tz: &Tz, date: NaiveDate, t: NaiveTime) -> Option<DateTime<Tz>> {
    let n: NaiveDateTime = date.and_time(t);
    // Spring-forward gap: the time does not exist, use +1h.
    pick(tz.from_local_datetime(&n), || tz.from_local_datetime(&(n + Duration::hours(1))))
}

/// Next fire strictly after `after`, in `after`'s timezone.
/// Invalid schedules fall back to `after + 1 day` (callers validate first).
pub fn next_run_in<Tz: TimeZone>(s: &Schedule, after: DateTime<Tz>) -> DateTime<Tz> {
    let tz = after.timezone();
    let fallback = || after.clone() + Duration::days(1);
    let (days, at): (Option<&[u8]>, &str) = match s {
        Schedule::Interval { minutes } => return after + Duration::minutes(*minutes as i64),
        Schedule::Daily { at } => (None, at),
        Schedule::Weekly { days, at } => (Some(days), at),
    };
    let Ok(t) = parse_at(at) else { return fallback() };
    let start = after.date_naive();
    for i in 0..=8i64 {
        let d = start + Duration::days(i);
        if let Some(ds) = days {
            if !ds.contains(&(d.format("%u").to_string().parse::<u8>().unwrap_or(1) - 1)) {
                continue;
            }
        }
        if let Some(c) = at_local(&tz, d, t) {
            if c > after {
                return c;
            }
        }
    }
    fallback()
}

pub fn next_run(s: &Schedule, after: DateTime<Local>) -> DateTime<Local> {
    next_run_in(s, after)
}

/// Stored `next_run_at < now` on start-up / wake.
pub fn on_missed(policy: MissedPolicy, s: &Schedule, now: DateTime<Local>) -> MissedAction {
    match policy {
        MissedPolicy::RunOnce => MissedAction::RunNow,
        MissedPolicy::Skip => MissedAction::SkipTo(next_run(s, now)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn dt(s: &str) -> DateTime<FixedOffset> {
        DateTime::parse_from_rfc3339(s).unwrap()
    }
    fn daily(at: &str) -> Schedule {
        Schedule::Daily { at: at.into() }
    }

    #[test]
    fn interval() {
        let n = next_run_in(&Schedule::Interval { minutes: 15 }, dt("2026-01-05T10:00:00+00:00"));
        assert_eq!(n, dt("2026-01-05T10:15:00+00:00"));
    }

    #[test]
    fn daily_before_and_after() {
        assert_eq!(next_run_in(&daily("02:00"), dt("2026-01-05T01:00:00+02:00")), dt("2026-01-05T02:00:00+02:00"));
        assert_eq!(next_run_in(&daily("02:00"), dt("2026-01-05T02:00:00+02:00")), dt("2026-01-06T02:00:00+02:00"));
        assert_eq!(next_run_in(&daily("02:00"), dt("2026-01-05T03:00:00+02:00")), dt("2026-01-06T02:00:00+02:00"));
    }

    #[test]
    fn weekly_wraps() {
        // 2026-01-05 is a Monday. Mon(0)+Thu(3).
        let s = Schedule::Weekly { days: vec![0, 3], at: "07:30".into() };
        assert_eq!(next_run_in(&s, dt("2026-01-05T06:00:00+00:00")), dt("2026-01-05T07:30:00+00:00"));
        assert_eq!(next_run_in(&s, dt("2026-01-05T08:00:00+00:00")), dt("2026-01-08T07:30:00+00:00"));
        assert_eq!(next_run_in(&s, dt("2026-01-08T08:00:00+00:00")), dt("2026-01-12T07:30:00+00:00"));
        let only_mon = Schedule::Weekly { days: vec![0], at: "07:30".into() };
        assert_eq!(next_run_in(&only_mon, dt("2026-01-05T08:00:00+00:00")), dt("2026-01-12T07:30:00+00:00"));
    }

    #[test]
    fn validation() {
        assert!(validate(&daily("25:00")).is_err());
        assert!(validate(&daily("2:00")).is_err());
        assert!(validate(&daily("02:60")).is_err());
        assert!(validate(&daily("02:00")).is_ok());
        assert!(validate(&Schedule::Weekly { days: vec![], at: "01:00".into() }).is_err());
        assert!(validate(&Schedule::Weekly { days: vec![7], at: "01:00".into() }).is_err());
        assert!(validate(&Schedule::Interval { minutes: 0 }).is_err());
        assert!(validate(&Schedule::Interval { minutes: 10081 }).is_err());
        assert!(validate(&Schedule::Interval { minutes: 10080 }).is_ok());
    }

    #[test]
    fn dst_gap_and_overlap_resolution() {
        // Gap (spring-forward): first lookup None -> retry at +1h.
        assert_eq!(pick(LocalResult::<i32>::None, || LocalResult::Single(7)), Some(7));
        // Overlap (fall-back): earliest of the two.
        assert_eq!(pick(LocalResult::Ambiguous(1, 2), || LocalResult::None), Some(1));
        assert_eq!(pick(LocalResult::Single(3), || LocalResult::None), Some(3));
    }

    #[test]
    fn missed_policy() {
        let now = Local::now();
        let s = Schedule::Interval { minutes: 5 };
        assert_eq!(on_missed(MissedPolicy::RunOnce, &s, now), MissedAction::RunNow);
        assert_eq!(on_missed(MissedPolicy::Skip, &s, now), MissedAction::SkipTo(now + Duration::minutes(5)));
    }

    #[test]
    fn serde_shape() {
        let j = serde_json::to_string(&Schedule::Weekly { days: vec![1], at: "09:00".into() }).unwrap();
        assert_eq!(j, r#"{"type":"weekly","days":[1],"at":"09:00"}"#);
    }
}
