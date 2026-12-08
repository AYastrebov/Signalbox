//! What each user moved (spec 31, stage 2). What is counted, and how, is in
//! `usage.rs`.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::Ordering;

use serde::Serialize;

use super::entries::live_rows;
use super::users::name_of;
use super::{Error, Hub};
use crate::usage::{self, Bytes, Span, Uncounted};
use crate::users;

const MAX_POINTS: u32 = 400;
const MAX_STEP: u32 = 366 * 24 * 3600;

/// Bytes moved.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct Traffic {
    /// From the user.
    pub upload: u64,
    /// To the user.
    pub download: u64,
}

impl From<Bytes> for Traffic {
    fn from(b: Bytes) -> Traffic {
        Traffic {
            upload: b.upload,
            download: b.download,
        }
    }
}

/// What a user moved through one listener.
#[derive(Debug, PartialEq, Eq, Serialize, utoipa::ToSchema)]
pub struct ListenerUsage {
    /// The listener's panel row; absent for those that aren't shared any more, together.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub name: Option<String>,
    pub traffic: Traffic,
}

/// What a user moved.
#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct UserUsage {
    pub id: String,
    pub name: String,
    pub total: Traffic,
    /// For each part of the time asked for, in order.
    pub points: Vec<Traffic>,
    /// The most used first.
    pub listeners: Vec<ListenerUsage>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct Usage {
    /// Whether shoes counts users' traffic: not every build does.
    pub counted: bool,
    /// When the first point begins, in Unix seconds.
    pub from: i64,
    /// How long a point is, in seconds.
    pub step: u32,
    /// Oldest first; those who moved nothing are left out.
    pub users: Vec<UserUsage>,
}

/// What every user, or `user`, moved in `span`. Holds no secret.
pub async fn read(
    hub: Hub<'_>,
    uncounted: &Uncounted,
    span: Span,
    user: Option<String>,
) -> Result<Usage, Error> {
    if span.step == 0 || !span.step.is_multiple_of(60) || span.step > MAX_STEP {
        return Err(Error::Unprocessable(
            "step must be a multiple of 60 seconds, and a year at most".into(),
        ));
    }
    if span.points == 0 || span.points > MAX_POINTS {
        return Err(Error::Unprocessable(format!(
            "points must be 1 to {MAX_POINTS}"
        )));
    }
    if !(0..=i64::from(u32::MAX)).contains(&span.from) {
        return Err(Error::Unprocessable("from must be Unix seconds".into()));
    }
    let people = users::all(hub.db).await?;
    if let Some(id) = &user
        && people.iter().all(|u| u.id != *id)
    {
        return Err(Error::NotFound);
    }
    let rows = live_rows(hub).await?;
    let listener = |mark: &str| rows.iter().find(|r| r.users.as_deref() == Some(mark));

    struct Sums {
        points: Vec<Traffic>,
        listeners: BTreeMap<Option<u32>, Bytes>,
        total: Bytes,
    }
    let mut by_user: HashMap<String, Sums> = HashMap::new();
    for moved in usage::read(hub.db, span, user).await? {
        let sums = by_user.entry(moved.user).or_insert_with(|| Sums {
            points: vec![Traffic::default(); span.points as usize],
            listeners: BTreeMap::new(),
            total: Bytes::default(),
        });
        let b = moved.bytes;
        sums.total.add(b);
        let of = listener(&moved.template).map(|r| r.id);
        sums.listeners.entry(of).or_default().add(b);
        if let Some(p) = sums.points.get_mut(moved.point as usize) {
            p.upload += b.upload;
            p.download += b.download;
        }
    }
    let users = people.into_iter().filter_map(|u| {
        let sums = by_user.remove(&u.id)?;
        let mut listeners: Vec<ListenerUsage> = sums
            .listeners
            .into_iter()
            .map(|(id, bytes)| ListenerUsage {
                id,
                name: rows
                    .iter()
                    .find(|r| Some(r.id) == id)
                    .and_then(|r| name_of(&r.entry)),
                traffic: bytes.into(),
            })
            .collect();
        listeners.sort_by_key(|l| std::cmp::Reverse(l.traffic.upload + l.traffic.download));
        Some(UserUsage {
            id: u.id,
            name: u.name,
            total: sums.total.into(),
            points: sums.points,
            listeners,
        })
    });
    Ok(Usage {
        counted: !uncounted.load(Ordering::Relaxed),
        from: span.from,
        step: span.step,
        users: users.collect(),
    })
}
