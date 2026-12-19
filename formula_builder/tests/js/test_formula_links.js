#!/usr/bin/env node
/**
 * Test Node thuần cho `formula_builder/public/js/formula_builder_links.js`
 * (tokenizer · renderer chip/tooltip · resolver link bấm mở bản ghi).
 *
 * KHÔNG cần site, KHÔNG cần npm — chạy:
 *     node formula_builder/tests/js/test_formula_links.js
 *
 * Yêu cầu Owner mục 11: biến trong công thức hover có tooltip; biến ánh xạ
 * tới bản ghi thì bấm mở được (như link doctype); biến không có bản ghi đích
 * thì KHÔNG hiện link, vẫn giữ tooltip.
 */
"use strict";

const path = require("path");
const FL = require(path.join(
    __dirname, "..", "..", "public", "js", "formula_builder_links.js"));

let passed = 0;
const failed = [];

function check(name, fn) {
    try {
        fn();
        passed += 1;
        console.log("  PASS  " + name);
    } catch (err) {
        failed.push(name);
        console.log("  FAIL  " + name);
        console.log("        " + (err && err.message ? err.message : err));
    }
}

function eq(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        throw new Error((msg || "không khớp") + "\n        thực tế: " + a + "\n        mong đợi: " + e);
    }
}

function assert(cond, msg) {
    if (!cond) throw new Error(msg || "assert thất bại");
}

function identTokens(formula) {
    return FL.tokenize(formula)
        .filter(t => t.type === "identifier")
        .map(t => t.text);
}

// ── Tokenizer ───────────────────────────────────────────────────────────
check("tokenize: công thức ví dụ OH_QLY_PCT * (TONG_VL + TONG_NC)", () => {
    eq(identTokens("OH_QLY_PCT * (TONG_VL + TONG_NC)"),
        ["OH_QLY_PCT", "TONG_VL", "TONG_NC"]);
});

check("tokenize: bỏ qua chuỗi literal, không tách biến trong 'TONG_VL'", () => {
    eq(identTokens("lookup_rule('TONG_VL', H_mm)"),
        ["lookup_rule", "H_mm"]);
});

check("tokenize: gói tham chiếu bảng con items[0].field và items.slug.field", () => {
    eq(identTokens("items[0].glass_thick + items.kinh_canh.glass_thick"),
        ["items[0].glass_thick", "items.kinh_canh.glass_thick"]);
});

check("tokenize: giữ $VAR và đánh dấu hàm / từ khoá", () => {
    const toks = FL.tokenize("IF($VAT_RATE > 0, round(A1), 0)");
    const byText = {};
    toks.filter(t => t.type === "identifier").forEach(t => { byText[t.text] = t; });
    assert(byText["IF"].is_keyword, "IF phải là keyword");
    assert(byText["round"].is_function, "round phải là function");
    assert(byText["$VAT_RATE"] && !byText["$VAT_RATE"].is_keyword, "$VAT_RATE là biến");
});

check("tokenize: số thập phân/số mũ không tách thành biến", () => {
    eq(identTokens("2.5e-3 * X + 10"), ["X"]);
});

check("tokenize: chú thích # bị bỏ qua", () => {
    eq(identTokens("A + B # TONG_VL không phải biến"), ["A", "B"]);
});

// ── Resolver ────────────────────────────────────────────────────────────
check("resolve: item.link do server trả thắng provider", () => {
    FL._resetResolvers();
    FL.registerResolver(() => ({ doctype: "Sai", name: "SAI" }));
    const target = FL.resolve({
        name: "OH_QLY_PCT",
        link: { doctype: "AL Cost Bucket", name: "OH_QLY_PCT" },
    }, null);
    eq(target.doctype, "AL Cost Bucket");
    eq(target.name, "OH_QLY_PCT");
    eq(target.route, ["Form", "AL Cost Bucket", "OH_QLY_PCT"]);
    FL._resetResolvers();
});

check("resolve: provider trả null ⇒ không có link (null)", () => {
    FL._resetResolvers();
    FL.registerResolver(() => null);
    eq(FL.resolve({ name: "X" }, {}), null);
    FL._resetResolvers();
});

