// ═══════════════════════════════════════════════════════════════════════════
// Formula Builder — Liên kết biến trong công thức (DÙNG CHUNG mọi dự án)
// ═══════════════════════════════════════════════════════════════════════════
//
// VÌ SAO CẦN TỆP NÀY
// ------------------
// Khi cấu hình công thức (AL Bom Item, AL Cost Template, ...), người dùng rê
// chuột vào biến đã có tooltip (nhãn/nguồn/giá trị). Nay cần thêm khả năng
// **bấm vào để mở bản ghi tương ứng** (cost bucket → AL Cost Bucket, biến
// thư viện → AL Variable Library, ...) và **biến không có bản ghi đích thì
// KHÔNG hiện link** (vẫn giữ tooltip).
//
// Toàn bộ cơ chế nằm ở app formula_builder để mọi dự án dùng chung:
//   1. `tokenize(formula)`  — tách công thức thành token (bỏ qua chuỗi/chú thích).
//   2. `render(formula, opts)` — vẽ công thức dạng chip HTML, kèm tooltip và
//      (nếu có đích) link bấm được. `bind(root)` gắn handler chuyển trang.
//   3. `resolve(item, ctx)` — resolver đa hình: ưu tiên `item.link` do server
//      trả, sau đó tới các provider do app đăng ký (`registerResolver`).
//   4. `attachEditor(editor, contextFn)` — gắn cho Monaco: bấm thường (ở
//      chip/tooltip) mở bản ghi trong tab hiện tại; Ctrl/Cmd + bấm mở TAB MỚI
//      (`window.open(..., "_blank", "noopener")`); con trỏ dạng tay khi rê
//      lên biến có đích; chuột phải mở menu "Mở liên kết trong tab mới" /
//      "Sao chép liên kết". `hoverLinkContents(item, ctx)` bổ sung liên kết
//      bấm được trong tooltip hover.
//   5. `openTarget(target, {newTab})` — mở form bản ghi qua `frappe.set_route`
//      (tab hiện tại) hoặc `openTargetInNewTab(target)` mở tab mới.
//
// KHÔNG hardcode tên biến/doctype nghiệp vụ của app nào ở đây. App (vd
// AlumGlass) đăng ký provider trả `{doctype, name, label?, description?}`
// hoặc `{route}` — hoặc server trả sẵn `item.link`.
//
// Chạy test Node thuần (không cần frappe/monaco):
//     node formula_builder/tests/js/test_formula_links.js
// ═══════════════════════════════════════════════════════════════════════════

