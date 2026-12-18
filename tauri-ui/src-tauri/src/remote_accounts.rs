use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::{Algorithm, Argon2, Params, Version};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

use crate::remote_access::RemoteAccessManager;

const ACCOUNT_DATABASE_NAME: &str = "remote_accounts.sqlite";
const ARGON2_MEMORY_KIB: u32 = 19_456;
const ARGON2_ITERATIONS: u32 = 2;
const ARGON2_LANES: u32 = 1;
const MAX_USERNAME_BYTES: usize = 32;
const MIN_USERNAME_BYTES: usize = 3;
const MIN_PASSWORD_CHARACTERS: usize = 12;
const MAX_PASSWORD_BYTES: usize = 1_024;
const MAX_ACCOUNT_PAGE: usize = 100_000;
const MAX_PUBLIC_REGISTRATION_ACCOUNTS: usize = 10_000;
static INITIALIZED_ACCOUNT_DATABASES: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS remote_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('administrator', 'standard_user')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0, 1)),
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE INDEX IF NOT EXISTS remote_accounts_role_enabled
  ON remote_accounts(role, enabled);
CREATE TABLE IF NOT EXISTS remote_account_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  self_registration_enabled INTEGER NOT NULL DEFAULT 0 CHECK(self_registration_enabled IN (0, 1))
);
INSERT OR IGNORE INTO remote_account_settings(singleton, self_registration_enabled)
  VALUES(1, 0);
";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum AccountRole {
    Administrator,
    StandardUser,
}

impl AccountRole {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Administrator => "administrator",
            Self::StandardUser => "standard_user",
        }
    }

    fn parse(value: &str) -> rusqlite::Result<Self> {
        match value {
            "administrator" => Ok(Self::Administrator),
            "standard_user" => Ok(Self::StandardUser),
            _ => Err(rusqlite::Error::InvalidQuery),
        }
    }
}

pub(super) type CredentialVersion = [u8; 32];

