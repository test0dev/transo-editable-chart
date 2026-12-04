window.__ModuleLoader__.load({id:'@transo/transo-editable-chart',factory(require){const module={exports:{}};const exports=module.exports;
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  inject: () => inject
});
module.exports = __toCommonJS(index_exports);
var import_react = __toESM(require("react"), 1);
var ID = "@transo/transo-editable-chart";
function ChartPreview({ sessionId, resourceAddress, content, useResource }) {
  const metadata = useResource(resourceAddress);
  const project = metadata.value?.absolutePath;
  const version = metadata.value?.version;
  import_react.default.useEffect(() => {
    if (version && content.kind === "renderer") content.loaded?.(version);
  }, [version, content]);
  if (!project) return /* @__PURE__ */ import_react.default.createElement("p", { role: "status" }, "Loading chart project\u2026");
  return /* @__PURE__ */ import_react.default.createElement(
    "iframe",
    {
      title: "Editable chart project",
      src: `/generating-editable-charts/session/${encodeURIComponent(sessionId)}/?project=${encodeURIComponent(project)}`,
      style: { width: "100%", height: "100%", minHeight: 500, border: 0 }
    }
  );
}
var inject = ["documentPreviews", "slots"];
function apply(ctx) {
  ctx.effect(() => ctx.documentPreviews.register({ id: ID, extensions: ["chart.json"], title: () => "Editable charts", loading: "renderer" }));
  ctx.effect(() => ctx.slots.inject("sidebar.right.tab.document", () => ctx.slots.register({ name: "sidebar.right.tab.document", key: ID }, ChartPreview)));
}

return module.exports;}});