check("resolve: provider lỗi không làm hỏng provider kế tiếp", () => {
    FL._resetResolvers();
    const oldWarn = console.warn;
    console.warn = () => {};
    try {
        FL.registerResolver(() => { throw new Error("boom"); });
        FL.registerResolver((item) => item.source_kind === "cost_bucket"
            ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);
        const t = FL.resolve({ name: "TONG_VL", source_kind: "cost_bucket", source_ref: "TONG_VL" }, {});
        eq(t.doctype, "AL Cost Bucket");
        eq(FL.resolve({ name: "KHAC" }, {}), null);
    } finally {
        console.warn = oldWarn;
        FL._resetResolvers();
    }
});

check("registerResolver cùng id ⇒ thay thế, không nhân bản", () => {
    FL._resetResolvers();
    let calls = 0;
    FL.registerResolver(() => { calls += 1; return null; }, { id: "app" });
    FL.registerResolver(() => { calls += 100; return null; }, { id: "app" });
    FL.resolve({ name: "A" }, {});
    eq(calls, 100);
    FL._resetResolvers();
});

// ── Renderer chip/tooltip/link ──────────────────────────────────────────
function makeCtx() {
    return {
        allItems: [
            {
                name: "OH_QLY_PCT", insert: "OH_QLY_PCT",
                label: "OH_QLY_PCT — Chi phí quản lý",
                value_source: "Tính tự động khi chạy",
                link: {
                    doctype: "AL Cost Bucket", name: "OH_QLY_PCT",
                    label: "Chi phí quản lý", description: "Nhóm chi phí",
                },
            },
            {
                name: "TONG_VL", insert: "TONG_VL",
                label: "TONG_VL — Tổng vật liệu",
                value_source: "Tính tự động khi chạy",
                source_kind: "cost_bucket", source_ref: "TONG_VL",
            },
            {
                name: "TONG_NC", insert: "TONG_NC",
                label: "TONG_NC — Tổng nhân công",
                value_source: "Tính khi chạy",
                source_kind: "fvb_scope", source_ref: "TONG_NC",
            },
        ],
        current_doctype: "AL Cost Template",
        current_docname: "CT-1",
    };
}

/** Lấy nội dung thuộc tính title của chip biến (chữ người dùng thấy). */
function chipTitle(html, varName) {
    const m = html.match(new RegExp('<span[^>]*data-afb-var="' + varName + '"[^>]*>'));
    assert(m, "không thấy chip " + varName);
    const t = m[0].match(/\stitle="([^"]*)"/);
    return t ? t[1] : "";
}

check("targetLabel/linkText: dùng nhãn người đọc, không dùng doctype/name thô", () => {
    const target = {
        doctype: "AL Cost Bucket", name: "TONG_VL",
        label: "Tổng vật liệu", description: "Nhóm chi phí",
    };
    eq(FL.targetLabel(target), "Tổng vật liệu");
    eq(FL.linkText(target), "↗ Mở Tổng vật liệu — Nhóm chi phí");
    assert(!FL.linkText(target).includes("AL Cost Bucket"), "không được phơi tên DocType");
    assert(!FL.linkText(target).includes("TONG_VL"), "không được phơi mã bản ghi");
    // Không có label/mô tả ⇒ fallback "bản ghi", vẫn không phơi doctype/name.
    eq(FL.linkText({ doctype: "AL Cost Bucket", name: "TONG_VL" }), "↗ Mở bản ghi");
    // Chỉ có mô tả ⇒ dùng mô tả làm nhãn.
    eq(FL.targetLabel({ doctype: "AL Cost Bucket", name: "X", description: "Nhóm chi phí" }),
        "Nhóm chi phí");
});

