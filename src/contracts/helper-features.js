// SEA 及 Node 独立归档使用同一常量，发版测试会和 package.json 对照。
export function getHelperFeatures(status) {
  const features = [
    "interrupt",
    "inputProbe",
    "safeInput",
    "turnTakeover",
    "pasteTarget",
    "pointerContext",
  ];
  if (status?.deviceLease) features.push("deviceLease");
  if (status?.richPaste) features.push("richPaste");
  if (status?.windowPreview) features.push("windowPreview");
  return { helperVersion: "1.0.13", features };
}