fn credential_version(password_hash: &str) -> CredentialVersion {
    // Each salted hash already has a fresh random generation; retain only its digest in sessions.
    Sha256::digest(password_hash.as_bytes()).into()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AccountSummary {
    #[serde(skip)]
    pub credential_version: CredentialVersion,
    pub id: String,
    pub username: String,
    pub role: AccountRole,
    pub enabled: bool,
    pub must_change_password: bool,
    pub created_at: String,
    pub last_login_at: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AccountPage {
    pub items: Vec<AccountSummary>,
    pub total: usize,
    pub page: usize,
    pub limit: usize,
    pub total_pages: usize,
    pub first_item: usize,
    pub last_item: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RemoteAccountStatus {
    pub administrator_exists: bool,
    pub self_registration_enabled: bool,
    pub account_count: usize,
}

#[derive(Debug)]
pub(super) enum AccountStoreError {
    InvalidUsername,
    InvalidPassword,
    InvalidQuery,
    AdministratorExists,
    AdministratorRequired,
    RegistrationDisabled,
    RegistrationLimitReached,
    DuplicateUsername,
    AccountNotFound,
    LastAdministrator,
    InvalidCredentials,
    StoreUnavailable,
    PasswordHashFailed,
}

impl AccountStoreError {
    pub(super) fn code(&self) -> &'static str {
        match self {
            Self::InvalidUsername => "account_username_invalid",
            Self::InvalidPassword => "account_password_invalid",
            Self::InvalidQuery => "account_query_invalid",
            Self::AdministratorExists => "administrator_already_exists",
            Self::AdministratorRequired => "administrator_not_configured",
            Self::RegistrationDisabled => "account_registration_disabled",
            Self::RegistrationLimitReached => "account_registration_limit_reached",
            Self::DuplicateUsername => "account_username_unavailable",
            Self::AccountNotFound => "account_not_found",
            Self::LastAdministrator => "last_administrator_required",
            Self::InvalidCredentials => "account_credentials_invalid",
            Self::StoreUnavailable => "account_store_unavailable",
            Self::PasswordHashFailed => "account_password_operation_failed",
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct AccountStore {
    database_path: PathBuf,
}

#[derive(Clone, Debug)]
struct StoredAccount {
    summary: AccountSummary,
    password_hash: String,
}

impl AccountStore {
    pub(super) fn new(data_directory: &Path) -> Self {
        Self {
            database_path: data_directory.join(ACCOUNT_DATABASE_NAME),
        }
    }

    fn connection(&self) -> Result<Connection, AccountStoreError> {
        if let Some(parent) = self.database_path.parent() {
            std::fs::create_dir_all(parent).map_err(|_| AccountStoreError::StoreUnavailable)?;
        }
        let connection = Connection::open(&self.database_path)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let initialized = INITIALIZED_ACCOUNT_DATABASES.get_or_init(Default::default);
        let mut initialized = initialized
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !initialized.contains(&self.database_path) || !self.database_path.is_file() {
            connection
                .execute_batch(SCHEMA)
                .map_err(|_| AccountStoreError::StoreUnavailable)?;
            initialized.insert(self.database_path.clone());
        } else {
            connection
                .execute_batch("PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;")
                .map_err(|_| AccountStoreError::StoreUnavailable)?;
        }
        Ok(connection)
    }

    pub(super) fn status(&self) -> Result<RemoteAccountStatus, AccountStoreError> {
        let connection = self.connection()?;
        let administrator_exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_accounts WHERE role = 'administrator' AND enabled = 1)",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let self_registration_enabled: bool = connection
            .query_row(
                "SELECT self_registration_enabled FROM remote_account_settings WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let account_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM remote_accounts", [], |row| row.get(0))
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(RemoteAccountStatus {
            administrator_exists,
            self_registration_enabled: self_registration_enabled && administrator_exists,
            account_count: account_count.max(0) as usize,
        })
    }

    pub(super) fn create_initial_administrator(
        &self,
        username: &str,
        password: &str,
    ) -> Result<AccountSummary, AccountStoreError> {
        let username = normalize_username(username)?;
        validate_password(password)?;
        let password_hash = hash_password(password)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let administrator_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_accounts WHERE role = 'administrator' AND enabled = 1)",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if administrator_exists {
            return Err(AccountStoreError::AdministratorExists);
        }
        let account = insert_account(
            &transaction,
            &username,
            &password_hash,
            AccountRole::Administrator,
            false,
        )?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(account)
    }

    pub(super) fn register_standard_user(
        &self,
        username: &str,
        password: &str,
    ) -> Result<AccountSummary, AccountStoreError> {
        let status = self.status()?;
        if !status.self_registration_enabled || !status.administrator_exists {
            return Err(AccountStoreError::RegistrationDisabled);
        }
        if status.account_count >= MAX_PUBLIC_REGISTRATION_ACCOUNTS {
            return Err(AccountStoreError::RegistrationLimitReached);
        }
        let username = normalize_username(username)?;
        validate_password(password)?;
        let password_hash = hash_password(password)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let enabled: bool = transaction
            .query_row(
                "SELECT self_registration_enabled FROM remote_account_settings WHERE singleton = 1",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let administrator_exists: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_accounts WHERE role = 'administrator' AND enabled = 1)",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if !enabled || !administrator_exists {
            return Err(AccountStoreError::RegistrationDisabled);
        }
        let account_count: i64 = transaction
            .query_row("SELECT COUNT(*) FROM remote_accounts", [], |row| row.get(0))
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if account_count >= MAX_PUBLIC_REGISTRATION_ACCOUNTS as i64 {
            return Err(AccountStoreError::RegistrationLimitReached);
        }
        let account = insert_account(
            &transaction,
            &username,
            &password_hash,
            AccountRole::StandardUser,
            false,
        )?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(account)
    }

    pub(super) fn create_account(
        &self,
        username: &str,
        password: &str,
        role: AccountRole,
        must_change_password: bool,
    ) -> Result<AccountSummary, AccountStoreError> {
        let username = normalize_username(username)?;
        validate_password(password)?;
        let password_hash = hash_password(password)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let account = insert_account(
            &transaction,
            &username,
            &password_hash,
            role,
            must_change_password,
        )?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(account)
    }

    pub(super) fn authenticate(
        &self,
        username: &str,
        password: &str,
    ) -> Result<Option<AccountSummary>, AccountStoreError> {
        if password.len() > MAX_PASSWORD_BYTES {
            dummy_password_work(password)?;
            return Ok(None);
        }
        let normalized = normalize_username(username).ok();
        let connection = self.connection()?;
        let stored = if let Some(username) = normalized {
            connection
                .query_row(
                    "SELECT id, username, password_hash, role, enabled, must_change_password, created_at, last_login_at
                     FROM remote_accounts WHERE username = ?1 COLLATE NOCASE",
                    [username],
                    stored_account_from_row,
                )
                .optional()
                .map_err(|_| AccountStoreError::StoreUnavailable)?
        } else {
            None
        };

        let Some(stored) = stored.filter(|account| account.summary.enabled) else {
            dummy_password_work(password)?;
            return Ok(None);
        };
        if !verify_password(password, &stored.password_hash) {
            return Ok(None);
        }

        let last_login_at = timestamp();
        let updated = connection
            .execute(
                "UPDATE remote_accounts SET last_login_at = ?2 WHERE id = ?1 AND enabled = 1 AND password_hash = ?3",
                params![stored.summary.id, last_login_at, stored.password_hash],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if updated == 0 {
            return Ok(None);
        }
        let mut summary = stored.summary;
        summary.last_login_at = Some(last_login_at);
        Ok(Some(summary))
    }

    pub(super) fn list_accounts(
        &self,
        query: Option<&str>,
        role: Option<AccountRole>,
        page: usize,
        limit: usize,
    ) -> Result<AccountPage, AccountStoreError> {
        let query = query.unwrap_or_default().trim();
        if query.chars().count() > 128 {
            return Err(AccountStoreError::InvalidQuery);
        }
        let page = page.clamp(1, MAX_ACCOUNT_PAGE);
        let limit = match limit {
            50 | 100 => limit,
            _ => 25,
        };
        let query = (!query.is_empty()).then_some(query);
        let role = role.map(AccountRole::as_str);
        let connection = self.connection()?;
        let total: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM remote_accounts
                 WHERE (?1 IS NULL OR instr(lower(username), lower(?1)) > 0)
                   AND (?2 IS NULL OR role = ?2)",
                params![query, role],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let total = total.max(0) as usize;
        let total_pages = total.div_ceil(limit);
        let page = page.min(total_pages.max(1));
        let offset = page.saturating_sub(1).saturating_mul(limit);
        let mut statement = connection
            .prepare(
                "SELECT id, username, role, enabled, must_change_password, created_at, last_login_at, password_hash
                 FROM remote_accounts
                 WHERE (?1 IS NULL OR instr(lower(username), lower(?1)) > 0)
                   AND (?2 IS NULL OR role = ?2)
                 ORDER BY created_at DESC, username COLLATE NOCASE
                 LIMIT ?3 OFFSET ?4",
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let items = statement
            .query_map(
                params![query, role, limit as i64, offset as i64],
                account_summary_from_row,
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(AccountPage {
            items,
            total,
            page,
            limit,
            total_pages,
            first_item: if total == 0 { 0 } else { offset + 1 },
            last_item: (offset + limit).min(total),
        })
    }

    pub(super) fn update_account(
        &self,
        id: &str,
        role: Option<AccountRole>,
        enabled: Option<bool>,
    ) -> Result<AccountSummary, AccountStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let current = get_account(&transaction, id)?.ok_or(AccountStoreError::AccountNotFound)?;
        let next_role = role.unwrap_or(current.role);
        let next_enabled = enabled.unwrap_or(current.enabled);
        if current.role == AccountRole::Administrator
            && current.enabled
            && (next_role != AccountRole::Administrator || !next_enabled)
            && enabled_administrator_count(&transaction)? <= 1
        {
            return Err(AccountStoreError::LastAdministrator);
        }
        transaction
            .execute(
                "UPDATE remote_accounts SET role = ?2, enabled = ?3 WHERE id = ?1",
                params![id, next_role.as_str(), next_enabled],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let updated = get_account(&transaction, id)?.ok_or(AccountStoreError::AccountNotFound)?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(updated)
    }

    pub(super) fn delete_account(&self, id: &str) -> Result<(), AccountStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let current = get_account(&transaction, id)?.ok_or(AccountStoreError::AccountNotFound)?;
        if current.role == AccountRole::Administrator
            && current.enabled
            && enabled_administrator_count(&transaction)? <= 1
        {
            return Err(AccountStoreError::LastAdministrator);
        }
        transaction
            .execute("DELETE FROM remote_accounts WHERE id = ?1", [id])
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)
    }

    pub(super) fn set_self_registration_enabled(
        &self,
        enabled: bool,
    ) -> Result<RemoteAccountStatus, AccountStoreError> {
        let connection = self.connection()?;
        let administrator_exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_accounts WHERE role = 'administrator' AND enabled = 1)",
                [],
                |row| row.get(0),
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if !administrator_exists {
            return Err(AccountStoreError::AdministratorRequired);
        }
        connection
            .execute(
                "UPDATE remote_account_settings SET self_registration_enabled = ?1 WHERE singleton = 1",
                [enabled],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        self.status()
    }

    pub(super) fn reset_password(&self, id: &str, password: &str) -> Result<(), AccountStoreError> {
        validate_password(password)?;
        let password_hash = hash_password(password)?;
        let connection = self.connection()?;
        let changed = connection
            .execute(
                "UPDATE remote_accounts SET password_hash = ?2, must_change_password = 1 WHERE id = ?1",
                params![id, password_hash],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if changed == 0 {
            return Err(AccountStoreError::AccountNotFound);
        }
        Ok(())
    }

    pub(super) fn reset_administrator_password(
        &self,
        username: &str,
        password: &str,
    ) -> Result<AccountSummary, AccountStoreError> {
        let username = normalize_username(username)?;
        validate_password(password)?;
        let password_hash = hash_password(password)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let id = transaction
            .query_row(
                "SELECT id FROM remote_accounts
                 WHERE username = ?1 COLLATE NOCASE AND role = 'administrator' AND enabled = 1",
                [&username],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|_| AccountStoreError::StoreUnavailable)?
            .ok_or(AccountStoreError::AccountNotFound)?;
        transaction
            .execute(
                "UPDATE remote_accounts SET password_hash = ?2, must_change_password = 1 WHERE id = ?1",
                params![id, password_hash],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        let account = get_account(&transaction, &id)?.ok_or(AccountStoreError::AccountNotFound)?;
        transaction
            .commit()
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        Ok(account)
    }

    pub(super) fn change_password(
        &self,
        id: &str,
        expected_version: CredentialVersion,
        current_password: &str,
        new_password: &str,
    ) -> Result<CredentialVersion, AccountStoreError> {
        validate_password(new_password)?;
        let connection = self.connection()?;
        let stored =
            get_stored_account(&connection, id)?.ok_or(AccountStoreError::AccountNotFound)?;
        if !stored.summary.enabled
            || stored.summary.credential_version != expected_version
            || !verify_password(current_password, &stored.password_hash)
        {
            return Err(AccountStoreError::InvalidCredentials);
        }
        require_distinct_password(current_password, new_password)?;
        let password_hash = hash_password(new_password)?;
        let updated = connection
            .execute(
                "UPDATE remote_accounts SET password_hash = ?2, must_change_password = 0
                 WHERE id = ?1 AND enabled = 1 AND password_hash = ?3",
                params![id, password_hash, stored.password_hash],
            )
            .map_err(|_| AccountStoreError::StoreUnavailable)?;
        if updated == 0 {
            return Err(AccountStoreError::InvalidCredentials);
        }
        Ok(credential_version(&password_hash))
    }

    pub(super) fn get_enabled_account(
        &self,
        id: &str,
    ) -> Result<Option<AccountSummary>, AccountStoreError> {
        let connection = self.connection()?;
        let account = get_account(&connection, id)?;
        Ok(account.filter(|account| account.enabled))
    }
}

#[tauri::command]
pub(super) fn get_remote_account_status(
    data_directory: State<'_, crate::ApplicationDataDirectory>,
) -> Result<RemoteAccountStatus, String> {
    AccountStore::new(&data_directory.0)
        .status()
        .map_err(|error| error.code().to_string())
}

#[tauri::command]
pub(super) async fn create_initial_remote_administrator(
    data_directory: State<'_, crate::ApplicationDataDirectory>,
    username: String,
    password: String,
) -> Result<RemoteAccountStatus, String> {
    let directory = data_directory.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = AccountStore::new(&directory);
        store
            .create_initial_administrator(&username, &password)
            .map_err(|error| error.code().to_string())?;
        store.status().map_err(|error| error.code().to_string())
    })
    .await
    .map_err(|_| AccountStoreError::StoreUnavailable.code().to_string())?
}

#[tauri::command]
pub(super) async fn reset_remote_administrator_password(
    data_directory: State<'_, crate::ApplicationDataDirectory>,
    manager: State<'_, RemoteAccessManager>,
    username: String,
    password: String,
) -> Result<RemoteAccountStatus, String> {
    let directory = data_directory.0.clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        let store = AccountStore::new(&directory);
        let administrator = store
            .reset_administrator_password(&username, &password)
            .map_err(|error| error.code().to_string())?;
        store
            .status()
            .map(|status| (administrator.id, status))
            .map_err(|error| error.code().to_string())
    })
    .await
    .map_err(|_| AccountStoreError::StoreUnavailable.code().to_string())??;
    let (administrator_id, status) = status;
    manager.revoke_account_sessions(&administrator_id);
    Ok(status)
}