check("render: biến có link mở bản ghi, biến không có đích không phải link; giữ tooltip", () => {
    FL._resetResolvers();
    FL.registerResolver((item) => {
        if (item.source_kind === "cost_bucket") {
            return { doctype: "AL Cost Bucket", name: item.source_ref };
        }
        return null;
    });
    const html = FL.render("OH_QLY_PCT * (TONG_VL + TONG_NC)", { ctx: makeCtx() });
    assert(html.includes('data-afb-var="OH_QLY_PCT"'), "phải có chip OH_QLY_PCT");
    assert(html.includes('data-afb-var="TONG_VL"'), "phải có chip TONG_VL");
    assert(html.includes('data-afb-var="TONG_NC"'), "phải có chip TONG_NC");
    assert(html.includes("afb-fl-link") && html.includes('data-afb-target='), "phải có link");
    // OH_QLY_PCT và TONG_VL link; TONG_NC không link
    const ncMatch = html.match(/<span[^>]*data-afb-var="TONG_NC"[^>]*>/);
    assert(ncMatch && !ncMatch[0].includes("afb-fl-link"), "TONG_NC không được là link");
    assert(ncMatch && ncMatch[0].includes("title="), "biến không link vẫn phải có tooltip");
    const ohMatch = html.match(/<span[^>]*data-afb-var="OH_QLY_PCT"[^>]*>/);
    assert(ohMatch && ohMatch[0].includes("afb-fl-link"), "OH_QLY_PCT phải là link");
    // Tooltip hiển thị nhãn người đọc, KHÔNG phơi tên DocType/mã bản ghi.
    const ohTitle = chipTitle(html, "OH_QLY_PCT");
    assert(ohTitle.includes("Chi phí quản lý"), "tooltip phải nêu nhãn người đọc");
    assert(!ohTitle.includes("AL Cost Bucket"), "tooltip không được phơi tên DocType");
    assert(!ohTitle.includes("Mở OH_QLY_PCT"), "tooltip không được phơi mã bản ghi ở đích mở");
    // Biến không có label ⇒ fallback "Mở bản ghi", vẫn không phơi kỹ thuật.
    const vlTitle = chipTitle(html, "TONG_VL");
    assert(vlTitle.includes("Mở bản ghi"), "thiếu label ⇒ fallback 'Mở bản ghi'");
    assert(!vlTitle.includes("AL Cost Bucket") && !vlTitle.includes("Mở TONG_VL"),
        "tooltip không được phơi tên DocType/mã bản ghi ở đích mở");
    FL._resetResolvers();
});

check("render: hàm không thành link, tên biến giữ nguyên văn", () => {
    const html = FL.render("round(1.5) + OH_QLY_PCT", { ctx: makeCtx() });
    assert(html.includes('<span class="afb-fl-fn">round</span>'), "hàm phải có class afb-fl-fn");
    assert(!html.includes('data-afb-var="round"'), "tên hàm không phải biến");
});

// ── Hover markdown ──────────────────────────────────────────────────────
check("hoverLinkContents: có link command URI khi có đích, rỗng khi không", () => {
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? {
            doctype: "AL Cost Bucket", name: item.source_ref,
            label: "Tổng vật liệu", description: "Nhóm chi phí",
        } : null);
    const ctx = makeCtx();
    const ok = FL.hoverLinkContents(ctx.allItems[1], ctx);
    assert(ok.length >= 1, "phải có entry link");
    assert(ok[0].isTrusted === true, "markdown phải isTrusted để Monaco cho command link");
    assert(ok[0].value.includes("command:formula_builder.openFormulaLink?"), "phải là command URI");
    assert(ok[0].value.includes("↗ Mở Tổng vật liệu"), "nhãn link dùng tên người đọc");
    assert(ok[0].value.includes("Nhóm chi phí"), "kèm mô tả người đọc");
    assert(!ok[0].value.includes("AL Cost Bucket"), "nhãn link không phơi tên DocType");
    assert(!ok[0].value.includes("TONG_VL"), "nhãn link không phơi mã bản ghi");
    const none = FL.hoverLinkContents(ctx.allItems[2], ctx);
    eq(none, []);
    FL._resetResolvers();
});

