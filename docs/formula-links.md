# FormulaLinks — liên kết biến trong công thức tới bản ghi

> Dùng chung cho mọi dự án dùng `formula_builder`. Không hardcode tên biến của
> app nào trong `formula_builder`.

## Tệp

- `formula_builder/public/js/formula_builder_links.js` — nạp qua `app_include_js`
  (đứng TRƯỚC `formula_builder.js`).
- Namespace: `formula_builder.formula.FormulaLinks`.
- Test Node: `node formula_builder/tests/js/test_formula_links.js`.

## Tính năng

| Hàm | Việc |
| --- | --- |
| `tokenize(formula)` | Tách token (bỏ qua chuỗi/chú thích); hỗ trợ `$VAR`, `items[0].field`, `items.slug.field`; đánh dấu hàm/từ khoá. |
| `render(formula, {ctx})` | Vẽ công thức thành HTML: biến là chip có tooltip; biến có bản ghi đích thành link bấm được (class `afb-fl-link`, con trỏ tay). `bind(root)` gắn sự kiện click/Enter: bấm thường mở cùng tab, Ctrl/Cmd + bấm mở tab mới. |
| `resolve(item, ctx)` | Giải đích theo thứ tự: `item.link` (server trả `{doctype, name}`) → provider app đăng ký qua `registerResolver(fn, {id})`. Trả `null` ⇒ không hiện link (vẫn giữ tooltip). |
| `targetLabel(target)` / `linkText(target)` | Nhãn người đọc cho liên kết: ưu tiên `label` (sau đó `description`, cuối cùng `"bản ghi"`). ⛔ Không ghép `doctype`/`name` thô vào chữ hiển thị (chỉ nằm trong `data-afb-target`/command URI). Tooltip hover và tooltip sidebar dùng chung `linkText`. |
| `openTarget(target, {newTab})` | Mở bản ghi trong **tab hiện tại**: `frappe.set_route("Form", doctype, name)`; đóng dialog Formula Builder trước nếu đang mở. `newTab: true` (hoặc `target.new_tab`) ⇒ gọi `openTargetInNewTab`: `window.open(url, "_blank", "noopener")`, **không** đổi route và **không** đóng dialog. Hỗ trợ `{route: "..."}`. |
| `openTargetInNewTab(target)` | Mở URL tuyệt đối (`absoluteUrl`) ở tab/cửa sổ mới; chặn scheme `javascript:`/`data:`/`vbscript:`. |
| `targetUrl(target)` / `absoluteUrl(target)` | Dựng URL `/app/<slug>/<name>` (từ `route` dạng mảng/chuỗi hoặc `doctype` + `name`); `absoluteUrl` ghép origin hiện tại. |
| `buildContextMenuItems(target, opts)` / `showContextMenu(pos, target, opts)` | Menu chuột phải: **"Mở liên kết trong tab mới"** và **"Sao chép liên kết"** (URL tuyệt đối vào clipboard). Khi mở trong editor (`opts.editor`/`opts.inEditor`) thêm nhóm chuẩn của trình soạn: **Cắt / Sao chép / Dán / Chọn tất cả** (disable khi không có vùng chọn/nội dung; chạy action Monaco, fallback `document.execCommand`). Bấm ra ngoài / Esc / cuộn trang thì đóng. |
| `attachEditor(editor, contextFn)` | Gắn cho Monaco: **rê chuột** lên biến có đích ⇒ con trỏ dạng tay (class `afb-fl-cursor-pointer` + `style.cursor`, như link doctype), biến không đích giữ con trỏ thường; **Ctrl/Cmd + chuột trái** ⇒ mở **tab mới** (không điều hướng trang hiện tại); **chuột phải** trên biến có đích ⇒ menu riêng. Bấm thường trong editor không mở (giữ chỗ đặt con trỏ sửa công thức). |
| `tokenAtPosition(model, pos)` / `resolveAtPosition(model, pos, ctx)` | Xác định token biến và target tại vị trí con trỏ; `target == null` ⇒ token **không phải link** (không con trỏ tay, không menu chuột phải). |
| `hoverLinkContents(item, ctx)` | Trả entry markdown (command URI `formula_builder.openFormulaLink`) để thêm vào hover provider Monaco. Cần `hover.sticky = true` để rê chuột vào bấm được. |
| `parseCommandHref(href)` | Đọc tham số đã decode từ `command:formula_builder.openFormulaLink?...` (dùng cho click/contextmenu fallback trên DOM). |