fn insert_account(
    transaction: &rusqlite::Transaction<'_>,
    username: &str,
    password_hash: &str,
    role: AccountRole,
    must_change_password: bool,
) -> Result<AccountSummary, AccountStoreError> {
    let id = Uuid::new_v4().to_string();
    let created_at = timestamp();
    transaction
        .execute(
            "INSERT INTO remote_accounts(id, username, password_hash, role, enabled, must_change_password, created_at)
             VALUES(?1, ?2, ?3, ?4, 1, ?5, ?6)",
            params![id, username, password_hash, role.as_str(), must_change_password, created_at],
        )
        .map_err(|error| match error {
            rusqlite::Error::SqliteFailure(code, _)
                if code.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                AccountStoreError::DuplicateUsername
            }
            _ => AccountStoreError::StoreUnavailable,
        })?;
    get_account(transaction, &id)?.ok_or(AccountStoreError::StoreUnavailable)
}

fn get_account(
    connection: &Connection,
    id: &str,
) -> Result<Option<AccountSummary>, AccountStoreError> {
    connection
        .query_row(
            "SELECT id, username, role, enabled, must_change_password, created_at, last_login_at, password_hash
             FROM remote_accounts WHERE id = ?1",
            [id],
            account_summary_from_row,
        )
        .optional()
        .map_err(|_| AccountStoreError::StoreUnavailable)
}

