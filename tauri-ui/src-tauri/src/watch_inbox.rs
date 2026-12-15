use notify::{Event, EventKind};
use std::{
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};

/// Reconciliation reads the whole tree, so individual paths need not queue.
pub(super) enum WatchSignal {
    Changed,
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
            Ok(_) => WatchSignal::Changed,
            Err(error) => WatchSignal::Error(error),
        };
        let mut pending = self
            .0
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // Retain one signal, and never let ordinary events hide a watcher error.
        if pending.is_none()
            || matches!(
                (&*pending, &signal),
                (Some(WatchSignal::Changed), WatchSignal::Error(_))
            )
        {
            *pending = Some(signal);
            self.0.ready.notify_one();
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
            Some(WatchSignal::Changed)
        ));
        assert!(inbox.recv_timeout(Duration::ZERO).is_none());
        inbox.observe(Ok(Event::new(EventKind::Any)));
        assert!(matches!(
            inbox.recv_timeout(Duration::ZERO),
            Some(WatchSignal::Changed)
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
            Some(WatchSignal::Changed)
        ));
    }
}
