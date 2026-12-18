use std::collections::HashMap;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Extension, Path as RoutePath, Query, State};
use axum::http::header::{
    CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE, COOKIE, HOST, ORIGIN,
    SET_COOKIE,
};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use axum_server::Handle;
use axum_server::tls_rustls::RustlsConfig;
use futures_util::StreamExt;
use if_addrs::{IfAddr, get_if_addrs};
use mdns_sd::{DaemonEvent, IfKind, ServiceDaemon, ServiceInfo};
use rcgen::{
    BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer, KeyPair,
    KeyUsagePurpose,
};
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{Manager, State as TauriState};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, watch};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::history_store::{
    HistoryFilters, HistoryPage, HistoryQueryOptions, HistoryStore, file_name_from_path,
};
use crate::remote_accounts::{
    AccountRole, AccountStore, AccountStoreError, AccountSummary, CredentialVersion,
};
use crate::{
    AppInfo, ApplicationDataDirectory, ProfileCompareMode, ProfileConflictPolicy, ProfileMode,
    ProfileStatus, ProfileSummary, SettingsSnapshot, SyncProgressEvent, SyncRunRegistry,
    SyncStatsStore, profile_status_for_runtime, query_history_from_dir,
    read_profiles_checked_from_dir, read_settings_snapshot_from_dir,
};

const PAIRING_CODE_TTL: Duration = Duration::from_secs(5 * 60);
const SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const MAX_REMOTE_SESSIONS: usize = 512;
const MAX_GUEST_SESSIONS: usize = 32;
const MAX_SESSIONS_PER_ACCOUNT: usize = 16;
const SESSION_COOKIE_NAME: &str = "__Host-onesync_session";
const PAIRING_ATTEMPT_WINDOW: Duration = Duration::from_secs(5 * 60);
const MAX_PAIRING_ATTEMPTS: usize = 5;
const MAX_LOGIN_ATTEMPTS: usize = 10;
const LOGIN_ATTEMPT_WINDOW: Duration = Duration::from_secs(5 * 60);
const REGISTRATION_ATTEMPT_WINDOW: Duration = Duration::from_secs(60 * 60);
const MAX_REGISTRATIONS_PER_IP: usize = 5;
const MAX_TRACKED_CLIENT_IPS: usize = 1_024;
const MAX_CONCURRENT_PASSWORD_VERIFICATIONS: usize = 4;
const MAX_CONCURRENT_REGISTRATIONS: usize = 2;
const MAX_HISTORY_LIMIT: usize = 100;
const MAX_HISTORY_PAGE: usize = 100_000;
const MAX_REQUEST_BODY_BYTES: usize = 16 * 1024;
const REMOTE_ACCESS_HOST: &str = "onesync.local";
const REMOTE_ACCESS_SERVICE_TYPE: &str = "_https._tcp.local.";
const REMOTE_ACCESS_SERVICE_NAME: &str = "OneSync";
const REMOTE_ACCESS_PORT: u16 = 443;
const MDNS_CONFLICT_PROBE_WINDOW: Duration = Duration::from_millis(1_250);
const REMOTE_CA_DIRECTORY: &str = "remote-access-certificate";
const REMOTE_CA_CERTIFICATE_FILE: &str = "onesync-local-root-ca.pem";
const REMOTE_CA_PRIVATE_KEY_FILE: &str = "onesync-local-root-ca.key";
const REMOTE_CA_VALIDITY_DAYS: i64 = 3_650;
const REMOTE_SERVER_CERTIFICATE_VALIDITY_DAYS: i64 = 180;
const REMOTE_SERVER_CERTIFICATE_RENEWAL_INTERVAL: Duration = Duration::from_secs(90 * 24 * 60 * 60);
const REMOTE_SERVER_CERTIFICATE_RENEWAL_RETRY: Duration = Duration::from_secs(6 * 60 * 60);
const ONESYNC_LOGO: &[u8] = include_bytes!("../../../assets/brand/onesync.svg");
const CSP_NONCE_PLACEHOLDER: &str = "__ONESYNC_CSP_NONCE__";

#[derive(RustEmbed)]
#[folder = "remote-assets/"]
struct RemoteAssets;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RemoteAccessSnapshot {
    enabled: bool,
    url: Option<String>,
    pairing_code: Option<String>,
    pairing_code_expires_at: Option<String>,
    certificate_authority_fingerprint: Option<String>,
    certificate_authority_url: Option<String>,
    active_sessions: usize,
}

impl RemoteAccessSnapshot {
    pub(super) fn is_enabled(&self) -> bool {
        self.enabled
    }
}

#[derive(Clone, Default)]
pub(super) struct RemoteAccessManager(Arc<Mutex<ManagerState>>);

#[derive(Default)]
struct ManagerState {
    starting: bool,
    generation: u64,
    snapshot: RemoteAccessSnapshot,
    server_handle: Option<Handle<SocketAddr>>,
    mdns_registration: Option<MdnsRegistration>,
    certificate_renewal: Option<watch::Sender<bool>>,
    auth: Option<Arc<Mutex<PairingState>>>,
}

struct MdnsRegistration {
    daemon: ServiceDaemon,
    service_fullname: String,
}

#[derive(Clone)]
struct RemoteCspNonce(String);

impl RemoteCspNonce {
    fn generate() -> Self {
        Self(Uuid::new_v4().simple().to_string())
    }
}

impl Drop for MdnsRegistration {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.service_fullname);
        let _ = self.daemon.shutdown();
    }
}

#[derive(Default)]
struct PairingState {
    pairing_code: Option<String>,
    pairing_code_hash: Option<[u8; 32]>,
    pairing_code_expires: Option<Instant>,
    failed_pairings: HashMap<IpAddr, Vec<Instant>>,
    sessions: HashMap<[u8; 32], RemoteSession>,
    reserved_sessions: usize,
    failed_logins: HashMap<IpAddr, Vec<Instant>>,
    registration_attempts: HashMap<IpAddr, Vec<Instant>>,
}