(function (root) {
    "use strict";

    var COMMAND_ID = "formula_builder.openFormulaLink";
    var CSS_ID = "afb-formula-links-css";

    // Chừng khoá Python/logic không phải biến công thức.
    var KEYWORDS = {
        "and_": 1, "or_": 1, "not_": 1, "in": 1,
        "IF": 1, "IFS": 1, "IIF": 1, "SWITCH": 1,
        "True": 1, "False": 1, "None": 1,
    };

    // Providers: [{ id, fn }] — app đăng ký qua registerResolver.
    var _providers = [];
    // Bảng tạm nối mã lệnh Monaco (command URI) ↔ target; xoá bớt khi quá lớn.
    var _targetsByKey = {};
    var _seq = 0;
    var _globalHooked = false;
    var _cssInjected = false;

    // ── Tiện ích ────────────────────────────────────────────────────────────
    function esc(value) {
        return String(value === null || value === undefined ? "" : value)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;")
            .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function trim(value) {
        return String(value === null || value === undefined ? "" : value).trim();
    }

    function _isModKey(ev) {
        return !!(ev && (ev.ctrlKey || ev.metaKey));
    }

    /** Chặn scheme URL nguy hiểm nếu target/route đến từ dữ liệu ngoài. */
    function _safeUrl(url) {
        var text = trim(url);
        if (!text) return "";
        if (/^(?:javascript|data|vbscript):/i.test(text)) return "";
        return text;
    }

    // ── 1. Tokenizer ────────────────────────────────────────────────────────
    /**
     * Tách công thức thành token. HÀM THUẦN (test Node).
     *
     * Token: { type, text, start, end } với type ∈
     *   identifier | number | string | operator | punct | comment | space | other
     * Identifier kèm `is_function` (sau nó là `(`) và `is_keyword`.
     * Hỗ trợ `$BIEN` và tham chiếu chéo dòng `items[0].field`,
     * `items.slug.field` (gói thành 1 identifier).
     */
    function tokenize(formula) {
        var src = String(formula === null || formula === undefined ? "" : formula);
        var tokens = [];
        var i = 0;
        var n = src.length;

        while (i < n) {
            var ch = src.charAt(i);

            // Khoảng trắng
            if (/\s/.test(ch)) {
                var wsEnd = i + 1;
                while (wsEnd < n && /\s/.test(src.charAt(wsEnd))) wsEnd++;
                tokens.push({ type: "space", text: src.slice(i, wsEnd), start: i, end: wsEnd });
                i = wsEnd;
                continue;
            }

            // Chuỗi '...' / "..." (không tách biến bên trong)
            if (ch === "'" || ch === '"') {
                var quote = ch;
                var sEnd = i + 1;
                while (sEnd < n) {
                    var sc = src.charAt(sEnd);
                    if (sc === "\\") { sEnd += 2; continue; }
                    if (sc === quote) { sEnd++; break; }
                    sEnd++;
                }
                if (sEnd > n) sEnd = n;
                tokens.push({ type: "string", text: src.slice(i, sEnd), start: i, end: sEnd });
                i = sEnd;
                continue;
            }

            // Chú thích # đến hết dòng
            if (ch === "#") {
                var cEnd = src.indexOf("\n", i);
                if (cEnd === -1) cEnd = n;
                tokens.push({ type: "comment", text: src.slice(i, cEnd), start: i, end: cEnd });
                i = cEnd;
                continue;
            }

            // Number (gồm thập phân + số mũ)
            if (/[0-9]/.test(ch)) {
                var numRe = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/;
                var nm = numRe.exec(src.slice(i));
                var numText = nm ? nm[0] : ch;
                tokens.push({ type: "number", text: numText, start: i, end: i + numText.length });
                i += numText.length;
                continue;
            }

            // Identifier: [ $ ]tên[.tên2][[biểu_thức]]
            if (ch === "$" || /[A-Za-z_]/.test(ch)) {
                var start = i;
                var idEnd = i;
                if (ch === "$") idEnd++;
                if (idEnd < n && /[A-Za-z_]/.test(src.charAt(idEnd))) {
                    idEnd++;
                    while (idEnd < n && /[A-Za-z0-9_]/.test(src.charAt(idEnd))) idEnd++;
                    // Chuỗi chấm: .field / .slug.field
                    while (idEnd < n && src.charAt(idEnd) === "."
                            && idEnd + 1 < n && /[A-Za-z_]/.test(src.charAt(idEnd + 1))) {
                        idEnd += 2;
                        while (idEnd < n && /[A-Za-z0-9_]/.test(src.charAt(idEnd))) idEnd++;
                    }
                    // Chuỗi ngoặc vuông: [0] / [slug]
                    while (idEnd < n && src.charAt(idEnd) === "[") {
                        var bEnd = idEnd + 1;
                        while (bEnd < n && src.charAt(bEnd) !== "]" && src.charAt(bEnd) !== "\n") bEnd++;
                        if (bEnd >= n || src.charAt(bEnd) !== "]") break;
                        idEnd = bEnd + 1;
                        while (idEnd < n && src.charAt(idEnd) === "."
                                && idEnd + 1 < n && /[A-Za-z_]/.test(src.charAt(idEnd + 1))) {
                            idEnd += 2;
                            while (idEnd < n && /[A-Za-z0-9_]/.test(src.charAt(idEnd))) idEnd++;
                        }
                    }
                    var text = src.slice(start, idEnd);
                    var look = idEnd;
                    while (look < n && /\s/.test(src.charAt(look))) look++;
                    tokens.push({
                        type: "identifier",
                        text: text,
                        start: start,
                        end: idEnd,
                        is_function: src.charAt(look) === "(",
                        is_keyword: !!KEYWORDS[text],
                    });
                    i = idEnd;
                    continue;
                }
                // "$" đứng lẻ
                tokens.push({ type: "other", text: ch, start: i, end: i + 1 });
                i++;
                continue;
            }

            // Toán tử (gom cụm liên tiếp)
            if ("+-*/%<>=!&|^~?:".indexOf(ch) !== -1) {
                var opEnd = i + 1;
                while (opEnd < n && "+-*/%<>=!&|^~?:".indexOf(src.charAt(opEnd)) !== -1) opEnd++;
                tokens.push({ type: "operator", text: src.slice(i, opEnd), start: i, end: opEnd });
                i = opEnd;
                continue;
            }

            // Dấu câu
            if ("()[],.".indexOf(ch) !== -1) {
                tokens.push({ type: "punct", text: ch, start: i, end: i + 1 });
                i++;
                continue;
            }

            tokens.push({ type: "other", text: ch, start: i, end: i + 1 });
            i++;
        }
        return tokens;
    }

    // ── 2. Tìm biến theo tên trong context ──────────────────────────────────
    /** Tìm item trong `ctx.allItems` khớp tên biến (hỗ trợ `$`). HÀM THUẦN. */
    function findItem(name, ctx) {
        if (!name || !ctx || !Array.isArray(ctx.allItems)) return null;
        var candidates = [name];
        if (name.charAt(0) === "$") candidates.push(name.slice(1));
        else candidates.push("$" + name);
        var items = ctx.allItems;
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            if (!item) continue;
            for (var j = 0; j < candidates.length; j++) {
                var c = candidates[j];
                if (item.name === c || item.insert === c) return item;
            }
        }
        return null;
    }

    // ── 3. Resolver liên kết (đa hình) ──────────────────────────────────────
    /** Chuẩn hoá target về `{doctype, name, route, label, description}`. */
    function normalizeTarget(raw) {
        if (!raw) return null;
        if (typeof raw === "string") raw = { route: raw };
        if (typeof raw !== "object") return null;
        var doctype = trim(raw.doctype || raw.dt);
        var name = trim(raw.name || raw.docname);
        var route = raw.route || "";
        var out = {};
        for (var k in raw) {
            if (Object.prototype.hasOwnProperty.call(raw, k)) out[k] = raw[k];
        }
        out.doctype = doctype;
        out.name = name;
        out.label = trim(raw.label || raw.title);
        out.description = trim(raw.description);
        if (!route && doctype && name) route = ["Form", doctype, name];
        if (!route && !(doctype && name)) return null;
        out.route = route;
        return out;
    }

    /**
     * Nhãn người đọc được của target — ưu tiên `label` do provider/server
     * đặt, sau đó `description`, cuối cùng "bản ghi". ⛔ Không dùng
     * `doctype`/`name` thô làm chữ hiển thị (luật User Delight không phơi mã).
     */
    function targetLabel(raw) {
        var t = normalizeTarget(raw);
        if (!t) return "";
        return trim(t.label) || trim(t.description) || "bản ghi";
    }

    /** Mô tả người đọc của target (rỗng nếu provider không khai). */
    function targetDescription(raw) {
        var t = normalizeTarget(raw);
        return t ? trim(t.description) : "";
    }

    /**
     * Chữ đầy đủ cho liên kết bấm được: "↗ Mở <nhãn>[ — <mô tả>]".
     * Dùng chung cho hover Monaco và tooltip sidebar để câu chữ khớp nhau.
     */
    function linkText(raw) {
        var t = normalizeTarget(raw);
        if (!t) return "";
        var label = targetLabel(t);
        var desc = targetDescription(t);
        var text = "↗ Mở " + label;
        if (desc && desc !== label) text += " — " + desc;
        return text;
    }

    /** Đăng ký provider: `fn(item, ctx) → target | null`. `opts.id` để thay thế. */
    function registerResolver(fn, opts) {
        if (typeof fn !== "function") return;
        opts = opts || {};
        var id = opts.id || ("resolver-" + (++_seq));
        for (var i = 0; i < _providers.length; i++) {
            if (_providers[i].id === id) {
                _providers[i].fn = fn;
                return;
            }
        }
        _providers.push({ id: id, fn: fn });
    }

    /**
     * Giải 1 item biến → target bản ghi (hoặc null = không hiện link).
     * Thứ tự: `item.link` (server trả) → `item.target` → providers của app.
     * HÀM THUẦN với dữ liệu (provider app phải thuần để test được).
     */
    function resolve(item, ctx) {
        if (!item) return null;
        var direct = normalizeTarget(item.link || item.link_target
            || item.record_link || item.target);
        if (direct) return direct;
        for (var i = 0; i < _providers.length; i++) {
            try {
                var raw = _providers[i].fn(item, ctx || null);
                if (!raw) continue;
                var target = normalizeTarget(raw);
                if (target) return target;
            } catch (e) {
                // 1 provider lỗi không được làm hỏng hover/click của provider khác.
                if (typeof console !== "undefined" && console.warn) {
                    console.warn("[FormulaLinks] resolver lỗi:", e);
                }
            }
        }
        return null;
    }

    function _slugDoctype(doctype) {
        try {
            if (typeof frappe !== "undefined" && frappe.router
                    && typeof frappe.router.slug === "function") {
                return frappe.router.slug(doctype);
            }
        } catch (e) { /* dùng fallback */ }
        return String(doctype || "").toLowerCase().replace(/\s+/g, "-");
    }

    function targetUrl(target) {
        if (!target) return "";
        if (Array.isArray(target.route) && target.route.length) {
            var route = target.route;
            if (route[0] === "Form" && route[1] && route[2]) {
                return "/app/" + _slugDoctype(route[1]) + "/"
                    + encodeURIComponent(String(route[2]));
            }
            return "/app/" + route.map(function (part) {
                return encodeURIComponent(String(part === null || part === undefined ? "" : part));
            }).join("/");
        }
        if (typeof target.route === "string" && target.route) {
            return _safeUrl(target.route);
        }
        if (target.doctype && target.name) {
            return "/app/" + _slugDoctype(target.doctype) + "/"
                + encodeURIComponent(target.name);
        }
        return "";
    }

    /** URL tuyệt đối của target — dùng khi mở tab mới hoặc sao chép liên kết. */
    function absoluteUrl(raw) {
        var target = normalizeTarget(raw);
        if (!target) return "";
        var url = targetUrl(target);
        if (!url) return "";
        if (/^[a-zA-Z][\w+.-]*:/.test(url)) return url;
        var origin = "";
        try {
            if (typeof window !== "undefined" && window.location && window.location.origin) {
                origin = String(window.location.origin);
            }
        } catch (e) { /* bỏ qua */ }
        if (!origin) return url;
        if (url.charAt(0) === "/") return origin + url;
        return origin + "/" + url;
    }

    /**
     * Mở bản ghi đích ở tab/cửa sổ MỚI (Ctrl/Cmd + bấm, menu chuột phải).
     * Không đóng dialog đang mở vì người dùng vẫn ở trang hiện tại.
     */
    function openTargetInNewTab(raw) {
        var target = normalizeTarget(raw);
        if (!target) return false;
        var url = absoluteUrl(target);
        if (!url) return false;
        try {
            if (typeof window !== "undefined" && typeof window.open === "function") {
                window.open(url, "_blank", "noopener");
                return true;
            }
        } catch (e) { /* bỏ qua */ }
        return false;
    }

    /**
     * Mở bản ghi đích.
     *   • Mặc định: `frappe.set_route` trong TAB HIỆN TẠI (như link doctype).
     *   • `opts.newTab === true` / `target.new_tab === true`: mở tab mới bằng
     *     `window.open(..., "_blank", "noopener")`, KHÔNG rời trang hiện tại
     *     và KHÔNG đóng dialog đang mở.
     */
    function openTarget(raw, opts) {
        var target = normalizeTarget(raw);
        if (!target) return false;
        opts = opts || {};
        var newTab = opts.newTab === true || opts.new_tab === true
            || target.new_tab === true;
        if (newTab) return openTargetInNewTab(target);

        // Đang mở trong dialog Formula Builder ⇒ đóng trước khi rời trang để
        // overlay không nằm lại trên form bản ghi mới.
        try {
            var fb = root.formula_builder;
            if (fb && fb.formula && typeof fb.formula.closeDialog === "function") {
                fb.formula.closeDialog();
            }
        } catch (e) { /* bỏ qua */ }

        try {
            if (typeof frappe !== "undefined" && typeof frappe.set_route === "function") {
                if (Array.isArray(target.route)) {
                    frappe.set_route.apply(frappe, target.route);
                    return true;
                }
                if (typeof target.route === "string" && target.route) {
                    frappe.set_route(target.route);
                    return true;
                }
            }
        } catch (e) { /* rơi xuống fallback url */ }

        var fallback = targetUrl(target);
        if (fallback && typeof window !== "undefined" && typeof window.open === "function") {
            window.open(fallback, "_self", "noopener");
            return true;
        }
        return false;
    }

    // ── 3b. Menu chuột phải (mở tab mới / sao chép liên kết) ───────────────
    var _ctxMenuEl = null;

    function _closeContextMenu() {
        if (_ctxMenuEl) {
            try {
                if (_ctxMenuEl.parentNode) _ctxMenuEl.parentNode.removeChild(_ctxMenuEl);
            } catch (e) { /* bỏ qua */ }
            _ctxMenuEl = null;
        }
    }

    function _legacyCopy(text) {
        try {
            if (typeof document === "undefined" || !document.body
                    || typeof document.createElement !== "function") return false;
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            if (typeof ta.select === "function") ta.select();
            var ok = typeof document.execCommand === "function"
                ? document.execCommand("copy") : false;
            if (ta.parentNode) ta.parentNode.removeChild(ta);
            return !!ok;
        } catch (e) {
            return false;
        }
    }

    /** Sao chép URL tuyệt đối của target vào clipboard. */
    function copyLink(raw) {
        var target = normalizeTarget(raw);
        if (!target) return Promise.resolve(false);
        var url = absoluteUrl(target);
        if (!url) return Promise.resolve(false);
        try {
            if (typeof navigator !== "undefined" && navigator.clipboard
                    && typeof navigator.clipboard.writeText === "function") {
                return navigator.clipboard.writeText(url).then(function () {
                    return true;
                }, function () {
                    return _legacyCopy(url);
                });
            }
        } catch (e) { /* rơi xuống fallback */ }
        return Promise.resolve(_legacyCopy(url));
    }

    /** Kiểm tra mục trình soạn có khả dụng không (để disable mục không dùng được). */
    function _editorActionState(editor, kind) {
        if (!editor) return { disabled: false };
        try {
            if (kind === "cut" || kind === "copy") {
                if (typeof editor.getSelection === "function") {
                    var sel = editor.getSelection();
                    if (sel && typeof sel.isEmpty === "function" && sel.isEmpty()) {
                        return { disabled: true };
                    }
                }
            } else if (kind === "selectAll") {
                if (typeof editor.getValue === "function" && !editor.getValue()) {
                    return { disabled: true };
                }
            }
        } catch (e) { /* không xác định được ⇒ để bật */ }
        return { disabled: false };
    }

    /** Chạy action của Monaco (ưu tiên) hoặc lệnh sửa soạn của trình duyệt. */
    function _runEditorAction(editor, actionId, fallbackCommand) {
        return function () {
            try {
                if (editor) {
                    if (typeof editor.getAction === "function") {
                        var action = editor.getAction(actionId);
                        if (action && typeof action.run === "function") {
                            if (typeof editor.focus === "function") editor.focus();
                            return action.run();
                        }
                    }
                    if (typeof editor.trigger === "function") {
                        if (typeof editor.focus === "function") editor.focus();
                        return editor.trigger("formulaLinks", actionId, null);
                    }
                }
            } catch (e) { /* rơi xuống execCommand */ }
            try {
                if (typeof document !== "undefined"
                        && typeof document.execCommand === "function") {
                    return document.execCommand(fallbackCommand);
                }
            } catch (e) { /* bỏ qua */ }
            return false;
        };
    }

    /**
     * Danh mục mục menu chuột phải cho 1 target (hàm thuần — test Node).
     * Mỗi mục: `{ id, label, run(target), disabled? }`.
     * `opts.editor` / `opts.inEditor`: thêm mục chuẩn của trình soạn
     * (Cắt / Sao chép / Dán / Chọn tất cả) để không mất thao tác khi chuột
     * phải trên biến có đích trong Monaco.
     */
    function buildContextMenuItems(target, opts) {
        var t = normalizeTarget(target);
        if (!t) return [];
        opts = opts || {};
        var items = [
            {
                id: "open-new-tab",
                label: "Mở liên kết trong tab mới",
                run: function (tgt) { return openTargetInNewTab(tgt); },
            },
            {
                id: "copy-link",
                label: "Sao chép liên kết",
                run: function (tgt) { return copyLink(tgt); },
            },
        ];
        var editor = opts.editor || null;
        if (opts.inEditor || editor) {
            items.push({
                id: "cut",
                label: "Cắt",
                disabled: _editorActionState(editor, "cut").disabled,
                run: _runEditorAction(editor, "editor.action.clipboardCutAction", "cut"),
            });
            items.push({
                id: "copy",
                label: "Sao chép",
                disabled: _editorActionState(editor, "copy").disabled,
                run: _runEditorAction(editor, "editor.action.clipboardCopyAction", "copy"),
            });
            items.push({
                id: "paste",
                label: "Dán",
                disabled: _editorActionState(editor, "paste").disabled,
                run: _runEditorAction(editor, "editor.action.clipboardPasteAction", "paste"),
            });
            items.push({
                id: "select-all",
                label: "Chọn tất cả",
                disabled: _editorActionState(editor, "selectAll").disabled,
                run: _runEditorAction(editor, "editor.action.selectAll", "selectAll"),
            });
        }
        return items;
    }

    /** Dựng menu chuột phải tại vị trí `{x, y}` cho target. */
    function showContextMenu(pos, rawTarget, opts) {
        var target = normalizeTarget(rawTarget);
        if (!target) return false;
        if (typeof document === "undefined" || !document.body
                || typeof document.createElement !== "function") return false;
        _injectCSS();
        _closeContextMenu();
        opts = opts || {};
        var menu = document.createElement("div");
        menu.className = "afb-fl-ctxmenu";
        menu.setAttribute("role", "menu");
        // Giữ focus ở textarea Monaco để Cắt/Dán/Chọn tất cả chạy đúng.
        if (typeof menu.addEventListener === "function") {
            menu.addEventListener("mousedown", function (ev) {
                if (ev && ev.preventDefault) ev.preventDefault();
            });
        }
        var items = buildContextMenuItems(target, opts);
        var editorGroupStarted = false;
        items.forEach(function (item) {
            if ((opts.inEditor || opts.editor) && !editorGroupStarted && item.id === "cut") {
                editorGroupStarted = true;
                var sep = document.createElement("div");
                sep.className = "afb-fl-ctxmenu-sep";
                sep.setAttribute("role", "separator");
                menu.appendChild(sep);
            }
            var row = document.createElement("div");
            row.className = "afb-fl-ctxmenu-item" + (item.disabled ? " is-disabled" : "");
            row.setAttribute("role", "menuitem");
            row.setAttribute("data-afb-action", item.id);
            if (item.disabled) row.setAttribute("aria-disabled", "true");
            row.textContent = item.label;
            row.addEventListener("click", function (ev) {
                if (ev) {
                    if (ev.preventDefault) ev.preventDefault();
                    if (ev.stopPropagation) ev.stopPropagation();
                }
                if (item.disabled) return;
                _closeContextMenu();
                try { item.run(target); } catch (e) { /* bỏ qua */ }
            });
            menu.appendChild(row);
        });
        var x = (pos && typeof pos.x === "number") ? pos.x : 0;
        var y = (pos && typeof pos.y === "number") ? pos.y : 0;
        menu.style.left = x + "px";
        menu.style.top = y + "px";
        document.body.appendChild(menu);
        try {
            var rect = typeof menu.getBoundingClientRect === "function"
                ? menu.getBoundingClientRect() : null;
            var vw = (typeof window !== "undefined" && window.innerWidth) || 0;
            var vh = (typeof window !== "undefined" && window.innerHeight) || 0;
            if (rect && vw && x + rect.width > vw - 8) {
                menu.style.left = Math.max(8, vw - rect.width - 8) + "px";
            }
            if (rect && vh && y + rect.height > vh - 8) {
                menu.style.top = Math.max(8, vh - rect.height - 8) + "px";
            }
        } catch (e) { /* bỏ qua */ }
        _ctxMenuEl = menu;
        return true;
    }

    // ── 4. Monaco: hover link + Ctrl/Cmd + bấm ──────────────────────────────
    function _injectCSS() {
        if (_cssInjected || typeof document === "undefined"
                || typeof document.getElementById !== "function"
                || typeof document.createElement !== "function"
                || !document.head) return;
        if (document.getElementById(CSS_ID)) { _cssInjected = true; return; }
        var s = document.createElement("style");
        s.id = CSS_ID;
        s.textContent = `
          .afb-fl-var {
            display: inline-block; padding: 0 4px; border-radius: 3px;
            background: var(--afb-bg3, #e2e8f0); color: inherit;
          }
          .afb-fl-link {
            color: #b45309; cursor: pointer;
            text-decoration: underline; text-decoration-style: dotted;
          }
          .afb-fl-link * { cursor: pointer; }
          .afb-fl-link:hover { background: rgba(245,158,11,.18); }
          .afb-fl-fn { color: #7c3aed; }
          .afb-tooltip.has-link { pointer-events: auto; }
          .afb-tooltip-link {
            display: inline-block; margin-top: 6px; padding: 2px 7px;
            border-radius: 4px; border: 1px solid var(--afb-amber, #f59e0b);
            background: rgba(245,158,11,.1); color: #b45309;
            font-size: 11px; font-weight: 600; text-decoration: none;
            cursor: pointer;
          }
          .afb-tooltip-link:hover { background: rgba(245,158,11,.22); }
          .monaco-hover a[href^="command:formula_builder.openFormulaLink"] {
            cursor: pointer;
          }
          .monaco-editor.afb-fl-cursor-pointer,
          .monaco-editor.afb-fl-cursor-pointer .view-lines,
          .monaco-editor.afb-fl-cursor-pointer .view-line,
          .monaco-editor.afb-fl-cursor-pointer .view-line * {
            cursor: pointer !important;
          }
          .afb-fl-ctxmenu {
            position: fixed; z-index: 100000; min-width: 210px;
            padding: 4px 0; margin: 0;
            background: var(--card-bg, #fff);
            color: var(--text-color, #1f2937);
            border: 1px solid var(--border-color, #d1d5db);
            border-radius: 6px;
            box-shadow: 0 8px 24px rgba(0,0,0,.18);
            font-size: 12px; line-height: 1.4; user-select: none;
          }
          .afb-fl-ctxmenu-item {
            padding: 6px 14px; cursor: pointer; white-space: nowrap;
          }
          .afb-fl-ctxmenu-item:hover {
            background: var(--control-bg, #f3f4f6);
          }
          .afb-fl-ctxmenu-item.is-disabled {
            opacity: .45; cursor: default; pointer-events: none;
          }
          .afb-fl-ctxmenu-sep {
            height: 1px; margin: 4px 0;
            background: var(--border-color, #e5e7eb);
          }
        `;
        document.head.appendChild(s);
        _cssInjected = true;
    }

    function _rememberTarget(target) {
        // Giữ bảng nhỏ để không phình bộ nhớ trong phiên dài.
        var keys = Object.keys(_targetsByKey);
        if (keys.length > 500) {
            for (var i = 0; i < 200; i++) delete _targetsByKey[keys[i]];
        }
        var key = "t" + (++_seq);
        _targetsByKey[key] = target;
        return key;
    }

    function _targetFromCommandArg(arg, rest) {
        if (Array.isArray(arg)) arg = arg[0];
        if ((arg === undefined || arg === null) && Array.isArray(rest) && rest.length) {
            arg = rest[0];
        }
        if (typeof arg === "string") {
            var parsed = arg;
            try { parsed = JSON.parse(arg); } catch (e) { /* arg là key thuần */ }
            if (typeof parsed === "string") return _targetsByKey[parsed] || null;
            return normalizeTarget(parsed);
        }
        if (typeof arg === "object" && arg) {
            return normalizeTarget(arg);
        }
        return null;
    }

    /** Lấy phần tham số (đã decode) từ href `command:<COMMAND_ID>?...`. */
    function parseCommandHref(href) {
        if (typeof href !== "string") return "";
        var prefix = "command:" + COMMAND_ID;
        if (href.indexOf(prefix) !== 0) return "";
        var idx = href.indexOf("?");
        var raw = idx >= 0 ? href.slice(idx + 1) : "";
        try { raw = decodeURIComponent(raw); } catch (e) { /* giữ nguyên */ }
        return raw;
    }

    /** Tìm target từ node DOM bấm/chuột phải (chip render, tooltip, link hover). */
    function _targetFromDomNode(node) {
        if (!node || typeof node.closest !== "function") return null;
        var el = node.closest("[data-afb-target]");
        if (el) {
            var raw = el.getAttribute("data-afb-target");
            if (raw) {
                try { return normalizeTarget(JSON.parse(raw)); } catch (e) { /* bỏ qua */ }
            }
        }
        var link = node.closest("a");
        if (link) {
            var href = link.getAttribute("href") || link.getAttribute("data-href") || "";
            var rawArg = parseCommandHref(href);
            if (rawArg) return _targetFromCommandArg(rawArg);
        }
        return null;
    }

    /**
     * Nối 1 lần toàn trang: đăng ký lệnh Monaco + bắt click/contextmenu
     * fallback trên DOM (phòng khi bản Monaco không tự xử lý command URI
     * trong hover, và cho chip render/tooltip).
     */
    function ensureGlobalSetup() {
        _injectCSS();
        if (_globalHooked) return;
        _globalHooked = true;

        try {
            if (typeof monaco !== "undefined" && monaco.editor
                    && typeof monaco.editor.registerCommand === "function") {
                monaco.editor.registerCommand(COMMAND_ID, function (accessor, arg) {
                    var rest = Array.prototype.slice.call(arguments, 2);
                    var target = _targetFromCommandArg(arg, rest);
                    if (target) openTarget(target);
                });
            }
        } catch (e) { /* Monaco cũ không có registerCommand — Ctrl+click vẫn chạy */ }

        try {
            if (typeof document !== "undefined" && document.addEventListener) {
                document.addEventListener("click", function (ev) {
                    var node = ev.target;
                    if (!node || typeof node.closest !== "function") return;
                    var link = node.closest("a");
                    if (!link) return;
                    var href = link.getAttribute("href") || link.getAttribute("data-href") || "";
                    var raw = parseCommandHref(href);
                    if (!raw) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    var target = _targetFromCommandArg(raw);
                    if (!target) return;
                    if (_isModKey(ev)) openTarget(target, { newTab: true });
                    else openTarget(target);
                }, true);

                // Chuột phải trên mọi liên kết biến (chip render, tooltip
                // sidebar, link trong hover Monaco) ⇒ menu riêng.
                document.addEventListener("contextmenu", function (ev) {
                    var target = _targetFromDomNode(ev.target);
                    if (!target) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    showContextMenu({ x: ev.clientX, y: ev.clientY }, target);
                }, true);

                document.addEventListener("mousedown", function (ev) {
                    if (_ctxMenuEl && _ctxMenuEl.contains
                            && !_ctxMenuEl.contains(ev.target)) {
                        _closeContextMenu();
                    }
                }, true);
                document.addEventListener("keydown", function (ev) {
                    if (ev.key === "Escape") _closeContextMenu();
                }, true);
            }
            if (typeof window !== "undefined" && window.addEventListener) {
                window.addEventListener("blur", _closeContextMenu);
                window.addEventListener("scroll", _closeContextMenu, true);
            }
        } catch (e) { /* bỏ qua */ }
    }

    function hoverLinkMarkdown(target) {
        var t = normalizeTarget(target);
        if (!t) return "";
        var url = targetUrl(t);
        if (!url) return "";
        var key = _rememberTarget(t);
        // Dùng command URI; handler ở ensureGlobalSetup + fallback bắt click DOM.
        var arg = encodeURIComponent(JSON.stringify(key));
        // ⛔ Không ghép tên DocType/mã bản ghi vào chữ hiển thị — chỉ nhãn
        // người đọc (`label`, fallback "bản ghi") và mô tả nếu có.
        var label = linkText(t)
            .replace(/[[\]()]/g, " ").replace(/\s+/g, " ").trim();
        return "[" + label + "](command:" + COMMAND_ID + "?" + arg + ")";
    }

    /**
     * Phần nội dung hover cần THÊM cho 1 biến (rỗng nếu biến không có đích).
     * Trả mảng entry cho `provideHover().contents` của Monaco.
     */
    function hoverLinkContents(item, ctx) {
        var target = resolve(item, ctx);
        if (!target) return [];
        var md = hoverLinkMarkdown(target);
        if (!md) return [];
        return [
            { value: md, isTrusted: true },
            { value: "_Bấm liên kết để mở bản ghi · Ctrl/Cmd + bấm để mở tab mới · Chuột phải: mở thêm lựa chọn (tab mới, sao chép liên kết)._" },
        ];
    }

    /** Tìm token biến (identifier, không phải hàm/từ khoá) tại vị trí con trỏ. */
    function tokenAtPosition(model, position) {
        if (!model || !position) return null;
        var lineText;
        try {
            lineText = model.getLineContent(position.lineNumber);
        } catch (e) {
            return null;
        }
        var tokens = tokenize(lineText);
        var col = position.column - 1;

        function pick(at) {
            for (var i = 0; i < tokens.length; i++) {
                var t = tokens[i];
                if (t.type !== "identifier" || t.is_keyword || t.is_function) continue;
                if (at >= t.start && at <= t.end) return t;
            }
            return null;
        }
        return pick(col) || pick(col - 1) || null;
    }

    /** Tìm token biến tại vị trí con trỏ + item + target (null = không link). */
    function resolveAtPosition(model, position, ctx) {
        var picked = tokenAtPosition(model, position);
        if (!picked) return null;
        var item = findItem(picked.text, ctx);
        if (!item) return null;
        return { token: picked.text, item: item, target: resolve(item, ctx) };
    }

    /**
     * Gắn tương tác link cho 1 Monaco editor:
     *   • rê chuột lên biến có đích → con trỏ dạng tay (như link doctype);
     *     biến không có đích giữ con trỏ thường;
     *   • Ctrl/Cmd + chuột trái trên biến có đích → mở TAB MỚI, không đổi
     *     trang hiện tại (bấm thường vẫn để sửa công thức);
     *   • chuột phải trên biến có đích → menu "Mở liên kết trong tab mới" /
     *     "Sao chép liên kết".
     * Trả `{dispose}`.
     */
    function attachEditor(editor, contextFn) {
        ensureGlobalSetup();
        var disposables = [];
        if (!editor) return { dispose: function () {} };

        function getCtx() {
            try {
                return typeof contextFn === "function" ? contextFn() : contextFn;
            } catch (e) {
                return null;
            }
        }

        function hitAt(pos) {
            if (!pos) return null;
            var hit = resolveAtPosition(editor.getModel(), pos, getCtx());
            return hit && hit.target ? hit : null;
        }

        function setPointer(domNode, on) {
            if (!domNode) return;
            try {
                if (domNode.style) domNode.style.cursor = on ? "pointer" : "";
                if (domNode.classList && typeof domNode.classList.toggle === "function") {
                    domNode.classList.toggle("afb-fl-cursor-pointer", !!on);
                }
            } catch (e) { /* bỏ qua */ }
        }

        if (typeof editor.onMouseDown === "function") {
            disposables.push(editor.onMouseDown(function (e) {
                var ev = e && e.event;
                var browser = ev && ev.browserEvent;
                if (ev && (ev.rightButton || ev.middleButton)) return;
                if (browser && typeof browser.button === "number" && browser.button !== 0) return;
                var mod = _isModKey(ev) || _isModKey(browser);
                if (!mod) return;
                var pos = e && e.target && e.target.position;
                var hit = hitAt(pos);
                if (!hit) return;
                if (ev && ev.preventDefault) ev.preventDefault();
                if (browser && browser.preventDefault) browser.preventDefault();
                if (ev && ev.stopPropagation) ev.stopPropagation();
                openTarget(hit.target, { newTab: true });
            }));
        }

        // Con trỏ dạng tay khi rê lên biến có đích (không cần giữ phím).
        var domNode = typeof editor.getDomNode === "function" ? editor.getDomNode() : null;
        if (domNode && typeof editor.onMouseMove === "function") {
            disposables.push(editor.onMouseMove(function (e) {
                var pos = e && e.target && e.target.position;
                setPointer(domNode, !!hitAt(pos));
            }));
        }
        if (domNode && typeof editor.onMouseLeave === "function") {
            disposables.push(editor.onMouseLeave(function () {
                setPointer(domNode, false);
            }));
        }

        // Fallback DOM mouseleave (onMouseLeave của Monaco không phải mọi
        // phiên bản đều có).
        if (domNode && typeof domNode.addEventListener === "function") {
            var onDomLeave = function () { setPointer(domNode, false); };
            domNode.addEventListener("mouseleave", onDomLeave);
            disposables.push({
                dispose: function () {
                    try { domNode.removeEventListener("mouseleave", onDomLeave); } catch (e) { /* bỏ qua */ }
                },
            });
        }

        function showMenuForHit(hit, x, y, browserEv) {
            if (!hit || !hit.target) return false;
            if (browserEv) browserEv.__afbFormulaLinkCtx = true;
            showContextMenu({ x: x, y: y }, hit.target, {
                editor: editor, inEditor: true,
            });
            return true;
        }

        if (typeof editor.onContextMenu === "function") {
            disposables.push(editor.onContextMenu(function (e) {
                var ev = (e && e.event) || {};
                var browser = ev.browserEvent || {};
                if (browser.__afbFormulaLinkCtx) return;
                var pos = e && e.target && e.target.position;
                if (!pos && typeof editor.getTargetAtClientPoint === "function"
                        && ev.posx !== undefined && ev.posy !== undefined) {
                    try {
                        var tgt = editor.getTargetAtClientPoint(ev.posx, ev.posy);
                        pos = tgt && tgt.position;
                    } catch (err) { /* bỏ qua */ }
                }
                if (!pos) return;
                var hit = hitAt(pos);
                if (!hit) return;
                if (ev.preventDefault) ev.preventDefault();
                if (browser.preventDefault) browser.preventDefault();
                if (ev.stopPropagation) ev.stopPropagation();
                if (browser.stopPropagation) browser.stopPropagation();
                showMenuForHit(hit,
                    ev.posx !== undefined ? ev.posx : browser.clientX,
                    ev.posy !== undefined ? ev.posy : browser.clientY,
                    browser);
            }));
        }

        // Fallback: bắt sự kiện contextmenu trên DOM (kể cả editor tắt
        // contextmenu của Monaco như hộp thoại nhỏ).
        if (domNode && typeof domNode.addEventListener === "function") {
            var onDomCtx = function (browserEv) {
                if (browserEv.__afbFormulaLinkCtx) return;
                var pos = null;
                try {
                    if (typeof editor.getTargetAtClientPoint === "function") {
                        var tgt = editor.getTargetAtClientPoint(
                            browserEv.clientX, browserEv.clientY);
                        pos = tgt && tgt.position;
                    }
                } catch (err) { /* bỏ qua */ }
                var hit = hitAt(pos);
                if (!hit) return;
                if (browserEv.preventDefault) browserEv.preventDefault();
                if (browserEv.stopPropagation) browserEv.stopPropagation();
                showMenuForHit(hit, browserEv.clientX, browserEv.clientY, browserEv);
            };
            domNode.addEventListener("contextmenu", onDomCtx, true);
            disposables.push({
                dispose: function () {
                    try { domNode.removeEventListener("contextmenu", onDomCtx, true); } catch (e) { /* bỏ qua */ }
                },
            });
        }

        return {
            dispose: function () {
                disposables.forEach(function (d) {
                    try { if (d && typeof d.dispose === "function") d.dispose(); } catch (e) { /* bỏ qua */ }
                });
                setPointer(domNode, false);
            },
        };
    }

    // ── 5. Render HTML (tooltip + chip link) cho chỗ hiển thị công thức ─────
    function tooltipText(item, target) {
        var parts = [item.label || item.name || ""];
        if (target) {
            var label = targetLabel(target);
            parts.push("Mở " + label);
            var desc = targetDescription(target);
            if (desc && desc !== label && desc !== item.description) parts.push(desc);
        }
        if (item.value_source) parts.push(item.value_source);
        else if (item.description) parts.push(item.description);
        return parts.filter(function (p) { return !!p; }).join(" · ");
    }

    /**
     * Vẽ công thức thành HTML: biến là chip; biến có đích thành link bấm được.
     * `opts.ctx` = context (_ContextBuilder.build) để tìm item/link.
     * Gọi `bind(root)` sau khi chèn HTML để click mở bản ghi.
     */
    function render(formula, opts) {
        opts = opts || {};
        _injectCSS();
        var ctx = opts.ctx || null;
        var tokens = tokenize(formula);
        var out = "";
        tokens.forEach(function (tok) {
            if (tok.type === "identifier" && !tok.is_keyword && !tok.is_function) {
                var item = findItem(tok.text, ctx);
                if (item) {
                    var target = resolve(item, ctx);
                    var title = tooltipText(item, target);
                    var attrs = ' class="afb-fl-var' + (target ? " afb-fl-link" : "")
                        + '" data-afb-var="' + esc(tok.text) + '"'
                        + (title ? ' title="' + esc(title) + '"' : "");
                    if (target) {
                        attrs += ' role="link" tabindex="0" data-afb-target="'
                            + esc(JSON.stringify(target)) + '"';
                    }
                    out += "<span" + attrs + ">" + esc(tok.text) + "</span>";
                    return;
                }
            }
            if (tok.type === "identifier" && tok.is_function) {
                out += '<span class="afb-fl-fn">' + esc(tok.text) + "</span>";
                return;
            }
            out += esc(tok.text);
        });
        return out;
    }

    /**
     * Gắn click/keyboard mở bản ghi cho HTML do `render()` sinh.
     * Bấm thường mở cùng tab; Ctrl/Cmd + bấm mở tab mới; chuột phải có menu
     * riêng (xử lý ở `ensureGlobalSetup`).
     */
    function bind(rootEl) {
        if (!rootEl || typeof rootEl.addEventListener !== "function") return;
        if (rootEl.__afbFormulaLinksBound) return;
        rootEl.__afbFormulaLinksBound = true;
        ensureGlobalSetup();
        function activate(el, ev) {
            if (!el || !el.getAttribute) return;
            var raw = el.getAttribute("data-afb-target");
            if (!raw) return;
            try {
                var target = JSON.parse(raw);
                if (_isModKey(ev)) openTarget(target, { newTab: true });
                else openTarget(target);
            } catch (e) { /* bỏ qua */ }
        }
        rootEl.addEventListener("click", function (ev) {
            var el = ev.target && ev.target.closest
                ? ev.target.closest(".afb-fl-link") : null;
            if (!el) return;
            ev.preventDefault();
            activate(el, ev);
        });
        rootEl.addEventListener("keydown", function (ev) {
            if (ev.key !== "Enter" && ev.key !== " ") return;
            var el = ev.target && ev.target.closest
                ? ev.target.closest(".afb-fl-link") : null;
            if (!el) return;
            ev.preventDefault();
            activate(el, ev);
        });
    }

    // Bơm CSS ngay khi nạp (nếu có DOM) để link trong tooltip sidebar có kiểu
    // cả trước lúc Monaco khởi tạo xong.
    try { _injectCSS(); } catch (e) { /* bỏ qua */ }

    var api = {
        COMMAND_ID: COMMAND_ID,
        tokenize: tokenize,
        findItem: findItem,
        normalizeTarget: normalizeTarget,
        targetLabel: targetLabel,
        targetDescription: targetDescription,
        linkText: linkText,
        registerResolver: registerResolver,
        resolve: resolve,
        openTarget: openTarget,
        openTargetInNewTab: openTargetInNewTab,
        targetUrl: targetUrl,
        absoluteUrl: absoluteUrl,
        copyLink: copyLink,
        buildContextMenuItems: buildContextMenuItems,
        showContextMenu: showContextMenu,
        parseCommandHref: parseCommandHref,
        hoverLinkMarkdown: hoverLinkMarkdown,
        hoverLinkContents: hoverLinkContents,
        tokenAtPosition: tokenAtPosition,
        resolveAtPosition: resolveAtPosition,
        attachEditor: attachEditor,
        render: render,
        bind: bind,
        _ensureGlobalSetup: ensureGlobalSetup,
        _closeContextMenu: _closeContextMenu,
        _resetResolvers: function () { _providers = []; },
    };

    // Xuất namespace — trình duyệt (Desk) hoặc Node (test).
    try {
        if (typeof frappe !== "undefined" && typeof frappe.provide === "function") {
            frappe.provide("formula_builder.formula");
        }
    } catch (e) { /* không có frappe (Node) */ }
    if (root) {
        root.formula_builder = root.formula_builder || {};
        root.formula_builder.formula = root.formula_builder.formula || {};
        root.formula_builder.formula.FormulaLinks = api;
    }
    if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window
    : (typeof globalThis !== "undefined" ? globalThis : this));
