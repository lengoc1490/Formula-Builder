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
| `render(formula, {ctx})` | Vẽ công thức thành HTML: biến là chip có tooltip; biến có bản ghi đích thành link bấm được. `bind(root)` gắn sự kiện click/Enter. |
| `resolve(item, ctx)` | Giải đích theo thứ tự: `item.link` (server trả `{doctype, name}`) → provider app đăng ký qua `registerResolver(fn, {id})`. Trả `null` ⇒ không hiện link (vẫn giữ tooltip). |
| `targetLabel(target)` / `linkText(target)` | Nhãn người đọc cho liên kết: ưu tiên `label` (sau đó `description`, cuối cùng `"bản ghi"`). ⛔ Không ghép `doctype`/`name` thô vào chữ hiển thị (chỉ nằm trong `data-afb-target`/command URI). Tooltip hover và tooltip sidebar dùng chung `linkText`. |
| `openTarget(target)` | Mở bản ghi: `frappe.set_route("Form", doctype, name)`; đóng dialog Formula Builder trước nếu đang mở. Hỗ trợ `{route: "..."}`, `new_tab: true`. |
| `attachEditor(editor, contextFn)` | Gắn cho Monaco: **Ctrl/Cmd + bấm** vào biến có đích để mở bản ghi; con trỏ đổi dạng tay khi giữ phím. |
| `hoverLinkContents(item, ctx)` | Trả entry markdown (command URI `formula_builder.openFormulaLink`) để thêm vào hover provider Monaco. Cần `hover.sticky = true` để rê chuột vào bấm được. |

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

`FormulaLinks` của `formula_builder` hiển thị tooltip + link ở 3 nơi: hover
trong Monaco inline field (AL Bom Item, AL Cost Template, ...), hover trong
dialog Formula Builder đầy đủ, và tooltip khi rê chuột ở sidebar dialog.