#[derive(Clone)]
struct RemoteSession {
    expires_at: Instant,
    principal: SessionPrincipal,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum SessionPrincipal {
    Guest,
    Account {
        account_id: String,
        credential_version: CredentialVersion,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum RemoteRole {
    Guest,
    Administrator,
    StandardUser,
}

#[derive(Clone, Debug)]
struct AuthenticatedSession {
    principal: SessionPrincipal,
    identity: RemoteIdentity,
}

type AuthenticationResult<T> = Result<T, Box<Response>>;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteIdentity {
    role: RemoteRole,
    username: Option<String>,
    must_change_password: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteBootstrap {
    administrator_exists: bool,
    self_registration_enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteSessionResponse {
    identity: RemoteIdentity,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAccountSummary {
    #[serde(flatten)]
    account: AccountSummary,
    active_sessions: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAccountPage {
    items: Vec<RemoteAccountSummary>,
    total: usize,
    page: usize,
    limit: usize,
    total_pages: usize,
    first_item: usize,
    last_item: usize,
}

struct RemoteServerState {
    port: u16,
    app_handle: tauri::AppHandle,
    data_directory: PathBuf,
    host: String,
    certificate_authority_pem: String,
    auth: Arc<Mutex<PairingState>>,
    download_slots: Arc<Semaphore>,
    password_verification_slots: Arc<Semaphore>,
    registration_slots: Arc<Semaphore>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteProfile {
    id: String,
    name: String,
    mode: ProfileMode,
    compare_mode: ProfileCompareMode,
    conflict_policy: ProfileConflictPolicy,
    status: ProfileStatus,
    include_subfolders: bool,
    include_hidden: bool,
    auto_start: bool,
    #[serde(rename = "maxFileSizeMB")]
    max_file_size_mb: f64,
    max_concurrent_files: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteProgress {
    profile_name: String,
    scan_id: u64,
    phase: String,
    scanned: usize,
    processed: usize,
    total: usize,
    copied: usize,
    unchanged: usize,
    timestamp_updated: usize,
    skipped: usize,
    filtered: usize,
    oversized: usize,
    errors: usize,
    bytes_copied: u64,
    watchers_degraded: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteOverview {
    running_profiles: usize,
    total_profiles: usize,
    files_copied_today: usize,
    total_file_copies: usize,
    profiles: Vec<RemoteProfile>,
    progress: Vec<RemoteProgress>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteHistoryQuery {
    #[serde(alias = "query")]
    file_name_query: Option<String>,
    activity_query: Option<String>,
    activity_message_keys: Option<String>,
    profile_id: Option<String>,
    include_unassigned: Option<bool>,
    level: Option<String>,
    from: Option<String>,
    to: Option<String>,
    min_bytes: Option<i64>,
    max_bytes: Option<i64>,
    sort_key: Option<String>,
    sort_direction: Option<String>,
    page: Option<usize>,
    limit: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteHostPreferences {
    theme: String,
    language: Option<String>,
    format_locale: Option<String>,
    launch_at_login: bool,
    start_in_tray: bool,
    notifications_enabled: bool,
    remote_access_enabled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteApplication {
    application: AppInfo,
    host_preferences: RemoteHostPreferences,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteHistoryItem {
    event_id: String,
    time: Option<String>,
    profile_name: Option<String>,
    level: Option<String>,
    operation: Option<String>,
    message_key: Option<String>,
    file_name: Option<String>,
    bytes: Option<u64>,
    copied: Option<u64>,
    skipped: Option<u64>,
    errors: Option<u64>,
    downloadable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteHistoryResponse {
    items: Vec<RemoteHistoryItem>,
    total: usize,
    files: usize,
    bytes: f64,
    issues: usize,
    page: usize,
    limit: usize,
    total_pages: usize,
    first_item: usize,
    last_item: usize,
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoginRequest {
    username: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterRequest {
    username: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAccountRequest {
    username: String,
    password: String,
    role: AccountRole,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAccountRequest {
    role: Option<AccountRole>,
    enabled: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetAccountPasswordRequest {
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordRequest {
    current_password: String,
    new_password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistrationSettingRequest {
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAccountQuery {
    query: Option<String>,
    role: Option<AccountRole>,
    page: Option<usize>,
    limit: Option<usize>,
}

#[derive(Serialize)]
struct ApiError {
    error: &'static str,
}

impl RemoteAccessManager {
    pub(super) fn snapshot(&self) -> RemoteAccessSnapshot {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        refresh_snapshot_from_auth(&mut state);
        state.snapshot.clone()
    }

    pub(super) async fn start(
        &self,
        app_handle: tauri::AppHandle,
        data_directory: PathBuf,
    ) -> Result<RemoteAccessSnapshot, String> {
        let generation = {
            let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
            if state.snapshot.enabled {
                refresh_snapshot_from_auth(&mut state);
                return Ok(state.snapshot.clone());
            }
            if state.starting {
                return Err("remote_access_starting".to_string());
            }
            state.starting = true;
            state.generation = state.generation.wrapping_add(1);
            state.generation
        };

        let result = self
            .start_server(app_handle, data_directory, generation)
            .await;
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if state.generation == generation {
            state.starting = false;
        }
        match result {
            Ok((snapshot, auth, handle, mdns_registration, certificate_renewal)) => {
                if state.generation != generation {
                    handle.graceful_shutdown(Some(Duration::from_secs(1)));
                    let _ = certificate_renewal.send(true);
                    drop(mdns_registration);
                    return Err("remote_access_disabled".to_string());
                }
                state.snapshot = snapshot.clone();
                state.auth = Some(auth);
                state.server_handle = Some(handle);
                state.mdns_registration = Some(mdns_registration);
                state.certificate_renewal = Some(certificate_renewal);
                Ok(snapshot)
            }
            Err(error) => Err(error),
        }
    }

    async fn start_server(
        &self,
        app_handle: tauri::AppHandle,
        data_directory: PathBuf,
        generation: u64,
    ) -> Result<
        (
            RemoteAccessSnapshot,
            Arc<Mutex<PairingState>>,
            Handle<SocketAddr>,
            MdnsRegistration,
            watch::Sender<bool>,
        ),
        String,
    > {
        let ip = find_lan_ipv4()?;
        let listener = TcpListener::bind(SocketAddr::new(ip.into(), REMOTE_ACCESS_PORT))
            .map_err(|_| "remote_access_port_unavailable".to_string())?;
        listener
            .set_nonblocking(true)
            .map_err(|_| "remote_access_server_failed".to_string())?;
        let (mdns_registration, host) = register_remote_access_hostname(ip).await?;

        let certificate_authority = load_or_create_local_certificate_authority(&data_directory)?;
        let (server_certificate_pem, server_private_key_pem) =
            issue_remote_server_certificate(&host, IpAddr::V4(ip), &certificate_authority)?;
        let fingerprint = certificate_fingerprint_from_pem(&certificate_authority.certificate_pem)?;
        let certificate_chain_pem = format!(
            "{}\n{}",
            server_certificate_pem, certificate_authority.certificate_pem
        );
        // Rustls selects ring as the only enabled provider when building this config.
        let tls_config = RustlsConfig::from_pem(
            certificate_chain_pem.clone().into_bytes(),
            server_private_key_pem.clone().into_bytes(),
        )
        .await
        .map_err(|_| "remote_access_certificate_failed".to_string())?;

        let auth = Arc::new(Mutex::new(PairingState::default()));
        let (pairing_code, expires_at) = {
            let mut pairing = auth.lock().unwrap_or_else(|error| error.into_inner());
            pairing.rotate_code();
            (pairing.pairing_code.clone(), pairing.pairing_expiry_text())
        };
        let status_app = app_handle.clone();
        let state = Arc::new(RemoteServerState {
            port: REMOTE_ACCESS_PORT,
            app_handle,
            data_directory,
            host: host.clone(),
            certificate_authority_pem: certificate_authority.certificate_pem.clone(),
            auth: Arc::clone(&auth),
            download_slots: Arc::new(Semaphore::new(3)),
            password_verification_slots: Arc::new(Semaphore::new(
                MAX_CONCURRENT_PASSWORD_VERIFICATIONS,
            )),
            registration_slots: Arc::new(Semaphore::new(MAX_CONCURRENT_REGISTRATIONS)),
        });
        let router = remote_router(state);
        let handle = Handle::new();
        let renewal_tls_config = tls_config.clone();
        let server = axum_server::from_tcp_rustls(listener, tls_config)
            .map_err(|_| "remote_access_server_failed".to_string())?
            .handle(handle.clone())
            .serve(router.into_make_service_with_connect_info::<SocketAddr>());
        let manager = self.clone();
        let listener_task = tauri::async_runtime::spawn(server);
        tauri::async_runtime::spawn(async move {
            match listener_task.await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => log::error!("OneSync remote access server stopped: {error}"),
                Err(error) => log::error!("OneSync remote access listener task stopped: {error}"),
            }
            if manager.listener_finished(generation) {
                let registry = status_app.state::<SyncRunRegistry>();
                crate::refresh_tray(&status_app, &registry);
            }
        });

        let (certificate_renewal, mut stop_renewal) = watch::channel(false);
        let renewal_host = host.clone();
        let renewal_ip = IpAddr::V4(ip);
        tauri::async_runtime::spawn(async move {
            let mut next_attempt = REMOTE_SERVER_CERTIFICATE_RENEWAL_INTERVAL;
            loop {
                match tokio::time::timeout(next_attempt, stop_renewal.changed()).await {
                    Ok(Ok(())) if *stop_renewal.borrow() => break,
                    Ok(Ok(())) => continue,
                    Ok(Err(_)) => break,
                    Err(_) => {}
                }
                match issue_remote_server_certificate(
                    &renewal_host,
                    renewal_ip,
                    &certificate_authority,
                ) {
                    Ok((certificate_pem, private_key_pem)) => {
                        let chain_pem = format!(
                            "{}\n{}",
                            certificate_pem, certificate_authority.certificate_pem
                        );
                        match renewal_tls_config
                            .reload_from_pem(chain_pem.into_bytes(), private_key_pem.into_bytes())
                            .await
                        {
                            Ok(()) => {
                                next_attempt = REMOTE_SERVER_CERTIFICATE_RENEWAL_INTERVAL;
                                log::info!("OneSync remote server certificate renewed");
                            }
                            Err(error) => {
                                next_attempt = REMOTE_SERVER_CERTIFICATE_RENEWAL_RETRY;
                                log::error!(
                                    "OneSync remote server certificate renewal failed: {error}"
                                );
                            }
                        }
                    }
                    Err(error) => {
                        next_attempt = REMOTE_SERVER_CERTIFICATE_RENEWAL_RETRY;
                        log::error!("OneSync remote server certificate renewal failed: {error}");
                    }
                }
            }
        });

        Ok((
            RemoteAccessSnapshot {
                enabled: true,
                url: Some(remote_access_url(&host)),
                pairing_code,
                pairing_code_expires_at: expires_at,
                certificate_authority_fingerprint: Some(fingerprint),
                certificate_authority_url: Some(format!(
                    "{}onesync-root-ca.crt",
                    remote_access_url(&host)
                )),
                active_sessions: 0,
            },
            auth,
            handle,
            mdns_registration,
            certificate_renewal,
        ))
    }

    pub(super) fn stop(&self) -> RemoteAccessSnapshot {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        Self::clear_listener(&mut state);
        state.snapshot.clone()
    }

    fn listener_finished(&self, generation: u64) -> bool {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if state.generation != generation {
            return false;
        }
        Self::clear_listener(&mut state);
        true
    }

    fn clear_listener(state: &mut ManagerState) {
        state.generation = state.generation.wrapping_add(1);
        state.starting = false;
        if let Some(certificate_renewal) = state.certificate_renewal.take() {
            let _ = certificate_renewal.send(true);
        }
        if let Some(auth) = state.auth.take() {
            let mut auth = auth.lock().unwrap_or_else(|error| error.into_inner());
            auth.sessions.clear();
            auth.pairing_code = None;
            auth.pairing_code_hash = None;
            auth.pairing_code_expires = None;
        }
        if let Some(handle) = state.server_handle.take() {
            handle.graceful_shutdown(Some(Duration::from_secs(1)));
        }
        state.mdns_registration.take();
        state.snapshot = RemoteAccessSnapshot::default();
    }

    pub(super) fn refresh_pairing(&self) -> Result<RemoteAccessSnapshot, String> {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(auth) = state.auth.clone() else {
            return Err("remote_access_disabled".to_string());
        };
        {
            let mut auth = auth.lock().unwrap_or_else(|error| error.into_inner());
            auth.rotate_pairing_code();
        }
        refresh_snapshot_from_auth(&mut state);
        Ok(state.snapshot.clone())
    }

    pub(super) fn revoke_sessions(&self) -> Result<RemoteAccessSnapshot, String> {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(auth) = state.auth.clone() else {
            return Err("remote_access_disabled".to_string());
        };
        auth.lock()
            .unwrap_or_else(|error| error.into_inner())
            .revoke_sessions();
        refresh_snapshot_from_auth(&mut state);
        Ok(state.snapshot.clone())
    }

    pub(super) fn revoke_account_sessions(&self, account_id: &str) -> usize {
        let state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(auth) = state.auth.as_ref() else {
            return 0;
        };
        auth.lock()
            .unwrap_or_else(|error| error.into_inner())
            .revoke_account_sessions(account_id)
    }
}

fn refresh_snapshot_from_auth(state: &mut ManagerState) {
    let Some(auth) = state.auth.as_ref() else {
        return;
    };
    let mut auth = auth.lock().unwrap_or_else(|error| error.into_inner());
    auth.remove_expired_sessions();
    auth.refresh_code_if_expired();
    state.snapshot.pairing_code = auth.pairing_code.clone();
    state.snapshot.pairing_code_expires_at = auth.pairing_expiry_text();
    state.snapshot.active_sessions = auth.sessions.len();
}

impl SessionPrincipal {
    fn same_owner(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Guest, Self::Guest) => true,
            (Self::Account { account_id: a, .. }, Self::Account { account_id: b, .. }) => a == b,
            _ => false,
        }
    }

    fn session_limit(&self) -> usize {
        match self {
            Self::Guest => MAX_GUEST_SESSIONS,
            Self::Account { .. } => MAX_SESSIONS_PER_ACCOUNT,
        }
    }
}

// Reserve capacity before creating a persistent account. A successful registration
// must not later report failure just because other clients filled the session table.
struct RegistrationSessionSlot<'a> {
    auth: &'a Mutex<PairingState>,
    active: bool,
}

impl<'a> RegistrationSessionSlot<'a> {
    fn reserve(auth: &'a Mutex<PairingState>) -> Option<Self> {
        let mut state = auth.lock().unwrap_or_else(|e| e.into_inner());
        state.remove_expired_sessions();
        if state.sessions.len() + state.reserved_sessions >= MAX_REMOTE_SESSIONS {
            return None;
        }
        state.reserved_sessions += 1;
        Some(Self { auth, active: true })
    }

    fn finish(mut self, principal: SessionPrincipal, previous: Option<&str>) -> String {
        let mut state = self.auth.lock().unwrap_or_else(|e| e.into_inner());
        state.reserved_sessions -= 1;
        self.active = false;
        // The new account was just committed. Even if concurrent sign-ins raced
        // that commit, consume the reserved slot without evicting another owner.
        if let Some(previous) = previous {
            state.sessions.remove(&session_key(previous));
        }
        if state
            .sessions
            .values()
            .filter(|s| principal.same_owner(&s.principal))
            .count()
            >= principal.session_limit()
            && let Some(key) = state
                .sessions
                .iter()
                .filter(|(_, s)| principal.same_owner(&s.principal))
                .min_by_key(|(_, s)| s.expires_at)
                .map(|(key, _)| *key)
        {
            state.sessions.remove(&key);
        }
        state.insert_session(principal)
    }
}

impl Drop for RegistrationSessionSlot<'_> {
    fn drop(&mut self) {
        if self.active {
            self.auth
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reserved_sessions -= 1;
        }
    }
}

impl PairingState {
    fn rotate_code(&mut self) {
        let raw = uuid::Uuid::new_v4().simple().to_string()[..12].to_ascii_uppercase();
        self.pairing_code_hash = Some(Sha256::digest(raw.as_bytes()).into());
        self.pairing_code = Some(format!("{}-{}-{}", &raw[..4], &raw[4..8], &raw[8..12]));
        self.pairing_code_expires = Some(Instant::now() + PAIRING_CODE_TTL);
    }

    fn rotate_pairing_code(&mut self) {
        self.failed_pairings.clear();
        self.rotate_code();
    }

    fn refresh_code_if_expired(&mut self) -> bool {
        if self
            .pairing_code_expires
            .is_some_and(|expires| expires <= Instant::now())
        {
            self.rotate_pairing_code();
            return true;
        }
        false
    }

    fn revoke_sessions(&mut self) {
        self.sessions.clear();
        self.failed_logins.clear();
    }

    fn pairing_expiry_text(&self) -> Option<String> {
        self.pairing_code_expires.and_then(|expiry| {
            let remaining = expiry.saturating_duration_since(Instant::now());
            let time = time::OffsetDateTime::now_utc()
                + time::Duration::seconds(remaining.as_secs().min(i64::MAX as u64) as i64);
            time.format(&time::format_description::well_known::Rfc3339)
                .ok()
        })
    }

    fn remove_expired_sessions(&mut self) {
        let now = Instant::now();
        self.sessions.retain(|_, session| session.expires_at > now);
        prune_ip_attempts(&mut self.failed_pairings, now, PAIRING_ATTEMPT_WINDOW);
        prune_ip_attempts(&mut self.failed_logins, now, LOGIN_ATTEMPT_WINDOW);
        prune_ip_attempts(
            &mut self.registration_attempts,
            now,
            REGISTRATION_ATTEMPT_WINDOW,
        );
    }

    #[cfg(test)]
    fn pair(
        &mut self,
        supplied_code: &str,
        previous_session: Option<&str>,
    ) -> Result<String, PairError> {
        self.pair_from_ip(
            supplied_code,
            previous_session,
            IpAddr::V4(Ipv4Addr::LOCALHOST),
        )
    }

    fn pair_from_ip(
        &mut self,
        supplied_code: &str,
        previous_session: Option<&str>,
        ip: IpAddr,
    ) -> Result<String, PairError> {
        self.remove_expired_sessions();
        self.refresh_code_if_expired();
        if self
            .failed_pairings
            .get(&ip)
            .is_some_and(|attempts| attempts.len() >= MAX_PAIRING_ATTEMPTS)
        {
            return Err(PairError::RateLimited);
        }
        let normalized = supplied_code
            .chars()
            .filter(|character| *character != '-')
            .map(|character| character.to_ascii_uppercase())
            .collect::<String>();
        if normalized.len() != 12 || !normalized.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            record_ip_attempt(&mut self.failed_pairings, ip, Instant::now());
            return Err(PairError::InvalidCode);
        }
        let expected = self.pairing_code_hash.ok_or(PairError::InvalidCode)?;
        let actual: [u8; 32] = Sha256::digest(normalized.as_bytes()).into();
        let matches = actual
            .iter()
            .zip(expected.iter())
            .fold(0_u8, |difference, (left, right)| {
                difference | (left ^ right)
            })
            == 0;
        let not_expired = self
            .pairing_code_expires
            .is_some_and(|expires| expires > Instant::now());
        if !matches || !not_expired {
            record_ip_attempt(&mut self.failed_pairings, ip, Instant::now());
            if !not_expired {
                self.pairing_code = None;
                self.pairing_code_hash = None;
                self.pairing_code_expires = None;
            }
            return Err(PairError::InvalidCode);
        }

        self.failed_pairings.remove(&ip);
        self.create_session(SessionPrincipal::Guest, previous_session)
            .ok_or(PairError::SessionCapacity)
    }

    fn create_session(
        &mut self,
        principal: SessionPrincipal,
        previous_session: Option<&str>,
    ) -> Option<String> {
        self.remove_expired_sessions();
        let previous = previous_session
            .map(session_key)
            .filter(|key| self.sessions.contains_key(key));
        let owner_count = self
            .sessions
            .iter()
            .filter(|(key, session)| {
                Some(**key) != previous && principal.same_owner(&session.principal)
            })
            .count();
        if owner_count >= principal.session_limit()
            || (previous.is_none()
                && self.sessions.len() + self.reserved_sessions >= MAX_REMOTE_SESSIONS)
        {
            return None;
        }
        if let Some(key) = previous {
            self.sessions.remove(&key);
        }
        Some(self.insert_session(principal))
    }

    fn insert_session(&mut self, principal: SessionPrincipal) -> String {
        // Two independent UUIDv4 values provide more than 128 bits of entropy,
        // while the server stores only their SHA-256 verifier.
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        self.sessions.insert(
            session_key(&token),
            RemoteSession {
                expires_at: Instant::now() + SESSION_TTL,
                principal,
            },
        );
        token
    }

    fn session_for(&mut self, headers: &HeaderMap) -> Option<RemoteSession> {
        self.remove_expired_sessions();
        let key = session_key(session_token(headers)?);
        self.sessions.get(&key).cloned()
    }

    fn logout(&mut self, headers: &HeaderMap) {
        if let Some(token) = session_token(headers) {
            self.sessions.remove(&session_key(token));
        }
    }

    fn revoke_account_sessions(&mut self, account_id: &str) -> usize {
        self.remove_expired_sessions();
        let previous_count = self.sessions.len();
        self.sessions.retain(|_, session| {
            !matches!(
                &session.principal,
                SessionPrincipal::Account { account_id: id, .. } if id == account_id
            )
        });
        previous_count - self.sessions.len()
    }

    fn account_session_count(&mut self, account_id: &str) -> usize {
        self.remove_expired_sessions();
        self.sessions
            .values()
            .filter(|session| {
                matches!(
                    &session.principal,
                    SessionPrincipal::Account { account_id: id, .. } if id == account_id
                )
            })
            .count()
    }

    fn login_limited(&mut self, ip: IpAddr) -> bool {
        self.remove_expired_sessions();
        self.failed_logins
            .get(&ip)
            .is_some_and(|attempts| attempts.len() >= MAX_LOGIN_ATTEMPTS)
    }

    fn reserve_login_attempt(&mut self, ip: IpAddr) -> Option<Instant> {
        if self.login_limited(ip) {
            return None;
        }
        let time = Instant::now();
        record_ip_attempt(&mut self.failed_logins, ip, time);
        Some(time)
    }

    fn record_failed_login(&mut self, ip: IpAddr) {
        self.remove_expired_sessions();
        record_ip_attempt(&mut self.failed_logins, ip, Instant::now());
    }

    fn refund_login_attempt(&mut self, ip: IpAddr, time: Instant) {
        // A successful verification refunds one reservation, never other failures from a shared IP.
        // Equal timestamps represent interchangeable entries with exactly the same expiry.
        if let Some(attempts) = self.failed_logins.get_mut(&ip)
            && let Some(index) = attempts.iter().position(|attempt| *attempt == time)
        {
            attempts.remove(index);
            if attempts.is_empty() {
                self.failed_logins.remove(&ip);
            }
        }
    }

    fn registration_limited(&mut self, ip: IpAddr) -> bool {
        self.remove_expired_sessions();
        if self
            .registration_attempts
            .get(&ip)
            .is_some_and(|attempts| attempts.len() >= MAX_REGISTRATIONS_PER_IP)
        {
            return true;
        }
        record_ip_attempt(&mut self.registration_attempts, ip, Instant::now());
        false
    }
}

fn prune_ip_attempts(
    attempts_by_ip: &mut HashMap<IpAddr, Vec<Instant>>,
    now: Instant,
    window: Duration,
) {
    attempts_by_ip.retain(|_, attempts| {
        attempts.retain(|attempt| now.duration_since(*attempt) <= window);
        !attempts.is_empty()
    });
}

fn record_ip_attempt(
    attempts_by_ip: &mut HashMap<IpAddr, Vec<Instant>>,
    ip: IpAddr,
    attempt: Instant,
) {
    attempts_by_ip.entry(ip).or_default().push(attempt);
    if attempts_by_ip.len() > MAX_TRACKED_CLIENT_IPS
        && let Some(oldest_ip) = attempts_by_ip
            .iter()
            .min_by_key(|(_, attempts)| attempts.first().copied())
            .map(|(ip, _)| *ip)
    {
        attempts_by_ip.remove(&oldest_ip);
    }
}

#[derive(Clone, Copy, Debug)]
enum PairError {
    InvalidCode,
    SessionCapacity,
    RateLimited,
}

fn find_lan_ipv4() -> Result<Ipv4Addr, String> {
    if let Ok(socket) = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        && socket.connect((Ipv4Addr::new(1, 1, 1, 1), 53)).is_ok()
        && let Ok(address) = socket.local_addr()
        && let std::net::IpAddr::V4(address) = address.ip()
        && address.is_private()
    {
        return Ok(address);
    }

    let mut addresses = get_if_addrs()
        .map_err(|_| "remote_access_network_unavailable".to_string())?
        .into_iter()
        .filter_map(|interface| match interface.addr {
            IfAddr::V4(address)
                if address.ip.is_private()
                    && !address.ip.is_loopback()
                    && !address.ip.is_link_local() =>
            {
                Some((interface.name, address.ip))
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    addresses.sort_by(|left, right| left.0.cmp(&right.0).then(left.1.cmp(&right.1)));
    addresses
        .into_iter()
        .next()
        .map(|(_, address)| address)
        .ok_or_else(|| "remote_access_network_unavailable".to_string())
}

async fn register_remote_access_hostname(
    ip: Ipv4Addr,
) -> Result<(MdnsRegistration, String), String> {
    let daemon = ServiceDaemon::new().map_err(|error| {
        log::warn!("OneSync could not start LAN name discovery: {error}");
        "remote_access_mdns_unavailable".to_string()
    })?;
    let requested_hostname = format!("{REMOTE_ACCESS_HOST}.");
    let mut service = ServiceInfo::new(
        REMOTE_ACCESS_SERVICE_TYPE,
        REMOTE_ACCESS_SERVICE_NAME,
        &requested_hostname,
        IpAddr::V4(ip),
        REMOTE_ACCESS_PORT,
        &[("path", "/")][..],
    )
    .map_err(|error| {
        log::warn!("OneSync could not prepare its LAN name: {error}");
        "remote_access_mdns_failed".to_string()
    })?;
    service.set_interfaces(vec![IfKind::Addr(IpAddr::V4(ip))]);
    let service_fullname = service.get_fullname().to_string();
    let monitor = daemon.monitor().map_err(|error| {
        log::warn!("OneSync could not monitor LAN name conflicts: {error}");
        "remote_access_mdns_failed".to_string()
    })?;
    daemon.register(service).map_err(|error| {
        log::warn!("OneSync could not advertise its LAN name: {error}");
        "remote_access_mdns_failed".to_string()
    })?;
    let registration = MdnsRegistration {
        daemon,
        service_fullname,
    };
    let hostname = tauri::async_runtime::spawn_blocking(move || {
        resolved_remote_access_hostname(&monitor, &requested_hostname)
    })
    .await
    .map_err(|error| {
        log::warn!("OneSync could not finish LAN name discovery: {error}");
        "remote_access_mdns_failed".to_string()
    })?;

    Ok((registration, hostname))
}

fn resolved_remote_access_hostname(
    events: &mdns_sd::Receiver<DaemonEvent>,
    requested_hostname: &str,
) -> String {
    let mut hostname = requested_hostname.trim_end_matches('.').to_string();
    let deadline = Instant::now() + MDNS_CONFLICT_PROBE_WINDOW;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match events.recv_timeout(remaining) {
            Ok(DaemonEvent::NameChange(change)) => {
                apply_mdns_hostname_change(&mut hostname, &change.original, &change.new_name);
            }
            Ok(_) => {}
            Err(mdns_sd::RecvTimeoutError::Timeout | mdns_sd::RecvTimeoutError::Disconnected) => {
                break;
            }
        }
    }
    hostname
}

fn apply_mdns_hostname_change(hostname: &mut String, original: &str, new_name: &str) -> bool {
    if !original
        .trim_end_matches('.')
        .eq_ignore_ascii_case(hostname.as_str())
    {
        return false;
    }
    *hostname = new_name.trim_end_matches('.').to_string();
    true
}

fn remote_access_url(hostname: &str) -> String {
    format!("https://{hostname}/")
}

fn certificate_fingerprint(certificate: &[u8]) -> String {
    Sha256::digest(certificate)
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn certificate_fingerprint_from_pem(certificate_pem: &str) -> Result<String, String> {
    let (remaining, certificate) = x509_parser::pem::parse_x509_pem(certificate_pem.as_bytes())
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    if !remaining.is_empty() || certificate.label != "CERTIFICATE" {
        return Err("remote_access_certificate_failed".to_string());
    }
    Ok(certificate_fingerprint(&certificate.contents))
}

struct LocalCertificateAuthority {
    certificate_pem: String,
    private_key_pem: String,
}

fn load_or_create_local_certificate_authority(
    data_directory: &Path,
) -> Result<LocalCertificateAuthority, String> {
    load_or_create_certificate_authority_with_key_protection(
        data_directory,
        protect_private_key,
        unprotect_private_key,
    )
}

fn load_or_create_certificate_authority_with_key_protection(
    data_directory: &Path,
    protect_key: fn(&[u8]) -> std::io::Result<Vec<u8>>,
    unprotect_key: fn(&[u8]) -> std::io::Result<Vec<u8>>,
) -> Result<LocalCertificateAuthority, String> {
    let certificate_directory = data_directory.join(REMOTE_CA_DIRECTORY);
    let ca_error = || "remote_access_certificate_failed".to_string();
    fs::create_dir_all(data_directory).map_err(|_| ca_error())?;
    match fs::symlink_metadata(&certificate_directory) {
        Ok(metadata) if metadata.is_dir() => {
            restrict_certificate_directory(&certificate_directory).map_err(|_| ca_error())?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        _ => return Err(ca_error()),
    }

    let certificate_path = certificate_directory.join(REMOTE_CA_CERTIFICATE_FILE);
    let private_key_path = certificate_directory.join(REMOTE_CA_PRIVATE_KEY_FILE);
    let is_present = |path: &Path| match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(ca_error()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(ca_error()),
    };
    match (
        is_present(&certificate_path)?,
        is_present(&private_key_path)?,
    ) {
        (true, true) => {
            let certificate_pem = fs::read_to_string(&certificate_path).map_err(|_| ca_error())?;
            let encrypted_key = fs::read(&private_key_path).map_err(|_| ca_error())?;
            let key_bytes = unprotect_key(&encrypted_key).map_err(|_| ca_error())?;
            let private_key_pem = String::from_utf8(key_bytes).map_err(|_| ca_error())?;
            let key_pair = KeyPair::from_pem(&private_key_pem).map_err(|_| ca_error())?;
            if !local_ca_material_is_valid(&certificate_pem, &key_pair) {
                return Err(ca_error());
            }
            return Ok(LocalCertificateAuthority {
                certificate_pem,
                private_key_pem,
            });
        }
        (false, false) => {}
        // An existing trust identity may still be recoverable (e.g. from another Windows account).
        // Never rotate it implicitly, even if one of the two files is unreadable or missing.
        _ => return Err(ca_error()),
    }

    let (certificate_pem, private_key_pem) = create_local_certificate_authority()?;
    let encrypted_key = protect_key(private_key_pem.as_bytes())
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    persist_local_certificate_authority(data_directory, certificate_pem.as_bytes(), &encrypted_key)
        .map_err(|_| "remote_access_certificate_failed".to_string())?;

    Ok(LocalCertificateAuthority {
        certificate_pem,
        private_key_pem,
    })
}

fn create_local_certificate_authority() -> Result<(String, String), String> {
    let now = time::OffsetDateTime::now_utc();
    let mut parameters = CertificateParams::default();
    parameters
        .distinguished_name
        .push(DnType::CommonName, "OneSync Local Root CA");
    parameters.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    parameters.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    parameters.not_before = now - time::Duration::days(1);
    parameters.not_after = now + time::Duration::days(REMOTE_CA_VALIDITY_DAYS);

    let key_pair =
        KeyPair::generate().map_err(|_| "remote_access_certificate_failed".to_string())?;
    let certificate = parameters
        .self_signed(&key_pair)
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    Ok((certificate.pem(), key_pair.serialize_pem()))
}

fn issue_remote_server_certificate(
    host: &str,
    ip: IpAddr,
    certificate_authority: &LocalCertificateAuthority,
) -> Result<(String, String), String> {
    let now = time::OffsetDateTime::now_utc();
    let mut parameters = CertificateParams::new(vec![host.to_string(), ip.to_string()])
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    parameters.distinguished_name.push(DnType::CommonName, host);
    parameters.is_ca = IsCa::ExplicitNoCa;
    parameters.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    parameters.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    parameters.not_before = now - time::Duration::minutes(5);
    parameters.not_after = now + time::Duration::days(REMOTE_SERVER_CERTIFICATE_VALIDITY_DAYS);

    let issuer_key = KeyPair::from_pem(&certificate_authority.private_key_pem)
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    let issuer = Issuer::from_ca_cert_pem(&certificate_authority.certificate_pem, issuer_key)
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    let server_key =
        KeyPair::generate().map_err(|_| "remote_access_certificate_failed".to_string())?;
    let certificate = parameters
        .signed_by(&server_key, &issuer)
        .map_err(|_| "remote_access_certificate_failed".to_string())?;
    Ok((certificate.pem(), server_key.serialize_pem()))
}

fn local_ca_material_is_valid(certificate_pem: &str, key_pair: &KeyPair) -> bool {
    let Ok((remaining, pem)) = x509_parser::pem::parse_x509_pem(certificate_pem.as_bytes()) else {
        return false;
    };
    if !remaining.is_empty() || pem.label != "CERTIFICATE" {
        return false;
    }
    let Ok((remaining, certificate)) = x509_parser::parse_x509_certificate(&pem.contents) else {
        return false;
    };
    if !remaining.is_empty() {
        return false;
    }
    let Ok(Some(constraints)) = certificate.basic_constraints() else {
        return false;
    };
    let Ok(Some(key_usage)) = certificate.key_usage() else {
        return false;
    };
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    constraints.value.ca
        && key_usage.value.key_cert_sign()
        && certificate.subject() == certificate.issuer()
        && certificate.verify_signature(None).is_ok()
        && certificate
            .tbs_certificate
            .subject_pki
            .subject_public_key
            .data
            == key_pair.public_key_raw()
        && certificate.validity().not_before.timestamp() <= now
        && certificate.validity().not_after.timestamp() > now
}

fn persist_local_certificate_authority(
    data_directory: &Path,
    certificate: &[u8],
    encrypted_key: &[u8],
) -> std::io::Result<()> {
    let directory = data_directory.join(REMOTE_CA_DIRECTORY);
    let staged = data_directory.join(format!(".onesync-ca-init-{}", Uuid::new_v4()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(&staged)?;
    }
    #[cfg(not(unix))]
    fs::create_dir(&staged)?;
    let key = staged.join(REMOTE_CA_PRIVATE_KEY_FILE);
    let cert = staged.join(REMOTE_CA_CERTIFICATE_FILE);
    let result = (|| {
        write_private_material(&key, encrypted_key)?;
        write_private_material(&cert, certificate)?;
        // Older versions may leave an empty certificate directory on first-use failure.
        // Remove ONLY an empty directory; any existing identity or unknown contents win.
        match fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.is_dir() => fs::remove_dir(&directory)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err(std::io::ErrorKind::AlreadyExists.into()),
        }
        // Publish both files as one directory. Rename cannot replace a populated directory.
        fs::rename(&staged, &directory)
    })();
    if result.is_err() {
        let _ = fs::remove_file(cert);
        let _ = fs::remove_file(key);
        let _ = fs::remove_dir(staged);
    }
    result
}

fn write_private_material(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    std::io::Write::write_all(&mut file, contents)?;
    file.sync_all()
}

#[cfg(unix)]
fn restrict_certificate_directory(directory: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(directory, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn restrict_certificate_directory(_: &Path) -> std::io::Result<()> {
    // Windows OneSync data is inside the current user's profile; the private CA key is also
    // protected with DPAPI before it is written to disk.
    Ok(())
}

#[cfg(windows)]
fn protect_private_key(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[repr(C)]
    struct DataBlob {
        size: u32,
        data: *mut u8,
    }

    #[link(name = "Crypt32")]
    unsafe extern "system" {
        fn CryptProtectData(
            input: *const DataBlob,
            description: *const u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "Kernel32")]
    unsafe extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    let size = u32::try_from(bytes.len())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "key too large"))?;
    let input = DataBlob {
        size,
        data: bytes.as_ptr().cast_mut(),
    };
    let mut output = DataBlob {
        size: 0,
        data: null_mut(),
    };
    let succeeded = unsafe {
        CryptProtectData(
            &input,
            null(),
            null(),
            null_mut(),
            null_mut(),
            0x1,
            &mut output,
        )
    };
    if succeeded == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let protected =
        unsafe { std::slice::from_raw_parts(output.data, output.size as usize) }.to_vec();
    unsafe {
        LocalFree(output.data.cast::<c_void>());
    }
    Ok(protected)
}

#[cfg(windows)]
fn unprotect_private_key(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[repr(C)]
    struct DataBlob {
        size: u32,
        data: *mut u8,
    }

    #[link(name = "Crypt32")]
    unsafe extern "system" {
        fn CryptUnprotectData(
            input: *const DataBlob,
            description: *mut *mut u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "Kernel32")]
    unsafe extern "system" {
        fn LocalFree(memory: *mut c_void) -> *mut c_void;
    }

    let size = u32::try_from(bytes.len())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "key too large"))?;
    let input = DataBlob {
        size,
        data: bytes.as_ptr().cast_mut(),
    };
    let mut output = DataBlob {
        size: 0,
        data: null_mut(),
    };
    let succeeded = unsafe {
        CryptUnprotectData(
            &input,
            null_mut(),
            null(),
            null_mut(),
            null_mut(),
            0x1,
            &mut output,
        )
    };
    if succeeded == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let unprotected =
        unsafe { std::slice::from_raw_parts(output.data, output.size as usize) }.to_vec();
    unsafe {
        LocalFree(output.data.cast::<c_void>());
    }
    Ok(unprotected)
}

#[cfg(not(windows))]
fn protect_private_key(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    Ok(bytes.to_vec())
}

#[cfg(not(windows))]
fn unprotect_private_key(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    Ok(bytes.to_vec())
}

#[tauri::command]
pub(super) fn get_remote_access_status(
    manager: TauriState<'_, RemoteAccessManager>,
) -> RemoteAccessSnapshot {
    manager.snapshot()
}

fn remote_access_settings_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::InvalidData {
        "settings_invalid".to_string()
    } else {
        "settings_update_failed".to_string()
    }
}

#[tauri::command]
pub(super) async fn set_remote_access_enabled(
    app_handle: tauri::AppHandle,
    data_directory: TauriState<'_, ApplicationDataDirectory>,
    manager: TauriState<'_, RemoteAccessManager>,
    enabled: bool,
) -> Result<RemoteAccessSnapshot, String> {
    let directory = data_directory.0.clone();
    let was_enabled = manager.snapshot().enabled;
    let result = if enabled {
        let snapshot = manager.start(app_handle.clone(), directory.clone()).await?;
        if let Err(error) = crate::update_remote_access_preference_in_dir(&directory, true) {
            if !was_enabled {
                manager.stop();
                let sync_runs = app_handle.state::<SyncRunRegistry>();
                crate::refresh_tray(&app_handle, &sync_runs);
            }
            return Err(remote_access_settings_error(error));
        }
        Ok(snapshot)
    } else {
        let snapshot = manager.stop();
        if let Err(error) = crate::update_remote_access_preference_in_dir(&directory, false) {
            let sync_runs = app_handle.state::<SyncRunRegistry>();
            crate::refresh_tray(&app_handle, &sync_runs);
            return Err(remote_access_settings_error(error));
        }
        Ok(snapshot)
    };
    if result.is_ok() {
        let sync_runs = app_handle.state::<SyncRunRegistry>();
        crate::refresh_tray(&app_handle, &sync_runs);
    }
    result
}

#[tauri::command]
pub(super) fn refresh_remote_access_pairing(
    manager: TauriState<'_, RemoteAccessManager>,
) -> Result<RemoteAccessSnapshot, String> {
    manager.refresh_pairing()
}

#[tauri::command]
pub(super) fn revoke_remote_access_sessions(
    manager: TauriState<'_, RemoteAccessManager>,
) -> Result<RemoteAccessSnapshot, String> {
    manager.revoke_sessions()
}

fn remote_router(state: Arc<RemoteServerState>) -> Router {
    Router::new()
        .route("/", get(remote_index))
        .route(
            "/onesync-root-ca.crt",
            get(download_remote_certificate_authority),
        )
        .route("/app.js", get(remote_javascript))
        .route("/styles.css", get(remote_stylesheet))
        .route("/onesync.svg", get(remote_logo))
        .route("/chunks/{*path}", get(remote_chunk))
        .route("/assets/{*path}", get(remote_asset))
        .route("/api/bootstrap", get(get_remote_bootstrap))
        .route("/api/login", post(login_account))
        .route("/api/register", post(register_account))
        .route("/api/pair", post(pair_session))
        .route("/api/logout", post(logout_session))
        .route("/api/v1/session", get(get_remote_session))
        .route("/api/v1/overview", get(get_overview))
        .route("/api/v1/profiles", get(get_profiles))
        .route("/api/v1/application", get(get_application))
        .route("/api/v1/history", get(get_history))
        .route("/api/v1/account/password", put(change_own_password))
        .route(
            "/api/v1/accounts/settings/registration",
            put(set_registration_setting),
        )
        .route("/api/v1/accounts", get(list_accounts).post(create_account))
        .route(
            "/api/v1/accounts/{account_id}",
            patch(update_account).delete(delete_account),
        )
        .route(
            "/api/v1/accounts/{account_id}/password",
            post(reset_account_password),
        )
        .route(
            "/api/v1/accounts/{account_id}/sessions/revoke",
            post(revoke_account_sessions),
        )
        .route(
            "/api/v1/history/{event_id}/download",
            get(download_history_file),
        )
        .fallback(not_found)
        .with_state(Arc::clone(&state))
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            security_headers_and_origin,
        ))
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BODY_BYTES))
}

async fn security_headers_and_origin(
    State(state): State<Arc<RemoteServerState>>,
    mut request: Request<Body>,
    next: Next,
) -> Response {
    let nonce = RemoteCspNonce::generate();
    request.extensions_mut().insert(nonce.clone());
    let valid_host =
        request_host_matches(request.headers(), request.uri(), &state.host, state.port);
    let is_api = request.uri().path().starts_with("/api/");
    let must_check_origin = is_api
        && (request.method() != Method::GET && request.method() != Method::HEAD
            || request.headers().contains_key(ORIGIN));
    let valid_origin =
        !must_check_origin || request_origin_matches(request.headers(), &state.host, state.port);
    let mut response = if !valid_host {
        api_error(StatusCode::BAD_REQUEST, "invalid_host")
    } else if !valid_origin {
        api_error(StatusCode::FORBIDDEN, "invalid_origin")
    } else {
        next.run(request).await
    };
    let headers = response.headers_mut();
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("cache-control", HeaderValue::from_static("no-store"));
    let content_security_policy = content_security_policy(&nonce);
    headers.insert(
        "content-security-policy",
        HeaderValue::from_bytes(content_security_policy.as_bytes())
            .expect("generated CSP nonce must produce a valid header"),
    );
    response
}

fn content_security_policy(nonce: &RemoteCspNonce) -> String {
    format!(
        "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-{}'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        nonce.0
    )
}

fn inject_csp_nonce(index_html: &str, nonce: &RemoteCspNonce) -> Option<String> {
    (index_html.matches(CSP_NONCE_PLACEHOLDER).count() == 1)
        .then(|| index_html.replace(CSP_NONCE_PLACEHOLDER, &nonce.0))
}

fn remote_index_html(nonce: &RemoteCspNonce) -> Option<String> {
    let asset = RemoteAssets::get("index.html")?;
    let index_html = String::from_utf8(asset.data.into_owned()).ok()?;
    inject_csp_nonce(&index_html, nonce)
}

fn request_host_matches(
    headers: &HeaderMap,
    uri: &Uri,
    expected_host: &str,
    expected_port: u16,
) -> bool {
    // HTTP/2 carries the authority in `:authority`, which Hyper exposes through
    // the request URI and may not copy into the regular Host header.
    headers
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        .or_else(|| uri.authority().map(|authority| authority.as_str()))
        .is_some_and(|authority| authority_matches_host(authority, expected_host, expected_port))
}

fn request_origin_matches(headers: &HeaderMap, expected_host: &str, expected_port: u16) -> bool {
    headers
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .and_then(|origin| {
            let scheme = origin.get(..8)?;
            scheme
                .eq_ignore_ascii_case("https://")
                .then(|| origin.get(8..))
                .flatten()
        })
        .is_some_and(|authority| {
            !authority.is_empty()
                && !authority
                    .chars()
                    .any(|character| matches!(character, '/' | '?' | '#'))
                && authority_matches_host(authority, expected_host, expected_port)
        })
}

fn authority_matches_host(authority_text: &str, expected_host: &str, expected_port: u16) -> bool {
    let Ok(authority) = authority_text.parse::<axum::http::uri::Authority>() else {
        return false;
    };
    if authority.as_str().contains('@') || !authority.host().eq_ignore_ascii_case(expected_host) {
        return false;
    }
    match authority.port() {
        None => expected_port == REMOTE_ACCESS_PORT,
        Some(port) => port.as_str() == expected_port.to_string(),
    }
}

async fn remote_index(Extension(nonce): Extension<RemoteCspNonce>) -> Response {
    let Some(html) = remote_index_html(&nonce) else {
        log::error!("The embedded remote index is missing its CSP nonce placeholder.");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let mut response = Response::new(Body::from(html));
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    response
}

async fn download_remote_certificate_authority(
    State(state): State<Arc<RemoteServerState>>,
) -> Response {
    certificate_authority_download_response(&state.certificate_authority_pem)
}

fn certificate_authority_download_response(certificate_authority_pem: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "no-store")
        .header(CONTENT_TYPE, "application/x-x509-ca-cert")
        .header(
            CONTENT_DISPOSITION,
            "attachment; filename=\"onesync-local-root-ca.crt\"",
        )
        .body(Body::from(certificate_authority_pem.to_string()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn remote_javascript() -> Response {
    embedded_asset("app.js", "text/javascript; charset=utf-8")
}

async fn remote_stylesheet() -> Response {
    embedded_asset("styles.css", "text/css; charset=utf-8")
}

async fn remote_chunk(RoutePath(path): RoutePath<String>) -> Response {
    if path.is_empty()
        || path
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    embedded_asset(&format!("chunks/{path}"), "text/javascript; charset=utf-8")
}

async fn remote_asset(RoutePath(path): RoutePath<String>) -> Response {
    if path.is_empty()
        || path.contains('\\')
        || path
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return StatusCode::NOT_FOUND.into_response();
    }

    let content_type = match Path::new(&path)
        .extension()
        .and_then(|extension| extension.to_str())
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    embedded_asset(&format!("assets/{path}"), content_type)
}

async fn remote_logo() -> Response {
    let mut response = Response::new(Body::from(ONESYNC_LOGO));
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("image/svg+xml"));
    response
}

fn embedded_asset(path: &str, content_type: &'static str) -> Response {
    let Some(asset) = RemoteAssets::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::new(Body::from(asset.data.into_owned()));
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn not_found() -> Response {
    api_error(StatusCode::NOT_FOUND, "not_found")
}

async fn get_remote_bootstrap(State(state): State<Arc<RemoteServerState>>) -> Response {
    let directory = state.data_directory.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || AccountStore::new(&directory).status()).await;
    let Ok(Ok(status)) = result else {
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        );
    };
    Json(RemoteBootstrap {
        administrator_exists: status.administrator_exists,
        self_registration_enabled: status.self_registration_enabled,
    })
    .into_response()
}

fn spawn_password_work<T: Send + 'static>(
    permit: OwnedSemaphorePermit,
    work: impl FnOnce() -> T + Send + 'static,
) -> tauri::async_runtime::JoinHandle<T> {
    tauri::async_runtime::spawn_blocking(move || {
        // Keep the slot until work ends, even if the request is cancelled.
        let _permit = permit;
        work()
    })
}

async fn login_account(
    State(state): State<Arc<RemoteServerState>>,
    ConnectInfo(address): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<LoginRequest>,
) -> Response {
    let ip = address.ip();
    let Ok(login_permit) = Arc::clone(&state.password_verification_slots).try_acquire_owned()
    else {
        return api_error(StatusCode::TOO_MANY_REQUESTS, "account_login_rate_limited");
    };
    let Some(reservation) = state
        .auth
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .reserve_login_attempt(ip)
    else {
        return api_error(StatusCode::TOO_MANY_REQUESTS, "account_login_rate_limited");
    };

    let directory = state.data_directory.clone();
    let result = spawn_password_work(login_permit, move || {
        AccountStore::new(&directory).authenticate(&payload.username, &payload.password)
    })
    .await;
    let account = match result {
        Ok(Ok(Some(account))) => account,
        Ok(Ok(None)) => return api_error(StatusCode::UNAUTHORIZED, "account_credentials_invalid"),
        Ok(Err(error)) => return account_store_error_response(error),
        Err(_) => {
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "account_store_unavailable",
            );
        }
    };

    let token = {
        let mut auth = state.auth.lock().unwrap_or_else(|error| error.into_inner());
        auth.refund_login_attempt(ip, reservation);
        auth.create_session(
            SessionPrincipal::Account {
                account_id: account.id,
                credential_version: account.credential_version,
            },
            session_token(&headers),
        )
    };
    match token {
        Some(token) => session_created_response(&token),
        None => session_capacity_response(),
    }
}

fn session_capacity_response() -> Response {
    api_error(StatusCode::SERVICE_UNAVAILABLE, "session_capacity_reached")
}

async fn register_account(
    State(state): State<Arc<RemoteServerState>>,
    ConnectInfo(address): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<RegisterRequest>,
) -> Response {
    let ip = address.ip();
    let Ok(registration_permit) = Arc::clone(&state.registration_slots).try_acquire_owned() else {
        return api_error(
            StatusCode::TOO_MANY_REQUESTS,
            "account_registration_rate_limited",
        );
    };
    {
        let mut auth = state.auth.lock().unwrap_or_else(|error| error.into_inner());
        if auth.login_limited(ip) {
            return api_error(
                StatusCode::TOO_MANY_REQUESTS,
                "account_registration_rate_limited",
            );
        }
        if auth.registration_limited(ip) {
            return api_error(
                StatusCode::TOO_MANY_REQUESTS,
                "account_registration_rate_limited",
            );
        }
    }

    let Some(slot) = RegistrationSessionSlot::reserve(&state.auth) else {
        return session_capacity_response();
    };
    let directory = state.data_directory.clone();
    let result = spawn_password_work(registration_permit, move || {
        AccountStore::new(&directory).register_standard_user(&payload.username, &payload.password)
    })
    .await;
    let account = match result {
        Ok(Ok(account)) => account,
        Ok(Err(AccountStoreError::StoreUnavailable | AccountStoreError::PasswordHashFailed))
        | Err(_) => {
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "account_store_unavailable",
            );
        }
        Ok(Err(
            AccountStoreError::RegistrationDisabled | AccountStoreError::AdministratorRequired,
        )) => {
            return api_error(StatusCode::FORBIDDEN, "account_registration_closed");
        }
        Ok(Err(AccountStoreError::RegistrationLimitReached)) => {
            return api_error(StatusCode::CONFLICT, "account_registration_limit_reached");
        }
        Ok(Err(_)) => {
            state
                .auth
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .record_failed_login(ip);
            return api_error(StatusCode::BAD_REQUEST, "account_registration_failed");
        }
    };

    let token = slot.finish(
        SessionPrincipal::Account {
            account_id: account.id,
            credential_version: account.credential_version,
        },
        session_token(&headers),
    );
    session_created_response(&token)
}

fn session_created_response(token: &str) -> Response {
    let mut response = Json(serde_json::json!({ "authenticated": true })).into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, session_cookie_value(token));
    response
}

async fn get_remote_session(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
) -> Response {
    match authenticate_request(&state, &headers).await {
        Ok(session) => Json(RemoteSessionResponse {
            identity: session.identity,
        })
        .into_response(),
        Err(response) => *response,
    }
}

async fn list_accounts(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    Query(query): Query<RemoteAccountQuery>,
) -> Response {
    if let Err(response) = authenticate_administrator(&state, &headers).await {
        return *response;
    }
    let directory = state.data_directory.clone();
    let search = query.query;
    let role = query.role;
    let page = query.page.unwrap_or(1);
    let limit = query.limit.unwrap_or(25);
    let result = tauri::async_runtime::spawn_blocking(move || {
        AccountStore::new(&directory).list_accounts(search.as_deref(), role, page, limit)
    })
    .await;
    let Ok(Ok(page)) = result else {
        return api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        );
    };
    let items = {
        let mut auth = state.auth.lock().unwrap_or_else(|error| error.into_inner());
        page.items
            .into_iter()
            .map(|account| {
                let active_sessions = auth.account_session_count(&account.id);
                RemoteAccountSummary {
                    account,
                    active_sessions,
                }
            })
            .collect()
    };
    Json(RemoteAccountPage {
        items,
        total: page.total,
        page: page.page,
        limit: page.limit,
        total_pages: page.total_pages,
        first_item: page.first_item,
        last_item: page.last_item,
    })
    .into_response()
}

async fn create_account(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    Json(payload): Json<CreateAccountRequest>,
) -> Response {
    if let Err(response) = authenticate_administrator(&state, &headers).await {
        return *response;
    }
    let Ok(permit) = Arc::clone(&state.password_verification_slots).try_acquire_owned() else {
        return api_error(StatusCode::TOO_MANY_REQUESTS, "account_password_work_busy");
    };
    let directory = state.data_directory.clone();
    let result = spawn_password_work(permit, move || {
        AccountStore::new(&directory).create_account(
            &payload.username,
            &payload.password,
            payload.role,
            true,
        )
    })
    .await;
    match result {
        Ok(Ok(account)) => Json(account).into_response(),
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn update_account(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    RoutePath(account_id): RoutePath<String>,
    Json(payload): Json<UpdateAccountRequest>,
) -> Response {
    let session = match authenticate_administrator(&state, &headers).await {
        Ok(session) => session,
        Err(response) => return *response,
    };
    if matches!(&session.principal, SessionPrincipal::Account { account_id: id, .. } if id == &account_id)
    {
        return api_error(StatusCode::CONFLICT, "current_account_cannot_be_managed");
    }
    if payload.role.is_none() && payload.enabled.is_none() {
        return api_error(StatusCode::BAD_REQUEST, "account_update_empty");
    }
    let directory = state.data_directory.clone();
    let role = payload.role;
    let enabled = payload.enabled;
    let update_id = account_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        AccountStore::new(&directory).update_account(&update_id, role, enabled)
    })
    .await;
    match result {
        Ok(Ok(account)) => {
            state
                .auth
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .revoke_account_sessions(&account_id);
            Json(account).into_response()
        }
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn delete_account(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    RoutePath(account_id): RoutePath<String>,
) -> Response {
    let session = match authenticate_administrator(&state, &headers).await {
        Ok(session) => session,
        Err(response) => return *response,
    };
    if matches!(&session.principal, SessionPrincipal::Account { account_id: id, .. } if id == &account_id)
    {
        return api_error(StatusCode::CONFLICT, "current_account_cannot_be_managed");
    }
    let directory = state.data_directory.clone();
    let delete_id = account_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        AccountStore::new(&directory).delete_account(&delete_id)
    })
    .await;
    match result {
        Ok(Ok(())) => {
            state
                .auth
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .revoke_account_sessions(&account_id);
            Json(serde_json::json!({ "deleted": true })).into_response()
        }
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn reset_account_password(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    RoutePath(account_id): RoutePath<String>,
    Json(payload): Json<ResetAccountPasswordRequest>,
) -> Response {
    let session = match authenticate_administrator(&state, &headers).await {
        Ok(session) => session,
        Err(response) => return *response,
    };
    if matches!(&session.principal, SessionPrincipal::Account { account_id: id, .. } if id == &account_id)
    {
        return api_error(StatusCode::CONFLICT, "use_self_password_change");
    }
    let Ok(permit) = Arc::clone(&state.password_verification_slots).try_acquire_owned() else {
        return api_error(StatusCode::TOO_MANY_REQUESTS, "account_password_work_busy");
    };
    let directory = state.data_directory.clone();
    let reset_id = account_id.clone();
    let result = spawn_password_work(permit, move || {
        AccountStore::new(&directory).reset_password(&reset_id, &payload.password)
    })
    .await;
    match result {
        Ok(Ok(())) => {
            state
                .auth
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .revoke_account_sessions(&account_id);
            Json(serde_json::json!({ "passwordReset": true })).into_response()
        }
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn revoke_account_sessions(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    RoutePath(account_id): RoutePath<String>,
) -> Response {
    if let Err(response) = authenticate_administrator(&state, &headers).await {
        return *response;
    }
    let active = state
        .auth
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .revoke_account_sessions(&account_id);
    Json(serde_json::json!({ "revokedSessions": active })).into_response()
}

async fn set_registration_setting(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    Json(payload): Json<RegistrationSettingRequest>,
) -> Response {
    if let Err(response) = authenticate_administrator(&state, &headers).await {
        return *response;
    }
    let directory = state.data_directory.clone();
    let enabled = payload.enabled;
    let result = tauri::async_runtime::spawn_blocking(move || {
        AccountStore::new(&directory).set_self_registration_enabled(enabled)
    })
    .await;
    match result {
        Ok(Ok(status)) => Json(RemoteBootstrap {
            administrator_exists: status.administrator_exists,
            self_registration_enabled: status.self_registration_enabled,
        })
        .into_response(),
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn change_own_password(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    Json(payload): Json<ChangePasswordRequest>,
) -> Response {
    let session = match authenticate_request(&state, &headers).await {
        Ok(session) => session,
        Err(response) => return *response,
    };
    let SessionPrincipal::Account {
        account_id,
        credential_version,
    } = &session.principal
    else {
        return api_error(StatusCode::FORBIDDEN, "account_required");
    };
    let Ok(permit) = Arc::clone(&state.password_verification_slots).try_acquire_owned() else {
        return api_error(
            StatusCode::TOO_MANY_REQUESTS,
            "account_password_change_busy",
        );
    };
    let directory = state.data_directory.clone();
    let change_id = account_id.clone();
    let expected_version = *credential_version;
    let result = spawn_password_work(permit, move || {
        AccountStore::new(&directory).change_password(
            &change_id,
            expected_version,
            &payload.current_password,
            &payload.new_password,
        )
    })
    .await;
    match result {
        Ok(Ok(credential_version)) => {
            let token = {
                let mut auth = state.auth.lock().unwrap_or_else(|error| error.into_inner());
                auth.revoke_account_sessions(account_id);
                auth.create_session(
                    SessionPrincipal::Account {
                        account_id: account_id.clone(),
                        credential_version,
                    },
                    None,
                )
            };
            // The password is committed even if the session was concurrently
            // revoked and the table then filled. Keep success distinct from login.
            let cookie = token
                .as_deref()
                .map(session_cookie_value)
                .unwrap_or_else(expired_session_cookie_value);
            let mut response = Json(serde_json::json!({ "passwordChanged": true })).into_response();
            response.headers_mut().insert(SET_COOKIE, cookie);
            response
        }
        Ok(Err(error)) => account_store_error_response(error),
        Err(_) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "account_store_unavailable",
        ),
    }
}

async fn authenticate_administrator(
    state: &RemoteServerState,
    headers: &HeaderMap,
) -> AuthenticationResult<AuthenticatedSession> {
    let session = authenticate_request(state, headers).await?;
    require_password_changed(&session)?;
    require_administrator(&session)?;
    Ok(session)
}

async fn pair_session(
    State(state): State<Arc<RemoteServerState>>,
    ConnectInfo(address): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(payload): Json<PairRequest>,
) -> Response {
    let mut auth = state.auth.lock().unwrap_or_else(|error| error.into_inner());
    match auth.pair_from_ip(payload.code.trim(), session_token(&headers), address.ip()) {
        Ok(token) => {
            let mut response = Json(serde_json::json!({ "paired": true })).into_response();
            response
                .headers_mut()
                .insert(SET_COOKIE, session_cookie_value(&token));
            response
        }
        Err(PairError::SessionCapacity) => session_capacity_response(),
        Err(PairError::InvalidCode) => api_error(StatusCode::UNAUTHORIZED, "pairing_code_invalid"),
        Err(PairError::RateLimited) => {
            api_error(StatusCode::TOO_MANY_REQUESTS, "pairing_rate_limited")
        }
    }
}

async fn logout_session(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
) -> Response {
    state
        .auth
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .logout(&headers);
    let mut response = Json(serde_json::json!({ "signedOut": true })).into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, expired_session_cookie_value());
    response
}

async fn get_overview(State(state): State<Arc<RemoteServerState>>, headers: HeaderMap) -> Response {
    if let Err(response) = authenticate_for_read(&state, &headers).await {
        return *response;
    }
    let directory = state.data_directory.clone();
    let result =
        tauri::async_runtime::spawn_blocking(move || read_profiles_checked_from_dir(&directory))
            .await;
    let Ok(Ok(profiles)) = result else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "data_unavailable");
    };

    let registry = state.app_handle.state::<SyncRunRegistry>();
    let mut profiles = profiles
        .into_iter()
        .map(|profile| {
            let is_running = registry.is_running(&profile.id);
            remote_profile(profile, is_running)
        })
        .collect::<Vec<_>>();
    profiles.sort_by_key(|profile| profile.name.to_lowercase());
    let profile_names = profiles
        .iter()
        .map(|profile| (profile.id.as_str(), profile.name.as_str()))
        .collect::<HashMap<_, _>>();
    let progress = registry
        .progress_snapshot()
        .into_iter()
        .map(|event| {
            let profile_name = profile_names.get(event.profile_id.as_str()).copied();
            remote_progress(event, profile_name)
        })
        .collect::<Vec<_>>();
    let running_profiles = profiles
        .iter()
        .filter(|profile| profile.status == ProfileStatus::Running)
        .count();
    let (files_today, total_files) = state.app_handle.state::<SyncStatsStore>().copy_counts();
    Json(RemoteOverview {
        running_profiles,
        total_profiles: profiles.len(),
        files_copied_today: files_today,
        total_file_copies: total_files,
        profiles,
        progress,
    })
    .into_response()
}

async fn get_profiles(State(state): State<Arc<RemoteServerState>>, headers: HeaderMap) -> Response {
    if let Err(response) = authenticate_for_read(&state, &headers).await {
        return *response;
    }
    let directory = state.data_directory.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        read_profiles_checked_from_dir(&directory).map_err(|_| ())
    })
    .await;
    let Ok(Ok(profiles)) = result else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "data_unavailable");
    };
    let registry = state.app_handle.state::<SyncRunRegistry>();
    let mut profiles = profiles
        .into_iter()
        .map(|profile| {
            let is_running = registry.is_running(&profile.id);
            remote_profile(profile, is_running)
        })
        .collect::<Vec<_>>();
    profiles.sort_by_key(|profile| profile.name.to_lowercase());
    Json(serde_json::json!({ "profiles": profiles })).into_response()
}

fn remote_profile(profile: ProfileSummary, is_running: bool) -> RemoteProfile {
    RemoteProfile {
        id: profile.id.clone(),
        name: profile.name,
        mode: profile.mode,
        compare_mode: profile.compare_mode,
        conflict_policy: profile.conflict_policy,
        status: profile_status_for_runtime(profile.status, is_running),
        include_subfolders: profile.include_subfolders,
        include_hidden: profile.include_hidden,
        auto_start: profile.auto_start,
        max_file_size_mb: profile.max_file_size_mb,
        max_concurrent_files: profile.max_concurrent_files,
    }
}

async fn get_application(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(response) = authenticate_for_read(&state, &headers).await {
        return *response;
    }
    let directory = state.data_directory.clone();
    let portable = state.app_handle.state::<crate::PortableInstall>().0;
    let result =
        tauri::async_runtime::spawn_blocking(move || load_remote_application(&directory, portable))
            .await;
    match result {
        Ok(Ok(application)) => Json(application).into_response(),
        _ => api_error(StatusCode::INTERNAL_SERVER_ERROR, "data_unavailable"),
    }
}

fn load_remote_application(directory: &Path, portable: bool) -> std::io::Result<RemoteApplication> {
    let settings = read_settings_snapshot_from_dir(directory)?;
    Ok(remote_application(crate::app_info(portable), settings))
}

fn remote_application(application: AppInfo, settings: SettingsSnapshot) -> RemoteApplication {
    let mut application = application;
    application.release_notes.retain(|release| !release.draft);
    let launch_at_login =
        crate::effective_launch_at_login(settings.launch_at_login, application.portable);
    RemoteApplication {
        application,
        host_preferences: RemoteHostPreferences {
            theme: settings.theme,
            language: settings.language,
            format_locale: settings.format_locale,
            launch_at_login,
            start_in_tray: settings.start_in_tray,
            notifications_enabled: settings.notifications_enabled,
            remote_access_enabled: settings.remote_access_enabled,
        },
    }
}

fn remote_progress(event: SyncProgressEvent, profile_name: Option<&str>) -> RemoteProgress {
    RemoteProgress {
        profile_name: profile_name.unwrap_or("Unknown profile").to_string(),
        scan_id: event.scan_id,
        phase: format!("{:?}", event.phase).to_ascii_lowercase(),
        scanned: event.scanned,
        processed: event.processed,
        total: event.total,
        copied: event.copied,
        unchanged: event.unchanged,
        timestamp_updated: event.timestamp_updated,
        skipped: event.skipped,
        filtered: event.filtered,
        oversized: event.oversized,
        errors: event.errors,
        bytes_copied: event.bytes_copied,
        watchers_degraded: event.watchers_degraded,
    }
}

fn remote_history_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(20).clamp(1, MAX_HISTORY_LIMIT)
}

async fn get_history(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    Query(query): Query<RemoteHistoryQuery>,
) -> Response {
    if let Err(response) = authenticate_for_read(&state, &headers).await {
        return *response;
    }
    let page = query.page.unwrap_or(1).clamp(1, MAX_HISTORY_PAGE);
    let limit = remote_history_limit(query.limit);
    let query_is_too_long = [
        query.file_name_query.as_ref(),
        query.activity_query.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(|value| value.chars().count() > 256);
    let activity_message_keys = query
        .activity_message_keys
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .filter(|key| !key.is_empty() && key.len() <= 100)
        .take(64)
        .map(str::to_string)
        .collect::<Vec<_>>();
    if query_is_too_long
        || query
            .activity_message_keys
            .as_ref()
            .is_some_and(|value| value.len() > 1024)
    {
        return api_error(StatusCode::BAD_REQUEST, "history_query_invalid");
    }
    if query
        .level
        .as_deref()
        .is_some_and(|level| !matches!(level, "success" | "warning" | "error" | "info"))
    {
        return api_error(StatusCode::BAD_REQUEST, "history_filter_invalid");
    }
    if query.profile_id.as_ref().is_some_and(|profile_id| {
        profile_id.chars().count() > 128 || profile_id.chars().any(char::is_control)
    }) {
        return api_error(StatusCode::BAD_REQUEST, "history_filter_invalid");
    }
    if query
        .from
        .as_deref()
        .is_some_and(|date| !valid_history_date(date))
        || query
            .to
            .as_deref()
            .is_some_and(|date| !valid_history_date(date))
        || query
            .from
            .as_deref()
            .zip(query.to.as_deref())
            .is_some_and(|(from, to)| from > to)
        || query.min_bytes.is_some_and(|bytes| bytes < 0)
        || query.max_bytes.is_some_and(|bytes| bytes < 0)
        || query
            .min_bytes
            .zip(query.max_bytes)
            .is_some_and(|(min, max)| min > max)
    {
        return api_error(StatusCode::BAD_REQUEST, "history_filter_invalid");
    }
    if query.sort_key.as_deref().is_some_and(|sort_key| {
        !matches!(
            sort_key,
            "time" | "syncName" | "fileName" | "level" | "message" | "detail" | "bytes"
        )
    }) || query
        .sort_direction
        .as_deref()
        .is_some_and(|direction| !matches!(direction, "asc" | "desc"))
    {
        return api_error(StatusCode::BAD_REQUEST, "history_filter_invalid");
    }

    let directory = state.data_directory.clone();
    let filters = HistoryFilters {
        file_name_query: query
            .file_name_query
            .filter(|value| !value.trim().is_empty()),
        remote_activity_query: query
            .activity_query
            .filter(|value| !value.trim().is_empty()),
        localized_activity_message_keys: activity_message_keys,
        sync_id: query.profile_id.filter(|value| !value.trim().is_empty()),
        level: query.level,
        from: query.from,
        to: query.to,
        min_bytes: query.min_bytes,
        max_bytes: query.max_bytes,
        ..HistoryFilters::default()
    };
    let options = HistoryQueryOptions {
        page,
        limit,
        sort_key: Some(query.sort_key.unwrap_or_else(|| "time".to_string())),
        sort_direction: Some(query.sort_direction.unwrap_or_else(|| "desc".to_string())),
        include_unassigned: query.include_unassigned.unwrap_or(false),
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        query_history_from_dir(&directory, filters, options)
    })
    .await;
    let Ok(Ok(history)) = result else {
        return api_error(StatusCode::INTERNAL_SERVER_ERROR, "history_unavailable");
    };
    Json(remote_history_response(history)).into_response()
}

fn valid_history_date(value: &str) -> bool {
    let parts = value.split('-').collect::<Vec<_>>();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return false;
    }
    let Ok(year) = parts[0].parse::<i32>() else {
        return false;
    };
    let Ok(month) = parts[1].parse::<u8>() else {
        return false;
    };
    let Ok(day) = parts[2].parse::<u8>() else {
        return false;
    };
    let Ok(month) = time::Month::try_from(month) else {
        return false;
    };
    time::Date::from_calendar_date(year, month, day).is_ok()
}

fn remote_history_file_name(path: &str) -> Option<String> {
    // Imported history can come from another OS. Exclude drive/UNC roots before taking a leaf:
    // a share name, a drive label or a parent component is not a displayable file name.
    let separators = ['/', '\\'];
    let bytes = path.as_bytes();
    let path = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        &path[2..]
    } else {
        path
    };
    if path.starts_with(separators) && path[1..].starts_with(separators) {
        let mut parts = path.split(separators).filter(|part| !part.is_empty());
        let host = parts.next()?;
        let share = parts.next()?;
        if host == "?" && share.eq_ignore_ascii_case("UNC") {
            parts.next()?;
            parts.next()?;
        }
        parts.next()?;
    }
    file_name_from_path(path).filter(|name| name != "." && name != "..")
}

fn remote_history_response(history: HistoryPage) -> RemoteHistoryResponse {
    let items = history
        .items
        .into_iter()
        .filter_map(|item| {
            let event_id = item.get("eventId")?.as_str()?.to_string();
            let file_path = item.get("filePath").and_then(Value::as_str);
            let file_name = file_path.and_then(remote_history_file_name);
            let operation = json_string(&item, "operation");
            let level = json_string(&item, "level");
            let message_key = json_string(&item, "messageKey");
            let is_imported = item.get("isImported").and_then(Value::as_bool) == Some(true);
            let downloadable = !is_imported
                && operation.as_deref() == Some("copy")
                && level.as_deref() == Some("success")
                && matches!(message_key.as_deref(), Some("copiedFile" | "savedConflict"));
            Some(RemoteHistoryItem {
                event_id,
                time: json_string(&item, "time"),
                profile_name: json_string(&item, "syncName"),
                level,
                operation,
                message_key,
                file_name,
                bytes: item.get("bytes").and_then(Value::as_u64),
                copied: item.get("copied").and_then(Value::as_u64),
                skipped: item.get("skipped").and_then(Value::as_u64),
                errors: item.get("errors").and_then(Value::as_u64),
                downloadable,
            })
        })
        .collect();
    RemoteHistoryResponse {
        items,
        total: history.summary.events,
        files: history.summary.files,
        bytes: history.summary.bytes,
        issues: history.summary.issues,
        page: history.page,
        limit: history.limit,
        total_pages: history.total_pages,
        first_item: history.first_item,
        last_item: history.last_item,
    }
}

fn json_string(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

async fn download_history_file(
    State(state): State<Arc<RemoteServerState>>,
    headers: HeaderMap,
    RoutePath(event_id): RoutePath<String>,
) -> Response {
    if let Err(response) = authenticate_for_read(&state, &headers).await {
        return *response;
    }
    let Ok(permit) = Arc::clone(&state.download_slots).try_acquire_owned() else {
        return api_error(StatusCode::TOO_MANY_REQUESTS, "download_limit_reached");
    };
    let directory = state.data_directory.clone();
    let file =
        tauri::async_runtime::spawn_blocking(move || resolve_download_file(&directory, &event_id))
            .await;
    let Ok(Ok((file, file_name))) = file else {
        return api_error(StatusCode::NOT_FOUND, "file_unavailable");
    };

    history_file_response(file, &file_name, permit).await
}

async fn history_file_response(
    file: fs::File,
    file_name: &str,
    permit: OwnedSemaphorePermit,
) -> Response {
    let file = tokio::fs::File::from_std(file);
    let Ok(metadata) = file.metadata().await else {
        return api_error(StatusCode::NOT_FOUND, "file_unavailable");
    };
    if !metadata.is_file() {
        return api_error(StatusCode::NOT_FOUND, "file_unavailable");
    }

    let disposition = content_disposition(file_name);
    let media_type = mime_guess::from_path(file_name).first_raw();
    // The remote page uses same-origin blob URLs. Keep active web content as opaque downloads.
    let content_type = match media_type {
        Some("text/html" | "text/css" | "text/javascript" | "application/javascript") => {
            "application/octet-stream"
        }
        Some(media_type) if !media_type.ends_with("/xml") && !media_type.ends_with("+xml") => {
            media_type
        }
        _ => "application/octet-stream",
    };
    let mut response = Response::new(Body::from_stream(ReaderStream::new(file).map(
        move |chunk| {
            let _keep_download_slot = &permit;
            chunk
        },
    )));
    let response_headers = response.headers_mut();
    response_headers.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    if let Ok(value) = HeaderValue::from_str(&disposition) {
        response_headers.insert(CONTENT_DISPOSITION, value);
    }
    if let Ok(value) = HeaderValue::from_str(&metadata.len().to_string()) {
        response_headers.insert(CONTENT_LENGTH, value);
    }
    response_headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn resolve_download_file(directory: &Path, event_id: &str) -> std::io::Result<(fs::File, String)> {
    let store = HistoryStore::open(
        directory.join("history.sqlite"),
        directory.join("history.json"),
    )
    .map_err(std::io::Error::other)?;
    let Some((sync_id, file_path)) = store
        .downloadable_copied_file(event_id)
        .map_err(std::io::Error::other)?
    else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "recorded copy not found",
        ));
    };
    // Read paths and bindings from one checked snapshot, never merge two revisions.
    let settings: crate::LegacySettingsFile =
        serde_json::from_value(crate::read_settings_document(directory)?)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    crate::validate_legacy_settings(&settings)?;
    let profile = settings
        .syncs
        .into_iter()
        .flatten()
        .find(|profile| profile.id.as_deref() == Some(sync_id.as_str()))
        .ok_or(std::io::ErrorKind::NotFound)?;
    let roots = [
        profile.source.as_deref().map(Path::new),
        profile.destination.as_deref().map(Path::new),
    ];
    #[cfg(windows)]
    let ids = [
        profile.source_volume_id.as_deref(),
        profile.destination_volume_id.as_deref(),
    ];
    #[cfg(not(windows))]
    let ids = [None; 2];
    open_recorded_profile_file(
        Path::new(&file_path),
        roots
            .into_iter()
            .zip(ids)
            .filter_map(|(path, id)| Some((path?, id))),
    )
}

fn open_recorded_profile_file<'a>(
    path: &Path,
    roots: impl IntoIterator<Item = (&'a Path, Option<&'a str>)>,
) -> std::io::Result<(fs::File, String)> {
    if !path.is_absolute() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let path = std::path::absolute(path)?;
    for (root, _expected_volume) in roots {
        if !root.is_absolute() {
            continue;
        }
        let absolute = std::path::absolute(root)?;
        // Older History records may use the extended Windows spelling of a profile path.
        // Use the canonical root only to match that spelling, never to open the file.
        let canonical = fs::canonicalize(&absolute).ok();
        let relative = path.strip_prefix(&absolute).ok().or_else(|| {
            canonical
                .as_ref()
                .and_then(|root| path.strip_prefix(root).ok())
        });
        let Some(relative) = relative else {
            continue;
        };
        #[cfg(windows)]
        let binding = crate::volume_binding::DownloadBinding::from_saved(_expected_volume)?;
        let file = crate::file_boundary::open_file_in_root(&absolute, relative)?;
        // The handle returned here is exactly the one verified and later streamed.
        #[cfg(windows)]
        binding.verify(&file)?;
        let name = relative
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("download");
        return Ok((file, name.to_string()));
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::PermissionDenied,
        "recorded file is outside its profile folders",
    ))
}

fn content_disposition(file_name: &str) -> String {
    let fallback = file_name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_' | ' ') {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    let encoded = file_name
        .as_bytes()
        .iter()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'-' | b'_') {
                (*byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect::<String>();
    format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        if fallback.is_empty() {
            "download"
        } else {
            &fallback
        },
        encoded
    )
}

async fn authenticate_request(
    state: &RemoteServerState,
    headers: &HeaderMap,
) -> AuthenticationResult<AuthenticatedSession> {
    let Some(session) = state
        .auth
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .session_for(headers)
    else {
        return Err(Box::new(authentication_required_response()));
    };

    match session.principal {
        SessionPrincipal::Guest => Ok(AuthenticatedSession {
            principal: SessionPrincipal::Guest,
            identity: RemoteIdentity {
                role: RemoteRole::Guest,
                username: None,
                must_change_password: false,
            },
        }),
        SessionPrincipal::Account {
            account_id,
            credential_version,
        } => {
            let directory = state.data_directory.clone();
            let lookup_id = account_id.clone();
            let account = tauri::async_runtime::spawn_blocking(move || {
                AccountStore::new(&directory).get_enabled_account(&lookup_id)
            })
            .await
            .map_err(|_| {
                Box::new(api_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "account_store_unavailable",
                ))
            })?
            .map_err(|error| Box::new(account_store_error_response(error)))?;
            let Some(account) =
                account.filter(|account| account.credential_version == credential_version)
            else {
                state
                    .auth
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .logout(headers);
                return Err(Box::new(authentication_required_response()));
            };
            let role = match account.role {
                AccountRole::Administrator => RemoteRole::Administrator,
                AccountRole::StandardUser => RemoteRole::StandardUser,
            };
            Ok(AuthenticatedSession {
                principal: SessionPrincipal::Account {
                    account_id,
                    credential_version,
                },
                identity: RemoteIdentity {
                    role,
                    username: Some(account.username),
                    must_change_password: account.must_change_password,
                },
            })
        }
    }
}

