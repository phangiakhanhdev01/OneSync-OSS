# Contributing to OneSync

For ordinary bugs, open a GitHub issue with the OneSync version, Windows version, expected behavior, actual behavior, and steps to reproduce using disposable folders. Remove personal paths, filenames, account information, and logs containing real data. Report vulnerabilities through the [security policy](SECURITY.md), not a public issue.

1. Set up Windows development using the [build guide](docs/BUILDING.md).
2. Keep changes focused. Preserve sync behavior and compatibility with existing settings and History unless the change explicitly addresses them.
3. Add or update tests and run the relevant checks below. Use [TESTING.md](docs/TESTING.md) for Desktop WebDriverIO and LAN Playwright instructions.
4. Open a pull request describing what changed, how you verified it, and what you could not test.

```powershell
npm test
npm run lint
npm run format:check
npm run typecheck
npm run check:repo
npm run lint:md
npm run test:tauri:rust
```

Use synthetic fixture data in tests and screenshots. Do not commit keys, personal settings, private reports, or built executables. Contributions are submitted under the repository's [MIT License](LICENSE); preserve existing copyright and third-party notices.