fn get_stored_account(
    connection: &Connection,
    id: &str,
) -> Result<Option<StoredAccount>, AccountStoreError> {
    connection
        .query_row(
            "SELECT id, username, password_hash, role, enabled, must_change_password, created_at, last_login_at
             FROM remote_accounts WHERE id = ?1",
            [id],
            stored_account_from_row,
        )
        .optional()
        .map_err(|_| AccountStoreError::StoreUnavailable)
}

fn account_summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountSummary> {
    Ok(AccountSummary {
        credential_version: credential_version(&row.get::<_, String>(7)?),
        id: row.get(0)?,
        username: row.get(1)?,
        role: AccountRole::parse(&row.get::<_, String>(2)?)?,
        enabled: row.get(3)?,
        must_change_password: row.get(4)?,
        created_at: row.get(5)?,
        last_login_at: row.get(6)?,
    })
}

fn stored_account_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredAccount> {
    let password_hash: String = row.get(2)?;
    Ok(StoredAccount {
        summary: AccountSummary {
            credential_version: credential_version(&password_hash),
            id: row.get(0)?,
            username: row.get(1)?,
            role: AccountRole::parse(&row.get::<_, String>(3)?)?,
            enabled: row.get(4)?,
            must_change_password: row.get(5)?,
            created_at: row.get(6)?,
            last_login_at: row.get(7)?,
        },
        password_hash,
    })
}