async fn authenticate_for_read(
    state: &RemoteServerState,
    headers: &HeaderMap,
) -> AuthenticationResult<AuthenticatedSession> {
    let session = authenticate_request(state, headers).await?;
    require_password_changed(&session)?;
    Ok(session)
}

fn account_store_error_response(error: AccountStoreError) -> Response {
    let (status, code) = match error {
        AccountStoreError::InvalidUsername
        | AccountStoreError::InvalidPassword
        | AccountStoreError::InvalidQuery => (StatusCode::BAD_REQUEST, error.code()),
        AccountStoreError::AdministratorExists
        | AccountStoreError::DuplicateUsername
        | AccountStoreError::RegistrationLimitReached => (StatusCode::CONFLICT, error.code()),
        AccountStoreError::AdministratorRequired => (StatusCode::FORBIDDEN, error.code()),
        AccountStoreError::RegistrationDisabled => (StatusCode::FORBIDDEN, error.code()),
        AccountStoreError::AccountNotFound => (StatusCode::NOT_FOUND, error.code()),
        AccountStoreError::LastAdministrator => (StatusCode::CONFLICT, error.code()),
        AccountStoreError::InvalidCredentials => (StatusCode::UNAUTHORIZED, error.code()),
        AccountStoreError::StoreUnavailable | AccountStoreError::PasswordHashFailed => {
            (StatusCode::INTERNAL_SERVER_ERROR, error.code())
        }
    };
    api_error(status, code)
}

