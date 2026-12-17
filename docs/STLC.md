# Quy trình kiểm thử phần mềm (STLC) — OneSync Tauri

Tài liệu này chuẩn hóa vòng đời kiểm thử cho sản phẩm Tauri trong [`tauri-ui/`](../tauri-ui/README.md). Tauri là runtime duy nhất trong workspace đang hoạt động; kết quả từ các bản cũ không thay thế bằng chứng cho Tauri.

## Nguyên tắc

- Mọi yêu cầu có thể kiểm thử phải có mã ổn định, tiêu chí chấp nhận và liên kết tới ít nhất một test phù hợp hoặc lý do chưa tự động hóa.
- Ưu tiên kiểm tra ở lớp gần lỗi nhất: Rust unit/integration cho logic native, Vitest cho React/service, WDIO cho cầu nối IPC và hành vi desktop.
- `mockIPC` kiểm tra hợp đồng phía UI nhưng không chứng minh Rust command hoặc quyền Tauri hoạt động. Chỉ test desktop thật qua WDIO mới kiểm chứng đường đi UI → IPC → Rust cho các luồng WDIO bao phủ.
- Mọi test thao tác filesystem, History, settings hoặc profile phải dùng fixture cô lập. Không dùng thư mục đồng bộ, SQLite hay dữ liệu app thật của người dùng.
- Test phải xác định được kết quả bằng assertion; không biến timeout, retry, skip hoặc coverage thành bằng chứng pass.
- Kiểm thử tự động không chứng minh các yêu cầu hệ điều hành, cài đặt sạch/nâng cấp, thông báo, tray hoặc screen reader nếu luồng đó chưa được chạy trong môi trường tương ứng.

## Các giai đoạn và cổng vào/ra

| Giai đoạn | Công việc | Điều kiện hoàn tất |
| --- | --- | --- |
| 1. Phân tích yêu cầu | Gán ID như `TAURI-SYNC-001`; xác định runtime, dữ liệu/IPC bị ảnh hưởng, tiêu chí chấp nhận, mức rủi ro và hành vi lỗi. | Không còn tiêu chí mơ hồ; yêu cầu bảo mật, lưu trữ, tương thích và UX có hành vi quan sát được. |
| 2. Lập kế hoạch | Chọn lớp test, dữ liệu fixture, hệ điều hành/môi trường, lệnh cần chạy và kiểm tra thủ công cần thiết theo rủi ro. | PR nêu rõ phạm vi Tauri, test bắt buộc và giới hạn kiểm chứng. |
| 3. Thiết kế test | Tạo test trace tới ID yêu cầu; bao gồm đường thành công, lỗi, biên, trạng thái rỗng và hồi phục phù hợp. | Test mới thất bại nếu hành vi yêu cầu bị phá; dữ liệu và cleanup cô lập, lặp lại được. |
| 4. Chuẩn bị môi trường | Cài dependency theo lockfile, dùng Windows x64/WebView2 cho WDIO, Rust stable hỗ trợ `rust-version` trong Cargo manifest; xác minh driver và biến môi trường cần thiết. | Môi trường, phiên bản runtime, fixture và điều kiện ngoại vi được ghi nhận; không phụ thuộc tài khoản/dữ liệu thật. |
| 5. Thực thi | Chạy các gate tự động theo thứ tự dưới đây; bổ sung kiểm tra cài đặt, portable, thiết bị hoặc trợ năng nếu phạm vi yêu cầu. | Các gate liên quan pass; lỗi có log/báo cáo; skip và kiểm tra chưa chạy được ghi rõ. |
| 6. Quản lý lỗi | Ghi bước tái hiện, kết quả mong đợi/thực tế, phiên bản, môi trường, mức độ ảnh hưởng, log và test hồi quy. | Lỗi được sửa và có test hồi quy, được chấp nhận có chủ đích, hoặc được chuyển tiếp với rủi ro/owner rõ ràng. |
| 7. Đóng kiểm thử | Rà soát truy vết, gate, defect, coverage thay đổi và kiểm tra thủ công còn lại. | Đạt tiêu chí thoát bên dưới; báo cáo phân biệt rõ điều đã kiểm chứng và điều còn mở. |

### Phân loại rủi ro

- **Cao:** mất/hỏng dữ liệu, sao chép sai hoặc xóa ngoài phạm vi, bỏ qua kiểm tra quyền/đường dẫn, lệch trạng thái đồng bộ, migration/atomic write, lỗi IPC có thể gây tác động filesystem. Bắt buộc test hồi quy tự động ở Rust hoặc desktop IPC tùy đường lỗi.
- **Trung bình:** lifecycle profile/tray, SQLite History, settings, import/export, thông báo, startup và lỗi phục hồi. Cần test logic cùng test tích hợp phù hợp; yêu cầu OS cần kiểm tra trên Windows thật/VM.
- **Thấp:** bố cục, bản dịch, theme và trạng thái hiển thị không làm thay đổi dữ liệu. Cần component test; thao tác/focus/responsive thực tế được bổ sung WDIO khi ảnh hưởng luồng desktop.