fn enabled_administrator_count(connection: &Connection) -> Result<usize, AccountStoreError> {
    let count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM remote_accounts WHERE role = 'administrator' AND enabled = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| AccountStoreError::StoreUnavailable)?;
    Ok(count.max(0) as usize)
}

fn normalize_username(username: &str) -> Result<String, AccountStoreError> {
    let username = username.trim();
    if !(MIN_USERNAME_BYTES..=MAX_USERNAME_BYTES).contains(&username.len())
        || !username
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
    {
        return Err(AccountStoreError::InvalidUsername);
    }
    Ok(username.to_ascii_lowercase())
}

fn validate_password(password: &str) -> Result<(), AccountStoreError> {
    if password.chars().count() < MIN_PASSWORD_CHARACTERS || password.len() > MAX_PASSWORD_BYTES {
        return Err(AccountStoreError::InvalidPassword);
    }
    Ok(())
}

fn require_distinct_password(current: &str, replacement: &str) -> Result<(), AccountStoreError> {
    if current == replacement {
        Err(AccountStoreError::InvalidPassword)
    } else {
        Ok(())
    }
}

fn argon2id() -> Argon2<'static> {
    let parameters = Params::new(ARGON2_MEMORY_KIB, ARGON2_ITERATIONS, ARGON2_LANES, None)
        .expect("fixed Argon2id parameters are valid");
    Argon2::new(Algorithm::Argon2id, Version::V0x13, parameters)
}