fn require_administrator(session: &AuthenticatedSession) -> AuthenticationResult<()> {
    if session.identity.role == RemoteRole::Administrator {
        Ok(())
    } else {
        Err(Box::new(api_error(
            StatusCode::FORBIDDEN,
            "administrator_required",
        )))
    }
}

fn require_password_changed(session: &AuthenticatedSession) -> AuthenticationResult<()> {
    if session.identity.must_change_password {
        Err(Box::new(api_error(
            StatusCode::FORBIDDEN,
            "password_change_required",
        )))
    } else {
        Ok(())
    }
}

fn session_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|cookie| {
            let (name, value) = cookie.trim().split_once('=')?;
            if name == SESSION_COOKIE_NAME && !value.is_empty() {
                Some(value)
            } else {
                None
            }
        })
}

fn session_key(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn session_cookie_value(token: &str) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE_NAME}={token}; Max-Age={}; Path=/; Secure; HttpOnly; SameSite=Lax",
        SESSION_TTL.as_secs()
    ))
    .expect("session tokens are safe cookie values")
}

fn expired_session_cookie_value() -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax"
    ))
    .expect("static cookie clearing attributes are valid")
}

fn authentication_required_response() -> Response {
    let mut response = api_error(StatusCode::UNAUTHORIZED, "authentication_required");
    response
        .headers_mut()
        .insert(SET_COOKIE, expired_session_cookie_value());
    response
}

