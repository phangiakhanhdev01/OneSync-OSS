# Yêu cầu và phạm vi

- Requirement ID(s) / tiêu chí chấp nhận:
- Phạm vi bị ảnh hưởng: Tauri UI / Rust / IPC / Setup-Portable / tài liệu migration
- Mức rủi ro: Cao / Trung bình / Thấp

## Truy vết kiểm thử

| Tiêu chí / ID | Test hoặc kiểm tra | Kết quả |
| --- | --- | --- |
|  |  |  |

## Kiểm tra đã chạy

- [ ] `npm test` trong `tauri-ui/` (nếu thay đổi Tauri UI/build script)
- [ ] `npm run lint` và `npm exec -- tsc -b --pretty false` (nếu thay đổi Tauri frontend)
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
