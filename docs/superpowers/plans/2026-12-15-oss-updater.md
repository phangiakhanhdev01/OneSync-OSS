# OneSync-OSS Windows Updates Implementation Plan

**Goal:** Ship manual signed Setup updates and notification-only Portable updates.

**Architecture:** Keep trust and installation in Rust, reuse the desktop service
and shadcn primitives, extend existing release artifact checks.

**Spec:** [Windows updates](../specs/2026-12-15-oss-updater.md)

- [x] Test release eligibility and the sync/install exclusion in Rust; implement
  the new updater commands and ensure default builds have no update channel.
- [x] Test the About flow for Setup confirmation, Portable, invalid/absent update
  and failures; build the UI against the desktop service.
- [x] Test signed asset staging and stable feed generation; wire tag-only signing
  and record the signing setup in RELEASING.md.
- [x] Run frontend and Rust checks. Verify the release asset fixture without
  publishing and distinguish it from a real signed upgrade in VMware.
