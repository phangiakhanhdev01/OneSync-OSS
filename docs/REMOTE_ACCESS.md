# OneSync remote access

Remote access provides a read-only view of sync status and History to browsers on the same trusted local network. It does not expose profile editing, sync controls, History deletion, filesystem paths, or the Tauri command bridge.

## Enable remote access

1. Open **Settings** in OneSync and turn on **Remote access**.
2. On each client device, download the OneSync root CA from the certificate link shown in Settings. On the remote sign-in page, use **Download root CA certificate**.
3. Compare the downloaded root CA's SHA-256 fingerprint with the value shown in OneSync. Stop if the fingerprints do not match.
4. Install the verified CA certificate in that browser device's **Trusted Root Certification Authorities** store (`Current User > Trusted Root Certification Authorities` or `Local Machine > Trusted Root Certification Authorities`). Do not put it in **Intermediate Certification Authorities**. For a VMware browser, import the certificate inside the guest OS, then open the HTTPS link shown in Settings again.
5. Choose an account sign-in or Guest access after the browser reports a secure connection.

OneSync serves HTTPS on TCP port 443 and publishes `onesync.local` on the selected LAN interface with mDNS. The link omits the port because HTTPS uses 443 by default. If that name is already in use, mDNS resolves the conflict with a suffixed `.local` name and OneSync shows the matching link and server certificate SAN. Client devices must support mDNS `.local` name resolution and be on the same LAN. OneSync does not create a Windows Firewall rule or configure router forwarding. If Windows Firewall blocks the connection, allow OneSync only on the private network you trust. Do not expose this listener through router forwarding or an Internet-facing tunnel.

The Remote access toggle is saved with the other application settings. When it is on, OneSync starts the LAN service on the next application launch; turn it off before closing OneSync to keep the listener off. The CA identity and its fingerprint are persisted with the active Setup or Portable data directory, so the CA remains stable across restarts. On Windows, DPAPI protects the CA private key at rest. Each server leaf certificate has the `.local` hostname and LAN IP in Subject Alternative Name, explicitly sets `CA:FALSE`, includes `serverAuth`, and is valid for 180 days. OneSync renews it every 90 days while the service is running and retries a failed renewal after six hours. TCP port 443 must be available; OneSync does not fall back to a random port.

If only one member of an existing CA pair remains, the pair cannot be read or validated, or the CA has expired, the Remote listener does not start. OneSync does not silently replace that identity. For a Portable copy moved between Windows accounts, try the original account; only restore original CA material from a trusted backup. If the original identity cannot be recovered, treat replacement as a deliberate trust change: remove trust in the retired CA on client devices and verify the new fingerprint against the host before trusting it. Normal server certificate renewal does not require changing the trusted CA.

## Accounts and roles

Accounts are local to the current Setup or Portable data directory. They are not cloud identities and are not shared across Windows profiles or separate OneSync data folders.

- Create the first **Administrator** in OneSync **Settings**. A browser cannot claim the first Administrator.
- Administrators sign in with a username and password. They do not need a Guest pairing code.
- Administrators can create accounts, change roles, enable or disable accounts, reset passwords, revoke sessions, and enable or disable Standard User self-registration.
- Self-registration is off by default. When enabled, registration can create **Standard User** accounts only; it can never create an Administrator.
- **Standard User** and **Guest** can view sync status and paged History and download files recorded as successful copies. They cannot edit profiles, control sync, or manage accounts.
- Share the Guest pairing code from **Settings** privately, only with someone who should see History and download eligible files. Do not put it in a link, screenshot, or group chat. Enter it only on the verified HTTPS address from the host.
- The code changes every five minutes. If you shared it by mistake, turn off **Remote access** to end active sessions. Generating a new code prevents new pairings with the old code but does not sign out a Guest who has already paired.

At least one enabled Administrator must remain. The web API checks account roles on each request; hiding account-management controls in the browser is not the access-control boundary.

## Sessions and data

- Browser sessions use a `Secure`, `HttpOnly`, `SameSite=Lax` cookie for up to 12 hours. Closing and reopening the same link in the same browser profile preserves the session while OneSync and Remote access remain active.
- Pairing or signing in again in the same browser replaces that browser's previous session. Other browser profiles have independent sessions.
- OneSync stores account usernames, roles, enablement state, and Argon2id password hashes in `remote_accounts.sqlite` inside the active application data directory. Plaintext passwords are not stored.
- Administrators may reset a user's password. That user must change the temporary password before using the remote dashboard.
- Turning off Remote access or exiting OneSync ends every active session. Account and Guest sessions are held in memory and must sign in or pair again after an application restart.
- The browser provides Overview, Profiles, History, Settings, About, and account pages. The LAN view is a React app using shadcn/ui (Radix Rhea) and the same OneSync theme as Desktop; Rust serves its embedded Vite bundle. Overview refreshes summary counts, per-profile progress and recent activity while it is visible. Profiles supports search, name order, paging, and read-only sync settings. History supports profile/unassigned, status, file-name, activity, date, and size filters; sorting; row density; resizable columns; paging; and eligible downloads. Settings shows browser theme controls and selected host preferences without allowing changes. About shows version, install type, a storage-mode description, the sync guide, and published release notes. OneSync configuration and sync controls remain on the host. Host paths, detailed filter patterns, recovery locations, draft release notes, and pairing credentials are not returned; file names and safe configuration metadata are shown.
- Downloads are permitted only for successful copy events whose current file resolves inside that profile's configured source or destination folder. The server does not accept a filesystem path from the browser.

History and Accounts use page-size choices of 25, 50, and 100, with first/previous/next/last controls and direct page entry. The remote view follows OneSync's light/dark palette, responsive navigation, and table behavior.

## Password storage

Passwords are hashed with Argon2id and a unique generated salt. Login failures use a generic message to avoid disclosing whether a username exists. The login endpoint is rate-limited by the connecting LAN address.

OneSync uses a private, self-signed root CA because public certificate authorities cannot issue publicly trusted certificates for the private `.local` hostname and LAN IP. The root has `Basic Constraints: CA:TRUE` and `keyCertSign`; the server leaf is signed by that root. Browsers do not trust the private CA automatically. Import the CA only after verifying its SHA-256 fingerprint through a trusted channel. If the CA is not installed, the browser warning is expected and users should not enter credentials or a Guest pairing code.