check("hoverLinkContents: provider không có label ⇒ fallback 'bản ghi', không phơi doctype/name", () => {
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);
    const ctx = makeCtx();
    const ok = FL.hoverLinkContents(ctx.allItems[1], ctx);
    assert(ok.length >= 1, "phải có entry link");
    assert(ok[0].value.includes("↗ Mở bản ghi"), "thiếu label ⇒ 'Mở bản ghi'");
    assert(!ok[0].value.includes("AL Cost Bucket"), "không phơi tên DocType");
    assert(!ok[0].value.includes("TONG_VL"), "không phơi mã bản ghi");
    FL._resetResolvers();
});

// ── Token tại vị trí con trỏ (Ctrl/Cmd + bấm) ──────────────────────────
check("resolveAtPosition: tìm đúng biến dưới con trỏ + target", () => {
    const ctx = makeCtx();
    ctx.allItems[0].link = null;
    ctx.allItems[0].source_kind = "cost_bucket";
    ctx.allItems[0].source_ref = "OH_QLY_PCT";
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);
    const line = "OH_QLY_PCT * (TONG_VL + TONG_NC)";
    const model = { getLineContent: () => line };
    // Cột 3 nằm trong OH_QLY_PCT (1-based)
    const hit = FL.resolveAtPosition(model, { lineNumber: 1, column: 3 }, ctx);
    eq(hit.token, "OH_QLY_PCT");
    eq(hit.target.doctype, "AL Cost Bucket");
    // Cột của TONG_NC — không target
    const col = line.indexOf("TONG_NC") + 2;
    const miss = FL.resolveAtPosition(model, { lineNumber: 1, column: col }, ctx);
    eq(miss.token, "TONG_NC");
    eq(miss.target, null);
    FL._resetResolvers();
});

// ── Mở bản ghi ──────────────────────────────────────────────────────────
check("openTarget: gọi frappe.set_route('Form', doctype, name)", () => {
    const routes = [];
    global.frappe = {
        set_route: function () { routes.push(Array.prototype.slice.call(arguments)); },
    };
    const closed = [];
    global.formula_builder = { formula: { closeDialog: () => closed.push(1) } };
    const ok = FL.openTarget({ doctype: "AL Cost Bucket", name: "OH_QLY_PCT" });
    assert(ok === true, "phải mở được");
    eq(routes, [["Form", "AL Cost Bucket", "OH_QLY_PCT"]]);
    eq(closed.length, 1, "phải đóng dialog formula builder trước khi chuyển trang");
    delete global.frappe;
    delete global.formula_builder;
});

check("openTarget: target rỗng/null trả false", () => {
    eq(FL.openTarget(null), false);
    eq(FL.openTarget({}), false);
});

// ── URL / mở tab mới ────────────────────────────────────────────────────
check("targetUrl/absoluteUrl: target doctype/name → /app/<slug>/<name> tuyệt đối", () => {
    const target = { doctype: "AL Cost Bucket", name: "OH_QLY_PCT" };
    eq(FL.targetUrl(FL.normalizeTarget(target)), "/app/al-cost-bucket/OH_QLY_PCT");
    const oldWin = global.window;
    global.window = { location: { origin: "https://erp.example" } };
    try {
        eq(FL.absoluteUrl(target), "https://erp.example/app/al-cost-bucket/OH_QLY_PCT");
        // URL ngoài (http/https) giữ nguyên, không ghép origin.
        eq(FL.absoluteUrl({ route: "https://example.com/x" }), "https://example.com/x");
        // Chặn scheme nguy hiểm.
        eq(FL.absoluteUrl({ route: "javascript:alert(1)" }), "");
    } finally {
        global.window = oldWin;
    }
});