## Phân tầng và ma trận truy vết hiện tại

Các đường dẫn dưới đây là điểm bắt đầu để thêm test vào suite hiện có. Mỗi thay đổi mới phải ghi ID yêu cầu trong mô tả PR và liên kết ID đó với tên test hoặc file test. Nếu hành vi chưa có test, ghi rõ quyết định và rủi ro thay vì tuyên bố đã được bao phủ.

| Nhóm yêu cầu / bằng chứng | Lớp test và nguồn hiện có |
| --- | --- |
| Hợp đồng command/event, chuẩn hóa lỗi và gọi IPC ở TypeScript | Unit service: [`desktop.test.ts`](../tauri-ui/src/services/desktop.test.ts), triển khai typed bridge: [`desktop.ts`](../tauri-ui/src/services/desktop.ts). |
| Luồng UI sử dụng IPC giả, cập nhật dữ liệu và trạng thái | Component/integration với `mockIPC`: [`App.mockIPC.test.tsx`](../tauri-ui/src/App.mockIPC.test.tsx), các luồng trang: [`App.test.tsx`](../tauri-ui/src/App.test.tsx). Đây không phải kiểm thử Rust thật. |
| Khởi động frontend, cấu hình desktop và localization | [`main.test.tsx`](../tauri-ui/src/main.test.tsx), [`i18n.test.ts`](../tauri-ui/src/i18n.test.ts). |
| Preview/xóa History, lỗi, thay đổi lựa chọn và race condition | [`HistoryDeletionDialog.test.tsx`](../tauri-ui/src/features/history/HistoryDeletionDialog.test.tsx), [`history_store.rs`](../tauri-ui/src-tauri/tests/history_store.rs). |
| So sánh, reconcile và sao chép file; snapshot, xung đột và file thay đổi giữa lúc xử lý | [`sync_compare.rs`](../tauri-ui/src-tauri/tests/sync_compare.rs), [`sync_reconcile.rs`](../tauri-ui/src-tauri/tests/sync_reconcile.rs), [`sync_copy.rs`](../tauri-ui/src-tauri/tests/sync_copy.rs). |
| Thống kê, recovery và trạng thái native | Unit test gần module trong [`sync_stats.rs`](../tauri-ui/src-tauri/src/sync_stats.rs), [`lib.rs`](../tauri-ui/src-tauri/src/lib.rs), [`tray.rs`](../tauri-ui/src-tauri/src/tray.rs). |
| Tương tác desktop thật: điều hướng, focus, responsive, tạo profile, sync, pause, History và xác nhận file được copy | WDIO: [`desktop-flows.wdio.cjs`](../tauri-ui/wdio/specs/desktop-flows.wdio.cjs). WDIO chỉ bao phủ các luồng được viết trong spec, không đại diện cho toàn bộ OS lifecycle. |
| Watcher/WebView2 với khối lượng dữ liệu cô lập | Native UI smoke qua `npm run test:native-ui`; đây là harness riêng, không thay thế WDIO hay test gói phát hành. |
| Setup/Portable, cài sạch/nâng cấp, tray/autostart/notification, thiết bị tháo lắp và screen reader | Kiểm thử phát hành/hệ điều hành riêng trên VM hoặc tài khoản Windows cô lập. Không coi unit/component/WDIO hiện tại là bằng chứng cho mục này nếu chưa chạy và lưu kết quả. |

## Chiến lược chọn test

| Lớp | Dùng khi | Bằng chứng / giới hạn |
| --- | --- | --- |
| Rust unit | Thuật toán, validate, trạng thái, chuyển đổi dữ liệu, error mapping thuần. | Nhanh và cô lập; không tự xác minh WebView, quyền hệ điều hành hay gói cài. |
| Rust integration | SQLite, filesystem, watcher/reconcile/copy và tương tác nhiều module. | Dùng temp directory/database riêng, teardown chắc chắn; giữ fixture nhỏ và xác định. |
| React/Vitest | Component, trạng thái UI, localization, typed service, lỗi và biên dữ liệu. | Dùng `mockIPC` khi cần; assert nội dung/role/hành vi quan sát được thay vì chi tiết triển khai. |
| WDIO/Tauri | Các luồng desktop quan trọng cần kiểm chứng runtime và bridge thật. | Windows/WebView2, driver và debug binary; chạy tuần tự, fixture source/destination riêng; lưu screenshot/log khi fail. |
| Native/package/manual | Yêu cầu phụ thuộc tray, startup, notification, installer, Portable hoặc thiết bị thật. | Ghi rõ build ID, VM/account sạch, dữ liệu trước/sau, bước thực hiện, kết quả và bằng chứng. |

## Môi trường kiểm thử

