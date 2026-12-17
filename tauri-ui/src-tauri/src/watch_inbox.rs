use notify::{Event, EventKind};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};

/// Bound both the native queue and the burst collected by the worker.
/// When precision is lost, reconcile everything rather than drop a change.
const MAX_PATHS: usize = 256;

#[derive(Default, Debug)]
pub(super) enum Changes {
    #[default]
    All,
    Paths(HashSet<PathBuf>),
}

impl Changes {
    pub(super) fn merge(&mut self, other: Self) {
        if let (Self::Paths(paths), Self::Paths(more)) = (&mut *self, other) {
            paths.extend(more);
            if paths.len() <= MAX_PATHS {
                return;
            }
        }
        *self = Self::All;
    }
}

pub(super) enum WatchSignal {
    Changed(Changes),
    Error(notify::Error),
}

#[derive(Clone, Default)]
pub(super) struct WatchInbox(Arc<InboxState>);

#[derive(Default)]
struct InboxState {
    pending: Mutex<Option<WatchSignal>>,
    ready: Condvar,
}

impl WatchInbox {
    pub(super) fn observe(&self, event: notify::Result<Event>) {
        let signal = match event {
            Ok(event) if matches!(event.kind, EventKind::Access(_)) && !event.need_rescan() => {
                return;
            }
            Ok(event)
                if !event.need_rescan()
                    && !event.paths.is_empty()
                    && event.paths.len() <= MAX_PATHS
                    && matches!(
                        event.kind,
                        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                    ) =>
            {
                WatchSignal::Changed(Changes::Paths(event.paths.into_iter().collect()))
            }
            Ok(_) => WatchSignal::Changed(Changes::All),
            Err(error) => WatchSignal::Error(error),
        };
        let mut pending = self
            .0
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        match (&mut *pending, signal) {
            (Some(WatchSignal::Error(_)), _) => {}
            (Some(WatchSignal::Changed(current)), WatchSignal::Changed(more)) => {
                current.merge(more)
            }
            (_, next) => {
                *pending = Some(next);
                self.0.ready.notify_one();
            }
        }
    }

    pub(super) fn recv_timeout(&self, timeout: Duration) -> Option<WatchSignal> {
        let pending = self
            .0
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let (mut pending, _) = self
            .0
            .ready
            .wait_timeout_while(pending, timeout, |pending| pending.is_none())
            .unwrap_or_else(|error| error.into_inner());
        pending.take()
    }

    pub(super) fn clear(&self) {
        self.0
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, Flag};

    #[test]
    fn pending_changes_are_coalesced_and_the_next_scan_gets_new_changes() {
        let inbox = WatchInbox::default();
        for _ in 0..50_000 {
            inbox.observe(Ok(Event::new(EventKind::Any)));
        }
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::All))
        ));
        assert!(inbox.recv_timeout(Duration::ZERO).is_none());
        inbox.observe(Ok(Event::new(EventKind::Any)));
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::All))
        ));
    }

    #[test]
    fn distinct_paths_are_bounded_and_rescans_win() {
        let inbox = WatchInbox::default();
        let change = |i: usize| {
            Event::new(EventKind::Create(notify::event::CreateKind::File))
                .add_path(PathBuf::from(i.to_string()))
        };
        for i in [1, 1, 2] {
            inbox.observe(Ok(change(i)));
        }
        assert!(matches!(inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::Paths(paths))) if paths.len()==2));
        for i in 0..=MAX_PATHS {
            inbox.observe(Ok(change(i)));
        }
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::All))
        ));
        inbox.observe(Ok(change(1)));
        inbox.observe(Ok(change(2).set_flag(Flag::Rescan)));
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::All))
        ));
    }

    #[test]
    fn native_error_survives_pending_and_subsequent_changes() {
        let inbox = WatchInbox::default();
        inbox.observe(Ok(Event::new(EventKind::Any)));
        inbox.observe(Err(notify::Error::generic("fixture watch error")));
        inbox.observe(Ok(Event::new(EventKind::Any)));
        assert!(
            matches!(inbox.recv_timeout(Duration::ZERO), Some(WatchSignal::Error(error))
            if error.to_string().contains("fixture watch error"))
        );
        assert!(inbox.recv_timeout(Duration::ZERO).is_none());
    }

    #[test]
    fn access_is_ignored_unless_the_backend_requests_rescan() {
        let inbox = WatchInbox::default();
        inbox.observe(Ok(Event::new(EventKind::Access(AccessKind::Any))));
        assert!(inbox.recv_timeout(Duration::ZERO).is_none());
        inbox.observe(Ok(
            Event::new(EventKind::Access(AccessKind::Any)).set_flag(Flag::Rescan)
        ));
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed(Changes::All))
        ));
    }
}