fn api_error(status: StatusCode, code: &'static str) -> Response {
    (status, Json(ApiError { error: code })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LocalizedReleaseItems, LocalizedReleaseText, ReleaseNoteInfo};
    use axum::http::header::COOKIE;

    #[test]
    fn r6_remote_invalid_settings_do_not_produce_preferences() {
        let directory = std::env::temp_dir().join(format!("onesync-settings-{}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let path = crate::settings_file_path_for_dir(&directory);
        fs::write(&path, b"{").unwrap();
        assert!(load_remote_application(&directory, false).is_err());
        fs::write(path, br#"{"theme":"dark","remoteAccessEnabled":true}"#).unwrap();
        let host = load_remote_application(&directory, false)
            .unwrap()
            .host_preferences;
        assert!(host.remote_access_enabled);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn r6_remote_history_limits_match_storage_and_overview() {
        let directory = std::env::temp_dir().join(format!("onesync-page-{}", Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let store = HistoryStore::open(
            directory.join("history.sqlite"),
            directory.join("history.json"),
        )
        .unwrap();
        for row in 0..26 {
            store.insert(&serde_json::json!({"eventId": format!("event-{row}"), "time": "2026-01-01T00:00:00Z",
                "syncId": "profile", "level": "info", "messageKey": "syncStarted"})).unwrap();
        }
        drop(store);
        assert_eq!(remote_history_limit(None), 20);
        assert_eq!(remote_history_limit(Some(0)), 1);
        assert_eq!(remote_history_limit(Some(101)), 100);
        for limit in [1, 5, 20, 24, 25, 50, 100] {
            let page = query_history_from_dir(
                &directory,
                HistoryFilters::default(),
                HistoryQueryOptions {
                    page: 1,
                    limit: remote_history_limit(Some(limit)),
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(page.limit, limit);
            assert_eq!(page.items.len(), limit.min(26));
            assert_eq!(page.total_pages, 26usize.div_ceil(limit));
            assert_eq!(page.last_item, limit.min(26));
        }
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn r6_remote_completed_generation_cannot_clear_a_new_listener() {
        let manager = RemoteAccessManager::default();
        let (renewal, stopped) = watch::channel(false);
        {
            let mut state = manager.0.lock().unwrap();
            state.generation = 2;
            state.certificate_renewal = Some(renewal);
            state.snapshot.enabled = true;
            state.snapshot.active_sessions = 1;
        }
        assert!(!manager.listener_finished(1));
        assert!(!*stopped.borrow());
        assert!(manager.snapshot().is_enabled());
        assert!(manager.listener_finished(2));
        assert!(*stopped.borrow());
        let snapshot = manager.snapshot();
        assert!(!snapshot.is_enabled());
        assert_eq!(snapshot.active_sessions, 0);
        assert!(snapshot.url.is_none());
        assert!(!manager.listener_finished(2));
    }

    #[test]
    fn trust_invariants_unreadable_and_partial_identity_kept_intact() {
        let data = std::env::temp_dir().join(format!("onesync-ca-invariant-{}", Uuid::new_v4()));
        let directory = data.join(REMOTE_CA_DIRECTORY);
        fs::create_dir_all(&directory).unwrap();
        let cert = directory.join(REMOTE_CA_CERTIFICATE_FILE);
        let key = directory.join(REMOTE_CA_PRIVATE_KEY_FILE);
        let verify_load = || {
            let never_protect =
                |_: &[u8]| -> std::io::Result<Vec<u8>> { panic!("must not re-key") };
            let unavailable = |_: &[u8]| Err(std::io::Error::other("unavailable"));
            assert!(
                load_or_create_certificate_authority_with_key_protection(
                    &data,
                    never_protect,
                    unavailable
                )
                .is_err()
            );
        };
        fs::write(&cert, b"certificate fixture").unwrap();
        verify_load();
        assert_eq!(fs::read(&cert).unwrap(), b"certificate fixture");
        assert!(!key.exists());
        fs::write(&key, b"protected fixture").unwrap();
        verify_load();
        assert_eq!(fs::read(&cert).unwrap(), b"certificate fixture");
        assert_eq!(fs::read(&key).unwrap(), b"protected fixture");
        fs::remove_file(&cert).unwrap();
        verify_load();
        assert!(!cert.exists());
        assert_eq!(fs::read(&key).unwrap(), b"protected fixture");
        fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn trust_invariants_history_skips_volume_and_share_labels() {
        for path in [
            r"C:\",
            r"\\studio\media",
            r"\\?\UNC\studio\media\",
            ".",
            "..",
        ] {
            assert_eq!(remote_history_file_name(path), None);
        }
        for path in [
            r"C:photo.png",
            r"\\studio\media\photo.png",
            "/media/photo.png",
        ] {
            assert_eq!(remote_history_file_name(path).as_deref(), Some("photo.png"));
        }
    }

    #[test]
    fn trust_invariants_first_write_never_replaces_files() {
        let dir = std::env::temp_dir().join(format!("onesync-ca-publish-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let directory = dir.join(REMOTE_CA_DIRECTORY);
        fs::create_dir(&directory).unwrap();
        let cert = directory.join(REMOTE_CA_CERTIFICATE_FILE);
        let key = directory.join(REMOTE_CA_PRIVATE_KEY_FILE);
        persist_local_certificate_authority(&dir, b"public A", b"protected A").unwrap();
        assert!(persist_local_certificate_authority(&dir, b"public B", b"protected B").is_err());
        assert_eq!(fs::read(&cert).unwrap(), b"public A");
        assert_eq!(fs::read(&key).unwrap(), b"protected A");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn trust_invariants_concurrent_first_use_publishes_one_complete_identity() {
        let data = std::env::temp_dir().join(format!("onesync-ca-first-use-{}", Uuid::new_v4()));
        fs::create_dir(&data).unwrap();
        let ready = std::sync::Barrier::new(2);
        let publish = |cert, key| {
            ready.wait();
            persist_local_certificate_authority(&data, cert, key).is_ok()
        };
        let first_won = std::thread::scope(|scope| {
            let first = scope.spawn(|| publish(b"certificate A", b"key A"));
            let second = scope.spawn(|| publish(b"certificate B", b"key B"));
            let result = first.join().unwrap();
            assert_ne!(result, second.join().unwrap());
            result
        });
        let directory = data.join(REMOTE_CA_DIRECTORY);
        let cert = fs::read(directory.join(REMOTE_CA_CERTIFICATE_FILE)).unwrap();
        let key = fs::read(directory.join(REMOTE_CA_PRIVATE_KEY_FILE)).unwrap();
        assert_eq!(
            cert,
            if first_won {
                b"certificate A"
            } else {
                b"certificate B"
            }
        );
        assert_eq!(key, if first_won { b"key A" } else { b"key B" });
        assert_eq!(fs::read_dir(&data).unwrap().count(), 1);
        fs::remove_dir_all(&data).unwrap();
    }

    #[test]
    fn trust_invariants_refunds_are_scoped_to_one_reservation() {
        let mut state = PairingState::default();
        let address = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let pending = state.reserve_login_attempt(address).unwrap();
        let successful = state.reserve_login_attempt(address).unwrap();
        state.refund_login_attempt(address, successful);
        assert_eq!(state.failed_logins[&address], vec![pending]);
        state.refund_login_attempt(address, pending);
        assert!(!state.failed_logins.contains_key(&address));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires Windows current-user DPAPI access"]
    fn windows_dpapi_round_trips_certificate_authority_keys() {
        let (_, private_key) = create_local_certificate_authority().unwrap();
        let encrypted_key = protect_private_key(private_key.as_bytes()).unwrap();
        assert_ne!(encrypted_key, private_key.as_bytes());
        assert_eq!(
            unprotect_private_key(&encrypted_key).unwrap(),
            private_key.as_bytes()
        );
    }

    #[tokio::test]
    async fn remote_server_certificate_is_signed_by_a_persistent_ca_with_server_auth_and_short_validity()
     {
        let directory =
            std::env::temp_dir().join(format!("onesync-remote-certificate-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();

        // Exercise persistence independently of access to a Windows user's DPAPI profile.
        let reverse_test_key = |bytes: &[u8]| Ok(bytes.iter().rev().copied().collect());
        let load_authority = || {
            load_or_create_certificate_authority_with_key_protection(
                &directory,
                reverse_test_key,
                reverse_test_key,
            )
            .unwrap()
        };
        let authority = load_authority();
        let persisted_authority = load_authority();
        assert_eq!(
            authority.certificate_pem,
            persisted_authority.certificate_pem
        );
        assert_eq!(
            authority.private_key_pem,
            persisted_authority.private_key_pem
        );
        let key_path = directory
            .join(REMOTE_CA_DIRECTORY)
            .join(REMOTE_CA_PRIVATE_KEY_FILE);
        let stored_key = fs::read(key_path).unwrap();
        assert_ne!(stored_key, authority.private_key_pem.as_bytes());
        assert_eq!(
            reverse_test_key(&stored_key).unwrap(),
            authority.private_key_pem.as_bytes()
        );
        assert_eq!(
            certificate_fingerprint_from_pem(&authority.certificate_pem).unwrap(),
            certificate_fingerprint_from_pem(&persisted_authority.certificate_pem).unwrap()
        );

        let (_, root_pem) = x509_parser::pem::parse_x509_pem(authority.certificate_pem.as_bytes())
            .expect("root CA PEM should parse");
        let (_, root) = x509_parser::parse_x509_certificate(&root_pem.contents)
            .expect("root CA certificate should parse");
        assert_eq!(
            certificate_fingerprint_from_pem(&authority.certificate_pem).unwrap(),
            certificate_fingerprint(&root_pem.contents)
        );
        let ca_download = certificate_authority_download_response(&authority.certificate_pem);
        assert_eq!(ca_download.status(), StatusCode::OK);
        assert_eq!(
            ca_download.headers()[CONTENT_TYPE],
            "application/x-x509-ca-cert"
        );
        assert_eq!(
            ca_download.headers()[CONTENT_DISPOSITION],
            "attachment; filename=\"onesync-local-root-ca.crt\""
        );
        let ca_download_body = axum::body::to_bytes(ca_download.into_body(), 16 * 1024)
            .await
            .unwrap();
        assert_eq!(
            ca_download_body.as_ref(),
            authority.certificate_pem.as_bytes()
        );
        let constraints = root
            .basic_constraints()
            .unwrap()
            .expect("root CA must declare Basic Constraints");
        assert!(constraints.value.ca);
        let key_usage = root
            .key_usage()
            .unwrap()
            .expect("root CA must declare Key Usage");
        assert!(key_usage.value.key_cert_sign());
        assert!(root.verify_signature(None).is_ok());

        let host = "onesync.local";
        let ip = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 5));
        let (server_certificate_pem, leaf_key_pem) =
            issue_remote_server_certificate(host, ip, &authority).unwrap();
        let (_, leaf_pem) = x509_parser::pem::parse_x509_pem(server_certificate_pem.as_bytes())
            .expect("server certificate PEM should parse");
        let (_, leaf) = x509_parser::parse_x509_certificate(&leaf_pem.contents)
            .expect("server certificate should parse");
        let constraints = leaf
            .basic_constraints()
            .unwrap()
            .expect("server certificate must explicitly declare CA:FALSE");
        assert!(!constraints.value.ca);
        let key_usage = leaf
            .key_usage()
            .unwrap()
            .expect("server certificate must declare Key Usage");
        assert!(key_usage.value.digital_signature());
        assert!(!key_usage.value.key_cert_sign());
        let extended_key_usage = leaf
            .extended_key_usage()
            .unwrap()
            .expect("server certificate must declare Extended Key Usage");
        assert!(extended_key_usage.value.server_auth);
        assert_eq!(leaf.issuer(), root.subject());
        assert!(
            leaf.verify_signature(Some(&root.tbs_certificate.subject_pki))
                .is_ok()
        );

        let sans = leaf
            .subject_alternative_name()
            .unwrap()
            .expect("server certificate must declare Subject Alternative Name");
        let expected_ip = match ip {
            IpAddr::V4(address) => address.octets().to_vec(),
            IpAddr::V6(address) => address.octets().to_vec(),
        };
        assert!(sans.value.general_names.iter().any(
            |name| matches!(name, x509_parser::extensions::GeneralName::DNSName(name) if *name == host)
        ));
        assert!(sans.value.general_names.iter().any(
            |name| matches!(name, x509_parser::extensions::GeneralName::IPAddress(address) if *address == expected_ip)
        ));
        let validity_seconds =
            leaf.validity().not_after.timestamp() - leaf.validity().not_before.timestamp();
        assert!(validity_seconds > 0);
        assert!(validity_seconds <= 200 * 24 * 60 * 60);

        let leaf_key = KeyPair::from_pem(&leaf_key_pem).unwrap();
        assert_eq!(
            leaf.tbs_certificate.subject_pki.subject_public_key.data,
            leaf_key.public_key_raw()
        );
        let server_certificate_chain =
            format!("{server_certificate_pem}\n{}", authority.certificate_pem);
        RustlsConfig::from_pem(
            server_certificate_chain.into_bytes(),
            leaf_key_pem.into_bytes(),
        )
        .await
        .expect("Rustls should accept the issued certificate chain and matching private key");

        fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn remote_react_bundle_embeds_entry_styles_chunks_and_rejects_bad_chunk_paths() {
        let index = RemoteAssets::get("index.html").expect("remote index should be embedded");
        let index = String::from_utf8(index.data.into_owned()).unwrap();
        assert!(index.contains("/app.js"));
        assert!(index.contains("/styles.css"));
        assert!(RemoteAssets::get("app.js").is_some());
        assert!(RemoteAssets::get("styles.css").is_some());
        assert!(RemoteAssets::get("assets/overview-sync-banner.jpg").is_some());
        assert!(RemoteAssets::get("chunks/rolldown-runtime.js").is_some());
        assert!(RemoteAssets::get("chunks/react-runtime~index.js").is_some());
        let font_path = RemoteAssets::iter()
            .find(|path| path.starts_with("assets/inter-vietnamese-") && path.ends_with(".woff2"))
            .expect("Vietnamese subset of Inter must be bundled locally");
        let font = remote_asset(RoutePath(
            font_path.trim_start_matches("assets/").to_string(),
        ))
        .await;
        assert_eq!(font.status(), StatusCode::OK);
        assert_eq!(font.headers()[CONTENT_TYPE], "font/woff2");
        assert_eq!(
            remote_chunk(RoutePath("react-runtime~index.js".to_string()))
                .await
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            remote_chunk(RoutePath("../index.html".to_string()))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        let banner = remote_asset(RoutePath("overview-sync-banner.jpg".to_string())).await;
        assert_eq!(banner.status(), StatusCode::OK);
        assert_eq!(banner.headers()[CONTENT_TYPE], "image/jpeg");
        assert_eq!(banner.headers()[CACHE_CONTROL], "no-store");
        assert_eq!(
            remote_asset(RoutePath("../styles.css".to_string()))
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            remote_asset(RoutePath("app.js".to_string())).await.status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn remote_progress_preserves_the_current_scan_number_for_browser_updates() {
        let registry = crate::SyncRunRegistry::default();
        let token = registry.begin("profile-1").unwrap();
        let started = registry.progress_for("profile-1").unwrap();
        let current_scan = crate::SyncProgressEvent {
            scan_id: 3,
            phase: crate::SyncProgressPhase::Scanning,
            scanned: 2,
            processed: 1,
            total: 4,
            ..started
        };

        assert!(registry.update_progress(current_scan.clone()));
        let progress = super::remote_progress(current_scan, Some("Archive"));
        assert_eq!(progress.scan_id, 3);
        assert_eq!(serde_json::to_value(progress).unwrap()["scanId"], 3);

        registry.finish("profile-1", &token);
    }

    #[test]
    fn pairing_code_can_create_multiple_independent_browser_sessions() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let code = pairing.pairing_code.clone().unwrap();
        let first_session = pairing.pair(&code, None).unwrap();
        let second_session = pairing.pair(&code, None).unwrap();

        assert_ne!(first_session, second_session);
        assert_eq!(pairing.pairing_code.as_deref(), Some(code.as_str()));
        assert_eq!(pairing.sessions.len(), 2);
        assert!(pairing.sessions.contains_key(&session_key(&first_session)));
        assert!(pairing.sessions.contains_key(&session_key(&second_session)));

        let mut first_headers = HeaderMap::new();
        first_headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE_NAME}={first_session}")).unwrap(),
        );
        let mut second_headers = HeaderMap::new();
        second_headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE_NAME}={second_session}")).unwrap(),
        );
        assert!(pairing.session_for(&first_headers).is_some());
        assert!(pairing.session_for(&second_headers).is_some());

        pairing.rotate_pairing_code();
        let replacement = pairing.pairing_code.clone().unwrap();
        assert_ne!(replacement, code);
        assert!(pairing.sessions.contains_key(&session_key(&first_session)));
        assert!(pairing.sessions.contains_key(&session_key(&second_session)));
        assert!(pairing.pair(&replacement, None).is_ok());

        pairing.revoke_sessions();
        assert_eq!(pairing.pairing_code.as_deref(), Some(replacement.as_str()));
        assert!(!pairing.sessions.contains_key(&session_key(&first_session)));
        assert!(!pairing.sessions.contains_key(&session_key(&second_session)));
        assert!(pairing.pair(&replacement, None).is_ok());
    }

    #[test]
    fn pairing_a_new_code_replaces_only_the_current_browser_session() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let first_code = pairing.pairing_code.clone().unwrap();
        let first_session = pairing.pair(&first_code, None).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE_NAME}={first_session}")).unwrap(),
        );

        pairing.rotate_pairing_code();
        let replacement_code = pairing.pairing_code.clone().unwrap();
        let second_session = pairing
            .pair(&replacement_code, session_token(&headers))
            .unwrap();

        assert_ne!(first_session, second_session);
        assert!(!pairing.sessions.contains_key(&session_key(&first_session)));
        assert!(pairing.sessions.contains_key(&session_key(&second_session)));
        assert_eq!(pairing.sessions.len(), 1);
    }

    #[test]
    fn session_admission_counts_pending_and_preserves_existing_sessions() {
        let auth = Arc::new(Mutex::new(PairingState::default()));
        let mut state = auth.lock().unwrap();
        let guest = state.create_session(SessionPrincipal::Guest, None).unwrap();
        // Model a full ledger without exercising the network or password handlers.
        state.reserved_sessions = MAX_REMOTE_SESSIONS - 1;
        assert!(
            state
                .create_session(SessionPrincipal::Guest, None)
                .is_none()
        );
        let replacement = state
            .create_session(SessionPrincipal::Guest, Some(&guest))
            .unwrap();
        assert!(!state.sessions.contains_key(&session_key(&guest)));
        assert!(state.sessions.contains_key(&session_key(&replacement)));
        drop(state);
        assert!(RegistrationSessionSlot::reserve(&auth).is_none());
        auth.lock().unwrap().reserved_sessions = 0;
        let slot = RegistrationSessionSlot::reserve(&auth).unwrap();
        assert_eq!(auth.lock().unwrap().reserved_sessions, 1);
        drop(slot);
        assert_eq!(auth.lock().unwrap().reserved_sessions, 0);
        let slot = RegistrationSessionSlot::reserve(&auth).unwrap();
        let token = slot.finish(
            SessionPrincipal::Account {
                account_id: "new".into(),
                credential_version: [0; 32],
            },
            Some(&replacement),
        );
        assert_eq!(auth.lock().unwrap().sessions.len(), 1);
        assert!(
            auth.lock()
                .unwrap()
                .sessions
                .contains_key(&session_key(&token))
        );
        assert_eq!(auth.lock().unwrap().reserved_sessions, 0);
    }

    #[test]
    fn account_session_quota_does_not_affect_other_accounts() {
        let mut auth = PairingState::default();
        let owner = SessionPrincipal::Account {
            account_id: "owner".into(),
            credential_version: [0; 32],
        };
        let other = SessionPrincipal::Account {
            account_id: "other".into(),
            credential_version: [0; 32],
        };
        for _ in 0..MAX_SESSIONS_PER_ACCOUNT {
            assert!(auth.create_session(owner.clone(), None).is_some());
        }
        assert!(auth.create_session(owner, None).is_none());
        assert!(auth.create_session(other, None).is_some());
    }

    #[test]
    fn account_login_creates_a_hashed_session_without_a_pairing_code() {
        let mut auth = PairingState::default();
        let token = auth
            .create_session(
                SessionPrincipal::Account {
                    account_id: "account-1".to_string(),
                    credential_version: [0; 32],
                },
                None,
            )
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_str(&format!("{SESSION_COOKIE_NAME}={token}")).unwrap(),
        );

        let session = auth.session_for(&headers).unwrap();
        let key = session_key(&token);
        assert!(auth.pairing_code.is_none());
        assert_ne!(key.as_slice(), token.as_bytes());
        assert_eq!(key, session_key(&token));
        assert_eq!(
            session.principal,
            SessionPrincipal::Account {
                account_id: "account-1".to_string(),
                credential_version: [0; 32],
            }
        );
    }

    #[test]
    fn revoking_one_account_does_not_disconnect_other_accounts_or_guests() {
        let mut auth = PairingState::default();
        let owner = auth
            .create_session(
                SessionPrincipal::Account {
                    account_id: "owner".to_string(),
                    credential_version: [0; 32],
                },
                None,
            )
            .unwrap();
        let standard = auth
            .create_session(
                SessionPrincipal::Account {
                    account_id: "standard".to_string(),
                    credential_version: [0; 32],
                },
                None,
            )
            .unwrap();
        let guest = auth.create_session(SessionPrincipal::Guest, None).unwrap();

        assert_eq!(auth.revoke_account_sessions("owner"), 1);
        assert!(!auth.sessions.contains_key(&session_key(&owner)));
        assert!(auth.sessions.contains_key(&session_key(&standard)));
        assert!(auth.sessions.contains_key(&session_key(&guest)));
    }

    #[test]
    fn administrator_check_denies_standard_and_guest_sessions() {
        let administrator = AuthenticatedSession {
            principal: SessionPrincipal::Account {
                account_id: "admin".to_string(),
                credential_version: [0; 32],
            },
            identity: RemoteIdentity {
                role: RemoteRole::Administrator,
                username: Some("admin".to_string()),
                must_change_password: false,
            },
        };
        let standard = AuthenticatedSession {
            principal: SessionPrincipal::Account {
                account_id: "standard".to_string(),
                credential_version: [0; 32],
            },
            identity: RemoteIdentity {
                role: RemoteRole::StandardUser,
                username: Some("standard".to_string()),
                must_change_password: false,
            },
        };
        let guest = AuthenticatedSession {
            principal: SessionPrincipal::Guest,
            identity: RemoteIdentity {
                role: RemoteRole::Guest,
                username: None,
                must_change_password: false,
            },
        };

        assert!(require_administrator(&administrator).is_ok());
        assert!(require_administrator(&standard).is_err());
        assert!(require_administrator(&guest).is_err());
    }

    #[test]
    fn expired_pairing_code_rotates_automatically_without_revoking_sessions() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let expired_code = pairing.pairing_code.clone().unwrap();
        let existing_session = pairing.pair(&expired_code, None).unwrap();
        pairing.pairing_code_expires = Some(Instant::now() - Duration::from_secs(1));

        assert!(matches!(
            pairing.pair(&expired_code, None),
            Err(PairError::InvalidCode)
        ));
        let new_code = pairing.pairing_code.clone().unwrap();
        assert_ne!(new_code, expired_code);
        assert!(
            pairing
                .sessions
                .contains_key(&session_key(&existing_session))
        );
        assert!(pairing.pairing_code_expires.unwrap() > Instant::now());

        let new_session = pairing.pair(&new_code, None).unwrap();
        assert!(
            pairing
                .sessions
                .contains_key(&session_key(&existing_session))
        );
        assert!(pairing.sessions.contains_key(&session_key(&new_session)));
    }

    #[test]
    fn status_refresh_generates_a_new_code_and_preserves_active_sessions() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let old_code = pairing.pairing_code.clone().unwrap();
        let session = pairing.pair(&old_code, None).unwrap();
        pairing.pairing_code_expires = Some(Instant::now() - Duration::from_secs(1));
        let auth = Arc::new(Mutex::new(pairing));
        let mut state = ManagerState {
            starting: false,
            generation: 0,
            snapshot: RemoteAccessSnapshot {
                enabled: true,
                url: Some("https://onesync.local/".to_string()),
                pairing_code: Some(old_code.clone()),
                pairing_code_expires_at: None,
                certificate_authority_fingerprint: None,
                certificate_authority_url: None,
                active_sessions: 0,
            },
            server_handle: None,
            mdns_registration: None,
            certificate_renewal: None,
            auth: Some(Arc::clone(&auth)),
        };

        refresh_snapshot_from_auth(&mut state);

        let snapshot = state.snapshot;
        let new_code = snapshot.pairing_code.unwrap();
        assert_ne!(new_code, old_code);
        assert!(snapshot.pairing_code_expires_at.is_some());
        assert_eq!(snapshot.active_sessions, 1);
        assert!(
            auth.lock()
                .unwrap()
                .sessions
                .contains_key(&session_key(&session))
        );
    }

    #[test]
    fn code_creation_and_session_revocation_are_independent_operations() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let old_code = pairing.pairing_code.clone().unwrap();
        let session = pairing.pair(&old_code, None).unwrap();
        let manager = RemoteAccessManager(Arc::new(Mutex::new(ManagerState {
            starting: false,
            generation: 1,
            snapshot: RemoteAccessSnapshot {
                enabled: true,
                url: Some("https://onesync.local/".to_string()),
                pairing_code: pairing.pairing_code.clone(),
                pairing_code_expires_at: pairing.pairing_expiry_text(),
                certificate_authority_fingerprint: Some("AA:BB".to_string()),
                certificate_authority_url: Some(
                    "https://onesync.local/onesync-root-ca.crt".to_string(),
                ),
                active_sessions: 1,
            },
            server_handle: None,
            mdns_registration: None,
            certificate_renewal: None,
            auth: Some(Arc::new(Mutex::new(pairing))),
        })));

        let created = manager.refresh_pairing().unwrap();
        let new_code = created.pairing_code.unwrap();
        assert_ne!(new_code, old_code);
        assert_eq!(created.active_sessions, 1);
        assert!(
            manager
                .0
                .lock()
                .unwrap()
                .auth
                .as_ref()
                .unwrap()
                .lock()
                .unwrap()
                .sessions
                .contains_key(&session_key(&session))
        );

        let revoked = manager.revoke_sessions().unwrap();
        assert_eq!(revoked.pairing_code.as_deref(), Some(new_code.as_str()));
        assert_eq!(revoked.active_sessions, 0);
        assert!(
            !manager
                .0
                .lock()
                .unwrap()
                .auth
                .as_ref()
                .unwrap()
                .lock()
                .unwrap()
                .sessions
                .contains_key(&session_key(&session))
        );
    }

    #[test]
    fn remote_csp_authorizes_only_the_per_response_nonce_for_runtime_styles() {
        let nonce = RemoteCspNonce("0123456789abcdef0123456789abcdef".to_string());
        let policy = content_security_policy(&nonce);
        let index = inject_csp_nonce(
            "<meta name=\"onesync-csp-nonce\" content=\"__ONESYNC_CSP_NONCE__\">",
            &nonce,
        )
        .unwrap();

        assert!(policy.contains("style-src 'self' 'nonce-0123456789abcdef0123456789abcdef'"));
        assert!(!policy.contains("'unsafe-inline'"));
        assert!(index.contains("content=\"0123456789abcdef0123456789abcdef\""));
        let embedded_index =
            remote_index_html(&nonce).expect("built remote index must contain the nonce marker");
        assert!(embedded_index.contains("content=\"0123456789abcdef0123456789abcdef\""));
        assert!(inject_csp_nonce("<html></html>", &nonce).is_none());
        assert!(inject_csp_nonce("__ONESYNC_CSP_NONCE__ __ONESYNC_CSP_NONCE__", &nonce).is_none());
    }

    #[test]
    fn remote_requests_must_match_the_bound_host_and_https_origin() {
        let expected_host = "onesync.local";
        let uri: Uri = "https://onesync.local/".parse().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(HOST, HeaderValue::from_static(expected_host));
        headers.insert(ORIGIN, HeaderValue::from_static("https://onesync.local"));
        assert!(request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        assert!(request_origin_matches(
            &headers,
            expected_host,
            REMOTE_ACCESS_PORT
        ));

        headers.insert(HOST, HeaderValue::from_static("onesync.local:443"));
        headers.insert(
            ORIGIN,
            HeaderValue::from_static("https://onesync.local:443"),
        );
        assert!(request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        assert!(request_origin_matches(
            &headers,
            expected_host,
            REMOTE_ACCESS_PORT
        ));

        headers.insert(HOST, HeaderValue::from_static("attacker.example"));
        headers.insert(ORIGIN, HeaderValue::from_static("https://attacker.example"));
        assert!(!request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        assert!(!request_origin_matches(
            &headers,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        headers.insert(HOST, HeaderValue::from_static("onesync.local:444"));
        assert!(!request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        headers.insert(HOST, HeaderValue::from_static("user@onesync.local"));
        assert!(!request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
        headers.remove(ORIGIN);
        assert!(!request_origin_matches(
            &headers,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
    }

    #[test]
    fn remote_requests_accept_http2_authority_when_host_header_is_absent() {
        let expected_host = "onesync.local";
        let uri: Uri = "https://onesync.local/".parse().unwrap();
        let headers = HeaderMap::new();

        assert!(request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
    }

    #[test]
    fn remote_requests_reject_a_mismatched_http2_authority() {
        let expected_host = "onesync.local";
        let uri: Uri = "https://attacker.example/".parse().unwrap();
        let headers = HeaderMap::new();

        assert!(!request_host_matches(
            &headers,
            &uri,
            expected_host,
            REMOTE_ACCESS_PORT
        ));
    }

    #[test]
    fn remote_access_uses_a_portless_https_url_and_advertises_only_the_selected_lan_address() {
        assert_eq!(
            remote_access_url(REMOTE_ACCESS_HOST),
            "https://onesync.local/"
        );

        let service = ServiceInfo::new(
            REMOTE_ACCESS_SERVICE_TYPE,
            REMOTE_ACCESS_SERVICE_NAME,
            "onesync.local.",
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 12)),
            REMOTE_ACCESS_PORT,
            &[("path", "/")][..],
        )
        .unwrap();
        assert_eq!(service.get_type(), REMOTE_ACCESS_SERVICE_TYPE);
        assert_eq!(service.get_hostname(), "onesync.local.");
        assert_eq!(service.get_port(), REMOTE_ACCESS_PORT);
        assert_eq!(
            service.get_addresses(),
            &std::collections::HashSet::from([IpAddr::V4(Ipv4Addr::new(192, 168, 1, 12))])
        );
    }

    #[test]
    fn remote_access_hostname_tracks_mdns_conflict_renames() {
        let mut hostname = REMOTE_ACCESS_HOST.to_string();
        assert!(apply_mdns_hostname_change(
            &mut hostname,
            "onesync.local.",
            "onesync-2.local."
        ));
        assert_eq!(hostname, "onesync-2.local");
        assert_eq!(remote_access_url(&hostname), "https://onesync-2.local/");
        assert!(!apply_mdns_hostname_change(
            &mut hostname,
            "another-host.local.",
            "another-host-2.local."
        ));
    }

    #[test]
    fn remote_origin_accepts_only_the_hostname_and_default_https_port() {
        let mut headers = HeaderMap::new();
        headers.insert(ORIGIN, HeaderValue::from_static("https://onesync.local"));
        assert!(request_origin_matches(
            &headers,
            "onesync.local",
            REMOTE_ACCESS_PORT
        ));

        headers.insert(
            ORIGIN,
            HeaderValue::from_static("https://onesync.local:443"),
        );
        assert!(request_origin_matches(
            &headers,
            "onesync.local",
            REMOTE_ACCESS_PORT
        ));

        for origin in [
            "http://onesync.local",
            "https://onesync.local:444",
            "https://onesync.local/path",
            "https://attacker.example",
        ] {
            headers.insert(ORIGIN, HeaderValue::from_static(origin));
            assert!(
                !request_origin_matches(&headers, "onesync.local", REMOTE_ACCESS_PORT),
                "{origin}"
            );
        }
    }

    #[test]
    fn expired_pairing_code_rotates_and_rejects_the_previous_code() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        let code = pairing.pairing_code.clone().unwrap();
        pairing.pairing_code_expires = Some(Instant::now() - Duration::from_secs(1));

        assert!(matches!(
            pairing.pair(&code, None),
            Err(PairError::InvalidCode)
        ));
        let new_code = pairing.pairing_code.clone().unwrap();
        assert_ne!(new_code, code);
        assert!(pairing.pairing_code_expires.unwrap() > Instant::now());
        assert!(pairing.sessions.is_empty());
        assert!(pairing.pair(&new_code, None).is_ok());
    }

    #[test]
    fn pairing_limits_failed_attempts_until_code_rotation() {
        let mut pairing = PairingState::default();
        pairing.rotate_code();
        for _ in 0..MAX_PAIRING_ATTEMPTS {
            assert!(matches!(
                pairing.pair("0000-0000-0000", None),
                Err(PairError::InvalidCode)
            ));
        }
        assert!(matches!(
            pairing.pair("0000-0000-0000", None),
            Err(PairError::RateLimited)
        ));
        pairing.rotate_pairing_code();
        assert!(
            pairing
                .pair(&pairing.pairing_code.clone().unwrap(), None)
                .is_ok()
        );
    }

    #[test]
    fn cookie_session_is_required_and_expired_sessions_are_removed() {
        let mut pairing = PairingState::default();
        pairing.sessions.insert(
            session_key("session-token"),
            RemoteSession {
                expires_at: Instant::now() + SESSION_TTL,
                principal: SessionPrincipal::Guest,
            },
        );
        let mut headers = HeaderMap::new();
        assert!(pairing.session_for(&headers).is_none());
        headers.insert(
            COOKIE,
            HeaderValue::from_static("theme=dark; __Host-onesync_session=session-token"),
        );
        assert!(pairing.session_for(&headers).is_some());
        pairing.logout(&headers);
        assert!(pairing.session_for(&headers).is_none());
        pairing.sessions.insert(
            session_key("expired"),
            RemoteSession {
                expires_at: Instant::now() - Duration::from_secs(1),
                principal: SessionPrincipal::Guest,
            },
        );
        pairing.remove_expired_sessions();
        assert!(!pairing.sessions.contains_key(&session_key("expired")));
    }

    #[test]
    fn session_cookie_is_persistent_and_http_only() {
        let cookie = session_cookie_value("session-token");
        let cookie = cookie.to_str().unwrap();

        assert!(cookie.contains("__Host-onesync_session=session-token"));
        assert!(cookie.contains("Max-Age=43200"));
        assert!(cookie.contains("Path=/"));
        assert!(cookie.contains("Secure"));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Lax"));
    }

    #[test]
    fn session_cookie_parser_ignores_other_cookies_and_empty_tokens() {
        let mut headers = HeaderMap::new();
        headers.insert(
            COOKIE,
            HeaderValue::from_static("theme=dark; __Host-onesync_session=browser-token; other=x"),
        );
        assert_eq!(session_token(&headers), Some("browser-token"));

        headers.insert(
            COOKIE,
            HeaderValue::from_static("__Host-onesync_sessions=wrong; __Host-onesync_session="),
        );
        assert_eq!(session_token(&headers), None);
    }

    #[test]
    fn content_disposition_encodes_unicode_and_blocks_header_injection() {
        let disposition = content_disposition("ảnh\r\nX-Evil: true.png");
        assert!(!disposition.contains('\r'));
        assert!(!disposition.contains('\n'));
        assert!(disposition.contains("filename*=UTF-8''"));
        assert!(disposition.contains("%E1%BA%A3nh%0D%0AX-Evil%3A%20true.png"));
    }

    #[test]
    fn remote_history_response_never_returns_absolute_paths() {
        for path in [
            "C:/Users/test/Documents/secret.txt",
            r"C:\Users\test/Documents\secret.txt",
        ] {
            let page = HistoryPage {
                items: vec![serde_json::json!({
                    "eventId": "event-id",
                    "time": "2026-11-17T08:00:00Z",
                    "syncName": "Work",
                    "level": "success",
                    "operation": "copy",
                    "messageKey": "copiedFile",
                    "filePath": path,
                    "bytes": 12
                })],
                summary: Default::default(),
                page: 1,
                limit: 20,
                sort_key: "time".to_string(),
                sort_direction: "desc".to_string(),
                total_pages: 1,
                first_item: 1,
                last_item: 1,
            };
            let serialized = serde_json::to_string(&remote_history_response(page)).unwrap();
            assert!(serialized.contains(r#""fileName":"secret.txt""#));
            assert!(!serialized.contains("Documents"));
            assert!(serialized.contains("\"downloadable\":true"));
        }
    }

    #[test]
    fn remote_profile_details_omit_host_paths_and_filter_patterns() {
        let profile = ProfileSummary {
            id: "profile-1".to_string(),
            name: "Archive".to_string(),
            source: "C:/Users/test/source".to_string(),
            destination: "D:/private/backup".to_string(),
            mode: ProfileMode::TwoWay,
            status: ProfileStatus::Idle,
            include_subfolders: true,
            exclusions: "private/*".to_string(),
            include_patterns: "*.txt".to_string(),
            max_file_size_mb: 50.0,
            include_hidden: false,
            conflict_policy: ProfileConflictPolicy::KeepBoth,
            compare_mode: ProfileCompareMode::Content,
            auto_start: true,
            max_concurrent_files: 8,
        };
        let serialized = serde_json::to_string(&remote_profile(profile, false)).unwrap();

        assert!(serialized.contains("\"mode\":\"two-way\""));
        assert!(serialized.contains("\"compareMode\":\"content\""));
        assert!(!serialized.contains("source"));
        assert!(!serialized.contains("destination"));
        assert!(!serialized.contains("C:/Users/test"));
        assert!(!serialized.contains("D:/private"));
        assert!(!serialized.contains("private/*"));
        assert!(!serialized.contains("*.txt"));
    }

    #[test]
    fn remote_application_snapshot_exposes_only_selected_preferences() {
        let application = AppInfo {
            update_mode: None,
            name: "OneSync".to_string(),
            version: "1.0.6-beta.2".to_string(),
            portable: false,
            developer: "OneSync".to_string(),
            release_notes: vec![ReleaseNoteInfo {
                version: "99.0.0".to_string(),
                date: "2026-11-17".to_string(),
                draft: true,
                title: LocalizedReleaseText {
                    en: "Unreleased internal title".to_string(),
                    vi: "Tiêu đề nội bộ".to_string(),
                },
                items: LocalizedReleaseItems {
                    en: vec!["Internal draft note".to_string()],
                    vi: vec!["Ghi chú nội bộ".to_string()],
                },
            }],
        };
        let settings = SettingsSnapshot {
            theme: "dark".to_string(),
            language: Some("vi".to_string()),
            last_sync_run_id: Some("private-run-id".to_string()),
            imported: Some("2026-11-17T08:00:00Z".to_string()),
            launch_at_login: true,
            start_in_tray: false,
            remote_access_enabled: true,
            notifications_enabled: true,
            format_locale: Some("vi-VN".to_string()),
            recovery_backup: Some("C:/Users/test/settings-backup.json".to_string()),
        };

        let serialized = serde_json::to_string(&remote_application(application, settings)).unwrap();
        assert!(serialized.contains("\"theme\":\"dark\""));
        assert!(serialized.contains("\"notificationsEnabled\":true"));
        assert!(!serialized.contains("private-run-id"));
        assert!(!serialized.contains("settings-backup.json"));
        assert!(!serialized.contains("recoveryBackup"));
        assert!(!serialized.contains("lastSyncRunId"));
        assert!(!serialized.contains("Unreleased internal title"));
        assert!(!serialized.contains("Internal draft note"));
    }

    #[test]
    fn remote_application_reports_launch_at_login_only_for_setup() {
        let settings = SettingsSnapshot {
            launch_at_login: true,
            ..crate::default_settings_snapshot()
        };
        let portable = remote_application(crate::app_info(true), settings.clone());
        let setup = remote_application(crate::app_info(false), settings);
        assert!(portable.application.portable);
        assert!(!portable.host_preferences.launch_at_login);
        assert!(!setup.application.portable);
        assert!(setup.host_preferences.launch_at_login);
    }

    #[test]
    fn history_date_validation_rejects_invalid_or_noncanonical_dates() {
        assert!(valid_history_date("2026-11-17"));
        assert!(!valid_history_date("2026-2-17"));
        assert!(!valid_history_date("2026-02-30"));
        assert!(!valid_history_date("2026/02/17"));
    }

    #[test]
    fn history_open_uses_configured_profile_and_returns_the_open_file() {
        use std::io::Read as _;

        let directory =
            std::env::temp_dir().join(format!("onesync-remote-download-test-{}", Uuid::new_v4()));
        let root = directory.join("profile");
        let unrelated = directory.join("unrelated");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&unrelated).unwrap();
        let expected = root.join("copied.txt");
        let other = unrelated.join("other.txt");
        fs::write(&expected, b"copied").unwrap();
        fs::write(&other, b"other").unwrap();
        #[cfg(windows)]
        let binding = Some(crate::volume_binding::read(&root).unwrap());
        #[cfg(not(windows))]
        let binding: Option<String> = None;
        let roots = [(root.as_path(), binding.as_deref())];
        let (mut file, name) = open_recorded_profile_file(&expected, roots).unwrap();
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"copied");
        assert_eq!(name, "copied.txt");
        assert!(open_recorded_profile_file(&other, roots).is_err());
        drop(file);
        fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn password_work_holds_its_slot_when_the_waiter_is_cancelled() {
        let slots = Arc::new(Semaphore::new(1));
        let permit = Arc::clone(&slots).try_acquire_owned().unwrap();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (finish_tx, finish_rx) = tokio::sync::oneshot::channel::<()>();
        let waiter = tokio::spawn(async move {
            spawn_password_work(permit, move || {
                let _ = started_tx.send(());
                let _ = finish_rx.blocking_recv();
            })
            .await
        });

        tokio::time::timeout(Duration::from_secs(5), started_rx)
            .await
            .expect("blocking work did not start")
            .unwrap();
        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        assert!(slots.try_acquire().is_err(), "work still owns its slot");
        finish_tx.send(()).unwrap();
        let _permit = tokio::time::timeout(Duration::from_secs(5), slots.acquire())
            .await
            .expect("slot must return after work finishes")
            .unwrap();
    }

    #[tokio::test]
    async fn history_file_download_preserves_type_name_and_bytes() {
        let directory =
            std::env::temp_dir().join(format!("onesync-remote-download-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let slots = Arc::new(Semaphore::new(1));
        let bytes = b"\x89PNG\r\n\x1a\n\0\xff";
        let file_name = "Ảnh chụp #1.PNG";
        let path = directory.join(file_name);
        fs::write(&path, bytes).unwrap();

        let response = history_file_response(
            fs::File::open(&path).unwrap(),
            file_name,
            Arc::clone(&slots).try_acquire_owned().unwrap(),
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "image/png");
        assert_eq!(
            response.headers()[CONTENT_DISPOSITION],
            "attachment; filename=\"_nh ch_p _1.PNG\"; filename*=UTF-8''%E1%BA%A2nh%20ch%E1%BB%A5p%20%231.PNG"
        );
        assert_eq!(response.headers()[CONTENT_LENGTH], bytes.len().to_string());
        assert_eq!(
            axum::body::to_bytes(response.into_body(), bytes.len())
                .await
                .unwrap()
                .as_ref(),
            bytes
        );

        for file_name in [
            "archive.onesync-unknown",
            "page.html",
            "script.js",
            "logo.svg",
        ] {
            let path = directory.join(file_name);
            fs::write(&path, b"").unwrap();
            let response = history_file_response(
                fs::File::open(&path).unwrap(),
                file_name,
                Arc::clone(&slots).try_acquire_owned().unwrap(),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()[CONTENT_TYPE], "application/octet-stream");
        }

        fs::remove_dir_all(directory).unwrap();
    }
}

#[cfg(all(test, target_os = "windows"))]
#[path = "remote_access/lan_browser_fixture.rs"]
mod lan_browser_fixture;