fn hash_password(password: &str) -> Result<String, AccountStoreError> {
    argon2id()
        .hash_password(password.as_bytes())
        .map(|hash| hash.to_string())
        .map_err(|_| AccountStoreError::PasswordHashFailed)
}

fn verify_password(password: &str, stored_hash: &str) -> bool {
    if stored_hash.len() > 512 {
        return false;
    }
    let Ok(parsed) = PasswordHash::new(stored_hash) else {
        return false;
    };
    if parsed.algorithm.as_str() != "argon2id"
        || parsed
            .params
            .get("m")
            .is_none_or(|value| value.as_str() != "19456")
        || parsed
            .params
            .get("t")
            .is_none_or(|value| value.as_str() != "2")
        || parsed
            .params
            .get("p")
            .is_none_or(|value| value.as_str() != "1")
    {
        return false;
    }
    argon2id()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn dummy_password_work(password: &str) -> Result<(), AccountStoreError> {
    argon2id()
        .hash_password(password.as_bytes())
        .map(|_| ())
        .map_err(|_| AccountStoreError::PasswordHashFailed)
}

fn timestamp() -> String {
    OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "onesync-account-store-test-{}-{}",
                std::process::id(),
                NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn store(&self) -> AccountStore {
            AccountStore::new(&self.0)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn r6_remote_replacement_policy_requires_a_distinct_value() {
        assert!(require_distinct_password("one", "two").is_ok());
        assert!(matches!(
            require_distinct_password("one", "one"),
            Err(AccountStoreError::InvalidPassword)
        ));
    }

    #[test]
    fn first_administrator_is_bootstrapped_locally_and_password_is_hashed() {
        let fixture = Fixture::new();
        let store = fixture.store();

        let admin = store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();

        assert_eq!(admin.username, "owner");
        assert_eq!(admin.role, AccountRole::Administrator);
        assert!(matches!(
            store.create_initial_administrator("second", "another strong password"),
            Err(AccountStoreError::AdministratorExists)
        ));
        let database = std::fs::read(fixture.0.join(ACCOUNT_DATABASE_NAME)).unwrap();
        assert!(!String::from_utf8_lossy(&database).contains("correct horse battery staple"));
        assert!(
            store
                .authenticate("OWNER", "correct horse battery staple")
                .unwrap()
                .is_some()
        );
        assert!(
            store
                .authenticate("owner", "incorrect password")
                .unwrap()
                .is_none()
        );
        assert!(
            store
                .authenticate("missing", "incorrect password")
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn public_registration_is_closed_by_default_and_only_creates_standard_users() {
        let fixture = Fixture::new();
        let store = fixture.store();
        store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();

        assert!(matches!(
            store.register_standard_user("member", "a different strong password"),
            Err(AccountStoreError::RegistrationDisabled)
        ));
        let status = store.set_self_registration_enabled(true).unwrap();
        assert!(status.self_registration_enabled);
        let member = store
            .register_standard_user("Member", "a different strong password")
            .unwrap();
        assert_eq!(member.username, "member");
        assert_eq!(member.role, AccountRole::StandardUser);
    }

    #[test]
    fn usernames_are_unique_case_insensitively_and_inputs_are_bounded() {
        let fixture = Fixture::new();
        let store = fixture.store();
        store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();
        store.set_self_registration_enabled(true).unwrap();

        assert!(matches!(
            store.register_standard_user("OWNER", "another strong password"),
            Err(AccountStoreError::DuplicateUsername)
        ));
        assert!(matches!(
            store.register_standard_user("x", "another strong password"),
            Err(AccountStoreError::InvalidUsername)
        ));
        assert!(matches!(
            store.register_standard_user("member", "short"),
            Err(AccountStoreError::InvalidPassword)
        ));
    }

    #[test]
    fn last_enabled_administrator_cannot_be_demoted_disabled_or_deleted() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let admin = store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();

        assert!(matches!(
            store.update_account(&admin.id, Some(AccountRole::StandardUser), None),
            Err(AccountStoreError::LastAdministrator)
        ));
        assert!(matches!(
            store.update_account(&admin.id, None, Some(false)),
            Err(AccountStoreError::LastAdministrator)
        ));
        assert!(matches!(
            store.delete_account(&admin.id),
            Err(AccountStoreError::LastAdministrator)
        ));
    }

    #[test]
    fn admin_can_disable_registration_and_account_queries_are_paged() {
        let fixture = Fixture::new();
        let store = fixture.store();
        store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();
        let first = store
            .create_account(
                "member-one",
                "another strong password",
                AccountRole::StandardUser,
                true,
            )
            .unwrap();
        store
            .create_account(
                "member-two",
                "another strong password",
                AccountRole::StandardUser,
                false,
            )
            .unwrap();
        store.set_self_registration_enabled(true).unwrap();

        let page = store.list_accounts(Some("MEMBER"), None, 1, 25).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.first_item, 1);
        assert_eq!(page.last_item, 2);
        assert!(
            page.items
                .iter()
                .any(|account| account.id == first.id && account.must_change_password)
        );
        assert!(matches!(
            store.list_accounts(Some(&"x".repeat(129)), None, 1, 25),
            Err(AccountStoreError::InvalidQuery)
        ));
        assert!(
            !store
                .set_self_registration_enabled(false)
                .unwrap()
                .self_registration_enabled
        );
    }

    #[test]
    fn password_recovery_rotates_non_serialized_credential_version() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let account = store
            .create_initial_administrator("Owner", "original strong password")
            .unwrap();
        let previous = account.credential_version;
        let recovered = store
            .reset_administrator_password("Owner", "new strong recovery password")
            .unwrap();
        assert_ne!(previous, recovered.credential_version);
        let current = store.get_enabled_account(&account.id).unwrap().unwrap();
        assert_eq!(recovered.credential_version, current.credential_version);
        let public = serde_json::to_value(&current).unwrap();
        assert!(public.get("credentialVersion").is_none());
        assert!(matches!(
            store.change_password(
                &account.id,
                previous,
                "new strong recovery password",
                "another strong password"
            ),
            Err(AccountStoreError::InvalidCredentials)
        ));
    }
    #[test]
    fn password_change_requires_the_current_password_and_reset_requires_change() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let account = store
            .create_initial_administrator("Owner", "correct horse battery staple")
            .unwrap();

        assert!(matches!(
            store.change_password(
                &account.id,
                account.credential_version,
                "wrong current password",
                "new strong password"
            ),
            Err(AccountStoreError::InvalidCredentials)
        ));
        store
            .change_password(
                &account.id,
                account.credential_version,
                "correct horse battery staple",
                "new strong password",
            )
            .unwrap();
        assert!(
            store
                .authenticate("owner", "new strong password")
                .unwrap()
                .is_some()
        );

        store
            .reset_password(&account.id, "temporary strong password")
            .unwrap();
        let reset = store.get_enabled_account(&account.id).unwrap().unwrap();
        assert!(reset.must_change_password);
        assert!(
            store
                .authenticate("owner", "temporary strong password")
                .unwrap()
                .is_some()
        );

        let local_recovery = store
            .reset_administrator_password("OWNER", "local recovery password")
            .unwrap();
        assert!(local_recovery.must_change_password);
        assert!(
            store
                .authenticate("owner", "local recovery password")
                .unwrap()
                .is_some()
        );
    }
}