- Chạy từ `tauri-ui/` trên Windows x64. Dùng Node.js 26 LTS (`.node-version`) và `npm ci`; không đổi lockfile trong một lượt chỉ kiểm thử.
- Dùng Rust stable và cài các component `rustfmt`, `clippy`; toolchain phải tương thích `rust-version` trong [`Cargo.toml`](../tauri-ui/src-tauri/Cargo.toml).
- WDIO dùng WebView2 cùng Tauri driver/EdgeDriver được runner cài theo cấu hình; app debug được biên dịch từ source. Ghi lại phiên bản Windows, Node, Rust và lỗi driver nếu môi trường không khởi động.
- Fixture test đặt trong thư mục tạm hoặc workspace test; không trỏ test phá hủy tới profile sync cá nhân. Dọn fixture sau khi test, kể cả khi fail.
- Setup/Portable smoke phải dùng VM hoặc tài khoản cô lập; kiểm tra vị trí dữ liệu, đường dẫn EXE và khả năng ghi trước khi chạy. Giữ artifact/log, không tái sử dụng dữ liệu cũ nếu mục tiêu là clean-account install.

## Thứ tự chạy và gate tự động

Từ `tauri-ui/`, chạy các gate cục bộ sau cho thay đổi Tauri. CI tương ứng nằm trong [`quality.yml`](../.github/workflows/quality.yml).

```powershell
npm ci
npm test
npm run lint
npm exec -- tsc -b --pretty false
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --all-features --locked
npm run test:wdio
```

Chạy `npm run test:native-ui` khi thay đổi liên quan watcher, event tiến trình hoặc runtime WebView. Chỉ chạy test Setup/Portable khi có build artifact phù hợp; kiểm thử cài đặt/nâng cấp sạch là gate phát hành riêng. Không dùng một lệnh build debug để kết luận gói Setup/Portable đã được kiểm thử.

CI hiện đã thực thi UI tests, lint, TypeScript, Rust fmt, Clippy, Cargo test và WDIO trên Windows. WDIO failure screenshots được lưu thành artifact. Build Setup/Portable là job dispatch riêng sau quality job; xem trạng thái workflow và artifact thực tế trước khi ghi nhận kết quả. CI pass chỉ chứng minh các gate đã chạy trong job đó.

## Quản lý defect

Mỗi defect cần có:

1. ID yêu cầu/test liên quan và mức ảnh hưởng/rủi ro.
2. Commit hoặc build, hệ điều hành/runtime, thiết lập dữ liệu/thiết bị liên quan.
3. Bước tái hiện tối thiểu, kết quả mong đợi và kết quả thực tế.
4. Log an toàn, screenshot/trace nếu hữu ích; không đưa nội dung file, bí mật hoặc đường dẫn nhạy cảm vào log công khai.
5. Test hồi quy mới hoặc được mở rộng, cùng gate đã chạy sau khi sửa.

Ưu tiên: **Blocker** (mất dữ liệu, thao tác phá hủy sai, app không khởi động), **Major** (luồng chính hoặc IPC sai/chặn thao tác), **Normal** (tính năng phụ có workaround), **Minor** (hiển thị/khả dụng nhỏ). Không đóng defect chỉ vì không tái hiện một lần; ghi điều kiện và số lần thử. Skip phải có lý do, điều kiện môi trường, người theo dõi và bước thay thế; skip không đạt gate.

## Tiêu chí thoát và báo cáo

Chỉ đánh dấu kiểm thử hoàn tất khi:

- Tiêu chí chấp nhận được truy tới test hoặc kiểm tra thủ công cụ thể.
- Tất cả gate CI/local liên quan pass; defect Blocker/Major đã đóng hoặc có chấp thuận/rủi ro được ghi nhận.
- Không có test mới bị `.only`, `.skip`/pending ngoài ngoại lệ được giải thích; không có fixture hoặc dữ liệu cá nhân còn sót.
- Báo cáo ghi phiên bản source/build, môi trường, lệnh và kết quả, test thất bại/skip, coverage nếu đã đo, artifact tham chiếu và kiểm tra chưa thực hiện.
- Với test thủ công, ghi người chạy, thời gian, VM/account, build ID, bước, kết quả và bằng chứng. Nêu riêng các yêu cầu OS/package chưa kiểm chứng.

Coverage dùng để tìm vùng chưa được kiểm thử và theo dõi thay đổi, không phải bằng chứng đúng đắn độc lập. Không so sánh con số nếu khác scope/tool/provider; nêu rõ line/branch/function và report nguồn. Khi thêm coverage gate, chọn baseline theo module và chạy ổn định trên CI trước khi coi đó là release criterion.

## Mẫu truy vết cho thay đổi

```text
Requirement IDs:
Acceptance criteria:
Risk (high / medium / low):
Changed runtime (Tauri UI / Rust / IPC / Setup-Portable):
Tests added or updated (test name + file):
Manual/VM checks required and result:
Commands run and result:
Skipped or unverified items + reason/owner:
Residual risk:
Evidence/artifact:
```