check("openTarget newTab: mở tab mới, KHÔNG đổi route, KHÔNG đóng dialog", () => {
    const routes = [];
    const opened = [];
    const closed = [];
    const oldWin = global.window;
    global.frappe = { set_route: function () { routes.push(Array.prototype.slice.call(arguments)); } };
    global.formula_builder = { formula: { closeDialog: () => closed.push(1) } };
    global.window = {
        location: { origin: "https://erp.example" },
        open: function () { opened.push(Array.prototype.slice.call(arguments)); return {}; },
    };
    try {
        const ok = FL.openTarget({ doctype: "AL Cost Bucket", name: "OH_QLY_PCT" }, { newTab: true });
        assert(ok === true, "phải mở được tab mới");
        eq(routes, [], "không được đổi route trang hiện tại");
        eq(closed, [], "không được đóng dialog khi mở tab mới");
        eq(opened, [[
            "https://erp.example/app/al-cost-bucket/OH_QLY_PCT",
            "_blank",
            "noopener",
        ]]);
        // target.new_tab = true cũng đi đường tab mới.
        const ok2 = FL.openTarget({ doctype: "AL Cost Bucket", name: "TONG_VL", new_tab: true });
        assert(ok2 === true, "new_tab: true vẫn mở tab mới");
        eq(opened.length, 2);
        eq(routes.length, 0);
    } finally {
        global.window = oldWin;
        delete global.frappe;
        delete global.formula_builder;
    }
});

// ── Xác định token link / không link ────────────────────────────────────
check("tokenAtPosition + resolveAtPosition: token có đích là link, token không đích thì null", () => {
    const ctx = makeCtx();
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);
    const line = "OH_QLY_PCT * (TONG_VL + TONG_NC)";
    const model = { getLineContent: () => line };
    const linkPos = { lineNumber: 1, column: 3 };
    eq(FL.tokenAtPosition(model, linkPos).text, "OH_QLY_PCT");
    const hitLink = FL.resolveAtPosition(model, linkPos, ctx);
    assert(hitLink && hitLink.target, "OH_QLY_PCT phải có link");
    const ncPos = { lineNumber: 1, column: line.indexOf("TONG_NC") + 2 };
    const hitNoLink = FL.resolveAtPosition(model, ncPos, ctx);
    eq(hitNoLink.token, "TONG_NC");
    eq(hitNoLink.target, null, "TONG_NC không phải link");
    // Vị trí ngoài biến (dấu *, khoảng trắng) không trả token.
    eq(FL.tokenAtPosition(model, { lineNumber: 1, column: 14 }), null);
    FL._resetResolvers();
});

// ── Menu chuột phải ─────────────────────────────────────────────────────
check("buildContextMenuItems: có 'Mở liên kết trong tab mới' và 'Sao chép liên kết'", () => {
    const items = FL.buildContextMenuItems({
        doctype: "AL Cost Bucket", name: "OH_QLY_PCT",
        label: "Chi phí quản lý",
    });
    eq(items.map(i => i.id), ["open-new-tab", "copy-link"]);
    eq(items[0].label, "Mở liên kết trong tab mới");
    eq(items[1].label, "Sao chép liên kết");
    eq(FL.buildContextMenuItems(null), []);
});

check("buildContextMenuItems editor: thêm Cắt/Sao chép/Dán/Chọn tất cả, disable khi không khả dụng", () => {
    const target = { doctype: "AL Cost Bucket", name: "OH_QLY_PCT", label: "Chi phí quản lý" };
    const calls = [];
    const editorEmpty = {
        getSelection: () => ({ isEmpty: () => true }),
        getValue: () => "",
        focus() { calls.push("focus"); },
        getAction: (id) => ({ run() { calls.push(id); return true; } }),
    };
    const items = FL.buildContextMenuItems(target, { editor: editorEmpty, inEditor: true });
    eq(items.map(i => i.id),
        ["open-new-tab", "copy-link", "cut", "copy", "paste", "select-all"]);
    eq(items.map(i => i.label), [
        "Mở liên kết trong tab mới", "Sao chép liên kết",
        "Cắt", "Sao chép", "Dán", "Chọn tất cả",
    ]);
    eq(items.slice(2).map(i => !!i.disabled), [true, true, false, true],
        "không có vùng chọn/nội dung ⇒ Cắt/Sao chép/Chọn tất cả phải disable");

    const editorFull = {
        getSelection: () => ({ isEmpty: () => false }),
        getValue: () => "TONG_VL",
        focus() { calls.push("focus2"); },
        getAction: (id) => ({ run() { calls.push(id); return true; } }),
    };
    const items2 = FL.buildContextMenuItems(target, { editor: editorFull, inEditor: true });
    eq(items2.slice(2).map(i => !!i.disabled), [false, false, false, false]);
    items2[2].run();
    eq(calls, ["focus2", "editor.action.clipboardCutAction"],
        "mục Cắt phải gọi action Monaco");

    // Không có editor (chip/tooltip ngoài editor) ⇒ giữ menu cũ 2 mục.
    eq(FL.buildContextMenuItems(target).map(i => i.id), ["open-new-tab", "copy-link"]);
});

