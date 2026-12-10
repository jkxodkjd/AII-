/**
 * local-gateway — Harness Web 客户端插件（网页半边）。
 * 包级：package.json `dsh.client={platform:"web"}` + `exports["./client"]`；
 * 本文件只有一条 `window.__ModuleLoader__.load({id,factory})`，factory 形式。
 * 侧边栏加一行「网关」，主区全屏 iframe 指向宿主半边同源看板 `/local-gateway/dashboard`。
 */
window.__ModuleLoader__.load({
	id: "local-gateway",
	factory: (require) => {
		var module = { exports: {} };
		const React = require("react");
		const h = React.createElement;
		const PANEL_ID = "local-gateway";
		const DASH_PATH = "/local-gateway/dashboard";
		const TIP = "本地 OpenAI 兼容网关 · 不依赖 APK";

		function dashUrl() {
			try {
				return new URL(DASH_PATH, location.origin).href;
			} catch {
				return DASH_PATH;
			}
		}
		function PanelIcon() {
			return h("span", { "aria-hidden": "true", style: { fontSize: "15px", lineHeight: "1" } }, "🛰️");
		}
		function Page() {
			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", height: "100%", minHeight: "420px", minWidth: 0, boxSizing: "border-box", overflow: "hidden", background: "var(--dsw-alias-bg-layer-1, transparent)" } },
				[
					h("div", { key: "tip", title: TIP, style: { flex: "none", padding: "3px 10px", fontSize: "11.5px", lineHeight: "18px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: "var(--dsw-alias-label-tertiary, #888)", borderBottom: "0.5px solid var(--dsw-alias-border-l2, #e5e5e5)", userSelect: "none", cursor: "default" } }, TIP),
					h("div", { key: "frame", style: { flex: "1 1 auto", minHeight: 0, position: "relative", overflow: "hidden", overscrollBehavior: "contain" } },
						h("iframe", { key: "dash", src: dashUrl(), title: "Local Gateway", style: { position: "absolute", inset: 0, width: "100%", height: "100%", minHeight: "420px", display: "block", border: 0, background: "#0b0f14" } })),
				],
			);
		}
		function apply(ctx) {
			ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PANEL_ID, order: 8, label: "网关" }, PanelIcon));
			ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PANEL_ID }, Page));
		}
		module.exports.name = "local-gateway";
		module.exports.apply = apply;
		module.exports.inject = ["slots"];
		return module.exports;
	},
});