### Tương tác chuột (giống link doctype của Desk)

| Thao tác | Kết quả |
| --- | --- |
| Rê chuột lên biến **có đích** | Con trỏ dạng tay (pointer) + tooltip; trong Monaco đổi class `afb-fl-cursor-pointer` và `cursor: pointer` (CSS `!important` đè `.view-lines`). |
| Rê chuột lên biến **không có đích** | Con trỏ thường, chỉ có tooltip; không link/menu. |
| Bấm thường trên chip/tooltip link | Mở bản ghi trong tab hiện tại (`frappe.set_route`, đóng dialog nếu có). |
| Ctrl/Cmd + bấm (chip, tooltip link, hover Monaco, Monaco `Ctrl/Cmd + click`) | Mở **tab mới** `window.open(url, "_blank", "noopener")`; giữ nguyên trang và dialog đang mở. |
| Chuột phải (Monaco token, chip render, tooltip sidebar, link trong hover Monaco) | Menu riêng: **Mở liên kết trong tab mới**, **Sao chép liên kết**. Biến không có đích giữ menu chuột phải mặc định. |

`FormulaLinks` của `formula_builder` hiển thị tooltip + link ở 3 nơi: hover
trong Monaco inline field (AL Bom Item, AL Cost Template, ...), hover trong
dialog Formula Builder đầy đủ, và tooltip khi rê chuột ở sidebar dialog.

> Phạm vi editor: mọi ô công thức gắn qua `formula_builder_field.js`
> (`patchField` / `patchChildField` / `initGridField`) đều gọi
> `FormulaLinks.attachEditor` nên nhận các tương tác trên. `AL Bom Item` và
> `AL Cost Template` dùng đường này qua sổ đăng ký `AL Formula Field`. `AL Rule`
> hiện không có ô soạn công thức (chỉ lưới điều kiện), nên không áp dụng.

## Cách app cung cấp resolver

```js
// App đăng ký 1 lần (dữ liệu do app tự quyết — theo metadata catalog/source_kind,
// KHÔNG liệt kê tên biến ở phía formula_builder).
formula_builder.formula.FormulaLinks.registerResolver(function (item, ctx) {
  // item: phần tử ctx.allItems (có name, source_kind, source_ref, link...)
  // Trả {doctype, name, label?, description?} hoặc null (không có đích).
  return null;
}, { id: "ten-app" });
```

Server có thể trả sẵn `link: {doctype, name, label?, description?}` trên biến;
`resolve()` ưu tiên trường này trước provider.

`label` và `description` là chữ **người đọc được** (tiếng Việt có dấu), không
phải tên DocType/mã bản ghi. Nếu provider không trả `label`, liên kết hiện
"Mở bản ghi" (hoặc dùng `description` nếu có) — không bao giờ nối
`doctype`/`name` thô vào chữ hiển thị.

## AlumGlass đang khai gì

Trong `alumglass/public/js/formula_setup.js` (`alumglass.FormulaLinks.buildTarget`):

| `source_kind` (catalog) | Bản ghi đích |
| --- | --- |
| `cost_bucket` | `AL Cost Bucket` (tên = `bucket_code`) |
| `variable_library_system/user`, `row_literal`, `common_var` | `AL Variable Library` (`var_name`) |
| `formula_global` | `Formula Global Variable` (`var_name`) |
| `variable_set` | `AL Variable Set` (`set_code`) |
| `cost_template_line` | chứng từ `AL Cost Template` đang mở (nếu đã lưu); nhãn là tên dòng, mô tả "Dòng trong mẫu tính giá" |
| `doctype_field` | chỉ khi field kiểu `Link` và đã có giá trị → bản ghi được trỏ; nhãn là nhãn trường, mô tả "Trường dữ liệu của sản phẩm" |
| `fvb_scope` / khác | không hiện link (vẫn có tooltip) |

Nhãn hiển thị của resolver lấy phần tên người đọc sau mã kỹ thuật trong
`item.label` (catalog trả dạng `MÃ — Tên`, vd `TONG_VL — Tổng vật liệu` →
"Tổng vật liệu"); nếu chỉ có mã thì dùng nhãn loại có nghĩa ("Nhóm chi phí",
"Biến thư viện", ...) — không phơi tên DocType hay mã bản ghi.