check("parseCommandHref: lấy tham số từ command URI, rỗng với href khác", () => {
    const arg = encodeURIComponent(JSON.stringify("t1"));
    eq(FL.parseCommandHref("command:formula_builder.openFormulaLink?" + arg), JSON.stringify("t1"));
    eq(FL.parseCommandHref("https://erp.example/app/x"), "");
    eq(FL.parseCommandHref(""), "");
});

check("showContextMenu: dựng menu 2 mục, bấm mục mở tab mới / sao chép link", () => {
    const oldDoc = global.document;
    const oldWin = global.window;
    const oldNav = global.navigator;
    const opened = [];
    const copied = [];
    const makeEl = (tag) => {
        const el = {
            tagName: tag, style: {}, children: [], attrs: {}, listeners: {},
            parentNode: null,
            setAttribute(k, v) { this.attrs[k] = v; },
            getAttribute(k) { return this.attrs[k]; },
            addEventListener(t, fn) { this.listeners[t] = fn; },
            appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
            removeChild(child) {
                const i = this.children.indexOf(child);
                if (i >= 0) this.children.splice(i, 1);
                child.parentNode = null;
                return child;
            },
            getBoundingClientRect() { return { width: 210, height: 80 }; },
            contains() { return false; },
        };
        return el;
    };
    const body = makeEl("body");
    global.document = {
        head: makeEl("head"),
        body,
        getElementById() { return null; },
        createElement: makeEl,
        addEventListener() {},
    };
    global.window = {
        location: { origin: "https://erp.example" },
        innerWidth: 1024, innerHeight: 768,
        open: function () { opened.push(Array.prototype.slice.call(arguments)); return {}; },
        addEventListener() {},
    };
    global.navigator = {
        clipboard: {
            writeText(text) { copied.push(text); return Promise.resolve(); },
        },
    };
    try {
        const ok = FL.showContextMenu({ x: 50, y: 60 }, {
            doctype: "AL Cost Bucket", name: "OH_QLY_PCT", label: "Chi phí quản lý",
        });
        assert(ok === true, "phải dựng được menu");
        const menu = body.children[0];
        assert(menu && menu.className === "afb-fl-ctxmenu", "phải có menu .afb-fl-ctxmenu");
        eq(menu.children.map(c => c.attrs["data-afb-action"]), ["open-new-tab", "copy-link"]);
        // Mục 1: mở tab mới.
        menu.children[0].listeners.click({ preventDefault() {}, stopPropagation() {} });
        eq(opened, [[
            "https://erp.example/app/al-cost-bucket/OH_QLY_PCT", "_blank", "noopener",
        ]]);
        assert(body.children.length === 0, "chọn xong phải đóng menu");
        // Dựng lại rồi bấm mục 2: sao chép liên kết.
        FL.showContextMenu({ x: 10, y: 20 }, {
            doctype: "AL Cost Bucket", name: "OH_QLY_PCT", label: "Chi phí quản lý",
        });
        const menu2 = body.children[0];
        menu2.children[1].listeners.click({ preventDefault() {}, stopPropagation() {} });
        eq(copied, ["https://erp.example/app/al-cost-bucket/OH_QLY_PCT"]);
    } finally {
        FL._closeContextMenu();
        global.document = oldDoc;
        global.window = oldWin;
        global.navigator = oldNav;
    }
});

