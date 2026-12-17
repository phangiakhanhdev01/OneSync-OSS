# OneSync

OneSync is a Windows desktop application for one-way and two-way folder sync, built with Tauri 2, Rust, React, TypeScript, and shadcn/ui. Deletions do not propagate to the other folder.

Remote Access provides status and History in a browser on the same trusted LAN. Administrators can manage remote accounts; remote users cannot edit sync profiles or start or stop syncing. Keep the service off the public internet. See the [Remote Access guide](docs/REMOTE_ACCESS.md).

## Build from source

Use Windows x64, Node.js 26 LTS (see `.node-version`), and Rust 1.94 or newer. Install the Windows C++ build tools and WebView2 as described in the [build guide](docs/BUILDING.md).

```powershell
npm ci
npm ci --prefix tauri-ui
npm start
```

Try your first sync with disposable folders. Choose source and destination folders that neither contain nor sit within OneSync's live application-data folder. If a whole-drive profile overlaps that folder, choose a narrower folder. For local Setup and Portable builds, see the [packaging instructions](docs/BUILDING.md#build-setup-and-portable). This source distribution does not include Windows installers.

On Windows, OneSync skips replacement of an existing file when it cannot verify that the staged copy has the same Windows access policy. Check History for the warning. OneSync does not copy the source file's permissions onto the destination.

## Contribute

Start with the [contribution guide](CONTRIBUTING.md), [project structure](docs/PROJECT_STRUCTURE.md), and [test guide](docs/TESTING.md). Report security concerns privately using the [security policy](SECURITY.md).

## License

OneSync source is available under the [MIT License](LICENSE). Third-party components retain their own licenses. See the [dependency notices](THIRD-PARTY-NOTICES.md) and [shadcn/ui license](LICENSES/shadcn-ui.txt) for registry components included in the source tree.
