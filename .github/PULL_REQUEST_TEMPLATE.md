# Yêu cầu và phạm vi

- Requirement ID(s) / tiêu chí chấp nhận:
- Phạm vi bị ảnh hưởng: Tauri UI / Rust / IPC / Setup-Portable / tài liệu migration
- Mức rủi ro: Cao / Trung bình / Thấp

## Truy vết kiểm thử

| Tiêu chí / ID | Test hoặc kiểm tra | Kết quả |
| --- | --- | --- |
|  |  |  |

## Kiểm tra đã chạy

- [ ] `npm run check:repo` và `npm run lint:md` ở thư mục gốc
- [ ] `node tauri-ui/scripts/sync-product-version.cjs --check` ở thư mục gốc
- [ ] `npm run test:unit --prefix tauri-ui`, `npm run format:check`, `npm run lint`, `npm run lint:css` và `npm run typecheck` (nếu thay đổi giao diện)
- [ ] `npm run build:remote --prefix tauri-ui`; đã kiểm tra và cập nhật `tauri-ui/src-tauri/remote-assets/` nếu cần
- [ ] `npm run licenses:generate --prefix tauri-ui`; đã kiểm tra và cập nhật `THIRD-PARTY-NOTICES.md` nếu cần
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` (nếu thay đổi Rust)
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings` (nếu thay đổi Rust)
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --all-features --locked` (nếu thay đổi Rust)
- [ ] `npm run test:wdio` (nếu thay đổi luồng desktop/IPC hoặc hành vi Tauri end-to-end)
- [ ] Kiểm tra native UI / Setup / Portable / VM (nếu thay đổi yêu cầu các môi trường đó)

## Lỗi, giới hạn và bằng chứng

- Test bị bỏ qua/chưa chạy và lý do:
- Defect/rủi ro còn mở:
- Artifact, log hoặc báo cáo:

Xem [quy trình STLC Tauri](../docs/STLC.md) để chọn lớp test, fixture và tiêu chí đóng kiểm thử.