// ── attachEditor (Ctrl/Cmd + bấm trong Monaco) ─────────────────────────
check("attachEditor: Ctrl/Cmd + bấm biến có đích mở TAB MỚI; click thường không mở", () => {
    const routes = [];
    const opened = [];
    const oldWin = global.window;
    global.window = {
        location: { origin: "https://erp.example" },
        open: function () { opened.push(Array.prototype.slice.call(arguments)); return {}; },
    };
    global.frappe = { set_route: function () { routes.push(Array.prototype.slice.call(arguments)); } };
    const ctx = makeCtx();
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);

    let downHandler = null;
    const editor = {
        getModel: () => ({ getLineContent: () => "OH_QLY_PCT * (TONG_VL + TONG_NC)" }),
        onMouseDown: (fn) => { downHandler = fn; return { dispose() {} }; },
        onMouseMove: () => ({ dispose() {} }),
        onMouseLeave: () => ({ dispose() {} }),
        getDomNode: () => null,
    };
    const handle = FL.attachEditor(editor, () => ctx);
    assert(typeof downHandler === "function", "phải đăng ký onMouseDown");

    // Click thường (không giữ phím) — không mở (editor dùng để sửa công thức)
    downHandler({ event: { ctrlKey: false, metaKey: false }, target: { position: { lineNumber: 1, column: 3 } } });
    eq(routes.length, 0, "click thường không được mở bản ghi");
    eq(opened.length, 0, "click thường không mở tab mới");

    // Ctrl + bấm — mở TAB MỚI, không đổi route
    downHandler({ event: { ctrlKey: true, metaKey: false }, target: { position: { lineNumber: 1, column: 3 } } });
    eq(routes, [], "Ctrl+click không được điều hướng trang hiện tại");
    eq(opened, [[
        "https://erp.example/app/al-cost-bucket/OH_QLY_PCT", "_blank", "noopener",
    ]]);

    // Cmd + bấm trên biến không có đích — không mở
    const col = "OH_QLY_PCT * (TONG_VL + TONG_NC)".indexOf("TONG_NC") + 2;
    downHandler({ event: { ctrlKey: false, metaKey: true }, target: { position: { lineNumber: 1, column: col } } });
    eq(opened.length, 1, "biến không có đích không mở");
    eq(routes.length, 0);

    // Chuột phải không kích hoạt Ctrl+click mở tab.
    downHandler({ event: { ctrlKey: true, metaKey: false, rightButton: true, button: 2 },
        target: { position: { lineNumber: 1, column: 3 } } });
    eq(opened.length, 1, "chuột phải không mở tab");

    handle.dispose();
    FL._resetResolvers();
    delete global.frappe;
    global.window = oldWin;
});

check("attachEditor: con trỏ dạng link khi rê lên biến có đích, thường khi không đích", () => {
    const ctx = makeCtx();
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);
    let moveHandler = null;
    let leaveHandler = null;
    const classState = { "afb-fl-cursor-pointer": false };
    const domNode = {
        style: { cursor: "" },
        classList: {
            toggle(name, on) { if (name === "afb-fl-cursor-pointer") classState[name] = !!on; },
        },
        addEventListener() {},
        removeEventListener() {},
    };
    const editor = {
        getModel: () => ({ getLineContent: () => "OH_QLY_PCT * (TONG_VL + TONG_NC)" }),
        onMouseDown: () => ({ dispose() {} }),
        onMouseMove: (fn) => { moveHandler = fn; return { dispose() {} }; },
        onMouseLeave: (fn) => { leaveHandler = fn; return { dispose() {} }; },
        onContextMenu: () => ({ dispose() {} }),
        getDomNode: () => domNode,
    };
    const handle = FL.attachEditor(editor, () => ctx);
    const line = "OH_QLY_PCT * (TONG_VL + TONG_NC)";
    // Rê lên OH_QLY_PCT (có đích) — không cần giữ Ctrl vẫn pointer.
    moveHandler({ event: {}, target: { position: { lineNumber: 1, column: 3 } } });
    eq(domNode.style.cursor, "pointer");
    assert(classState["afb-fl-cursor-pointer"] === true, "phải bật class con trỏ link");
    // Rê lên TONG_NC (không đích) — con trỏ thường.
    moveHandler({ event: {}, target: { position: { lineNumber: 1, column: line.indexOf("TONG_NC") + 2 } } });
    eq(domNode.style.cursor, "");
    assert(classState["afb-fl-cursor-pointer"] === false, "phải tắt class con trỏ link");
    // Rời editor — trả con trỏ thường.
    moveHandler({ event: {}, target: { position: { lineNumber: 1, column: 3 } } });
    leaveHandler();
    eq(domNode.style.cursor, "");
    handle.dispose();
    FL._resetResolvers();
});

