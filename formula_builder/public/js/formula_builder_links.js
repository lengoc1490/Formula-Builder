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
//   4. `attachEditor(editor, contextFn)` — gắn cho Monaco: Ctrl/Cmd + bấm vào
//      biến để mở bản ghi; `hoverLinkContents(item, ctx)` bổ sung liên kết
//      bấm được trong tooltip hover.
//   5. `openTarget(target)` — mở form bản ghi qua `frappe.set_route`.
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
        if (typeof target.route === "string" && target.route) return target.route;
        if (target.doctype && target.name) {
            return "/app/" + _slugDoctype(target.doctype) + "/"
                + encodeURIComponent(target.name);
        }
        return "";
    }

    /**
     * Mở bản ghi đích. Ưu tiên `frappe.set_route` (cùng tab, giống link
     * doctype của Frappe); `target.new_tab === true` → mở tab mới.
     */
    function openTarget(raw) {
        var target = normalizeTarget(raw);
        if (!target) return false;

        // Đang mở trong dialog Formula Builder ⇒ đóng trước khi rời trang để
        // overlay không nằm lại trên form bản ghi mới.
        try {
            var fb = root.formula_builder;
            if (fb && fb.formula && typeof fb.formula.closeDialog === "function") {
                fb.formula.closeDialog();
            }
        } catch (e) { /* bỏ qua */ }

        if (target.new_tab === true) {
            var url = targetUrl(target);
            if (url && typeof window !== "undefined") {
                window.open(url, "_blank", "noopener");
                return true;
            }
        }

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
        if (fallback && typeof window !== "undefined") {
            window.open(fallback, target.new_tab === false ? "_self" : "_blank", "noopener");
            return true;
        }
        return false;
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

    /**
     * Nối 1 lần toàn trang: đăng ký lệnh Monaco + bắt click fallback trên DOM
     * (phòng khi bản Monaco không tự xử lý command URI trong hover).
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
                    if (href.indexOf("command:" + COMMAND_ID) !== 0) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    var idx = href.indexOf("?");
                    var raw = idx >= 0 ? href.slice(idx + 1) : "";
                    try { raw = decodeURIComponent(raw); } catch (e) { /* giữ nguyên */ }
                    var target = _targetFromCommandArg(raw);
                    if (target) openTarget(target);
                }, true);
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
            { value: "_Bấm liên kết hoặc Ctrl/Cmd + bấm vào biến để mở bản ghi._" },
        ];
    }

    /** Tìm token biến tại vị trí con trỏ + item + target. */
    function resolveAtPosition(model, position, ctx) {
        if (!model || !position) return null;
        var lineText;
        try {
            lineText = model.getLineContent(position.lineNumber);
        } catch (e) {
            return null;
        }
        var tokens = tokenize(lineText);
        var col = position.column - 1;
        var picked = null;

        function pick(at) {
            for (var i = 0; i < tokens.length; i++) {
                var t = tokens[i];
                if (t.type !== "identifier" || t.is_keyword || t.is_function) continue;
                if (at >= t.start && at <= t.end) return t;
            }
            return null;
        }
        picked = pick(col) || pick(col - 1);
        if (!picked) return null;
        var item = findItem(picked.text, ctx);
        if (!item) return null;
        return { token: picked.text, item: item, target: resolve(item, ctx) };
    }

    /**
     * Gắn tương tác link cho 1 Monaco editor:
     *   • Ctrl/Cmd + bấm vào biến có đích → mở bản ghi;
     *   • đổi con trỏ sang dạng tay khi giữ Ctrl/Cmd trên biến có đích.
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

        if (typeof editor.onMouseDown === "function") {
            disposables.push(editor.onMouseDown(function (e) {
                var ev = e && e.event;
                var browser = ev && ev.browserEvent;
                var mod = (ev && (ev.ctrlKey || ev.metaKey))
                    || (browser && (browser.ctrlKey || browser.metaKey));
                if (!mod) return;
                var pos = e && e.target && e.target.position;
                if (!pos) return;
                var hit = resolveAtPosition(editor.getModel(), pos, getCtx());
                if (!hit || !hit.target) return;
                if (ev && ev.preventDefault) ev.preventDefault();
                if (browser && browser.preventDefault) browser.preventDefault();
                if (ev && ev.stopPropagation) ev.stopPropagation();
                openTarget(hit.target);
            }));
        }

        // Con trỏ dạng tay khi giữ phím để mở link.
        var domNode = typeof editor.getDomNode === "function" ? editor.getDomNode() : null;
        if (domNode && typeof editor.onMouseMove === "function") {
            disposables.push(editor.onMouseMove(function (e) {
                var ev = e && e.event;
                var browser = ev && ev.browserEvent;
                var mod = (ev && (ev.ctrlKey || ev.metaKey))
                    || (browser && (browser.ctrlKey || browser.metaKey));
                var pos = e && e.target && e.target.position;
                var hit = mod && pos
                    ? resolveAtPosition(editor.getModel(), pos, getCtx())
                    : null;
                domNode.style.cursor = (hit && hit.target) ? "pointer" : "";
            }));
            disposables.push(editor.onMouseLeave(function () {
                domNode.style.cursor = "";
            }));
        }

        return {
            dispose: function () {
                disposables.forEach(function (d) {
                    try { if (d && typeof d.dispose === "function") d.dispose(); } catch (e) { /* bỏ qua */ }
                });
                if (domNode) domNode.style.cursor = "";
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

    /** Gắn click/keyboard mở bản ghi cho HTML do `render()` sinh. */
    function bind(rootEl) {
        if (!rootEl || typeof rootEl.addEventListener !== "function") return;
        if (rootEl.__afbFormulaLinksBound) return;
        rootEl.__afbFormulaLinksBound = true;
        function activate(el) {
            if (!el || !el.getAttribute) return;
            var raw = el.getAttribute("data-afb-target");
            if (!raw) return;
            try {
                openTarget(JSON.parse(raw));
            } catch (e) { /* bỏ qua */ }
        }
        rootEl.addEventListener("click", function (ev) {
            var el = ev.target && ev.target.closest
                ? ev.target.closest(".afb-fl-link") : null;
            if (!el) return;
            ev.preventDefault();
            activate(el);
        });
        rootEl.addEventListener("keydown", function (ev) {
            if (ev.key !== "Enter" && ev.key !== " ") return;
            var el = ev.target && ev.target.closest
                ? ev.target.closest(".afb-fl-link") : null;
            if (!el) return;
            ev.preventDefault();
            activate(el);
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
        targetUrl: targetUrl,
        hoverLinkMarkdown: hoverLinkMarkdown,
        hoverLinkContents: hoverLinkContents,
        resolveAtPosition: resolveAtPosition,
        attachEditor: attachEditor,
        render: render,
        bind: bind,
        _ensureGlobalSetup: ensureGlobalSetup,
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
