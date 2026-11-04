/** 功能矩阵与计时用例共用原文件集；计时用例不能与其他文件竞争 CPU/IO。 */
export function providerRoutingTestGroups(files, serial = false) {
  if (serial) return [{ label: "serial", concurrency: 1, files }];
  const timed = (file) =>
    /(?:performance|providerAccountCapabilities|transport-close|transport-preload)\.test\.[cm]?[jt]s$/.test(
      file,
    );
  return [
    { label: "timing", concurrency: 1, files: files.filter(timed) },
    { label: "functional", concurrency: 4, files: files.filter((file) => !timed(file)) },
  ].filter((group) => group.files.length);
}