check("attachEditor: chuột phải trên biến có đích mở menu; biến không đích giữ menu mặc định", () => {
    const oldDoc = global.document;
    const oldWin = global.window;
    const makeEl = (tag) => ({
        tagName: tag, style: {}, children: [], attrs: {}, listeners: {},
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return this.attrs[k]; },
        addEventListener(t, fn) { this.listeners[t] = fn; },
        appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
        removeChild(child) {
            const i = this.children.indexOf(child);
            if (i >= 0) this.children.splice(i, 1);
            child.parentNode = null;
            return child;
        },
        getBoundingClientRect() { return { width: 210, height: 80 }; },
        contains() { return false; },
    });
    const body = makeEl("body");
    global.document = {
        head: makeEl("head"), body,
        getElementById() { return null; },
        createElement: makeEl,
        addEventListener() {},
    };
    global.window = {
        location: { origin: "https://erp.example" },
        innerWidth: 1024, innerHeight: 768,
        open() { return {}; },
        addEventListener() {},
    };
    const ctx = makeCtx();
    FL._resetResolvers();
    FL.registerResolver((item) => item.source_kind === "cost_bucket"
        ? { doctype: "AL Cost Bucket", name: item.source_ref } : null);

    let ctxMenuHandler = null;
    const editor = {
        getModel: () => ({ getLineContent: () => "OH_QLY_PCT * (TONG_VL + TONG_NC)" }),
        onMouseDown: () => ({ dispose() {} }),
        onMouseMove: () => ({ dispose() {} }),
        onMouseLeave: () => ({ dispose() {} }),
        onContextMenu: (fn) => { ctxMenuHandler = fn; return { dispose() {} }; },
        getDomNode: () => null,
    };
    const handle = FL.attachEditor(editor, () => ctx);
    assert(typeof ctxMenuHandler === "function", "phải đăng ký onContextMenu");

    // Chuột phải trên OH_QLY_PCT → chặn menu mặc định, dựng menu riêng.
    let prevented = 0;
    ctxMenuHandler({
        event: {
            posx: 100, posy: 120,
            preventDefault() { prevented += 1; },
            stopPropagation() {},
            browserEvent: { preventDefault() {}, stopPropagation() {} },
        },
        target: { position: { lineNumber: 1, column: 3 } },
    });
    eq(prevented, 1, "phải chặn menu chuột phải mặc định");
    eq(body.children.length, 1, "phải dựng menu riêng");
    eq(body.children[0].className, "afb-fl-ctxmenu");
    FL._closeContextMenu();

    // Chuột phải trên TONG_NC (không đích) → không chặn, không dựng menu.
    const line = "OH_QLY_PCT * (TONG_VL + TONG_NC)";
    prevented = 0;
    ctxMenuHandler({
        event: {
            posx: 100, posy: 120,
            preventDefault() { prevented += 1; },
            stopPropagation() {},
            browserEvent: { preventDefault() {}, stopPropagation() {} },
        },
        target: { position: { lineNumber: 1, column: line.indexOf("TONG_NC") + 2 } },
    });
    eq(prevented, 0, "biến không có đích không được chặn menu mặc định");
    eq(body.children.length, 0, "biến không có đích không dựng menu link");

    handle.dispose();
    FL._resetResolvers();
    global.document = oldDoc;
    global.window = oldWin;
});

if (failed.length) {
    console.log("\n" + failed.length + " FAIL / " + (passed + failed.length) + " test");
    process.exit(1);
}
console.log("\n" + passed + " PASS");
