# Security policy

## Report an issue privately

Use the repository's **Security** tab and select **Report a vulnerability**. Do not post security details, credentials, or private user data in a public issue or pull request. If the button is unavailable, ask the maintainer for a private contact method without posting details.

Include the affected version or commit, the affected component (Desktop, LAN, or packaging), the impact, and concise steps or a description that uses synthetic data. Do not test against someone else's OneSync installation.

## Safe operation

Use [Remote Access](docs/REMOTE_ACCESS.md) only on a trusted local network. Do not forward its port to the internet. The source distribution does not include Windows executables. See [dependency checks and package verification](docs/SECURITY-CHECKS.md) for how this project verifies changes and local builds.
