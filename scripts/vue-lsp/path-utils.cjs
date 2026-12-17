const fs = require("node:fs");
const { isAbsolute, relative, sep } = require("node:path");

function normalizePathKey(filePath, caseSensitive) {
  let unified = String(filePath).replaceAll("\\", "/");
  if (process.platform === "darwin") {
    unified = unified.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1");
  }
  return caseSensitive ? unified : unified.toLowerCase();
}

function resolveWithinWorkspaceDir(targetPath) {
  const cwd = process.cwd();
  const check = (candidate) => {
    const local = relative(cwd, candidate);
    return !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`);
  };
  if (check(targetPath)) return targetPath;
  try {
    const real = fs.realpathSync(targetPath);
    return check(real) ? real : undefined;
  } catch {
    return undefined;
  }
}

module.exports = { normalizePathKey, resolveWithinWorkspaceDir };
