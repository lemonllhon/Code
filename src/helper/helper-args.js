import { CuaHelperError } from "../broker/broker-protocol.js";

const VALUE_ARGUMENTS = new Map([
  ["--socket", "socketPath"],
  ["--broker-socket", "socketPath"],
  ["--pip-socket", "pipSocketPath"],
  ["--parent-pid", "parentPid"],
  ["--launcher-pid", "parentPid"],
  ["--exit-log", "exitLogPath"],
  ["--pip-mode", "pipMode"],
  ["--permission-request", "permissionRequest"],
  ["--permission-preflight", "permissionPreflight"],
  ["--mac-bootstrap", "macBootstrap"],
]);

export function isPlainHelperObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function hasControlCharacter(value) {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }
  return false;
}

export function requiredHelperString(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CuaHelperError(`${label} is required.`, { code: "invalid_request" });
  }
  return value.trim();
}

export function parseHelperArguments(argv) {
  if (!Array.isArray(argv)) {
    throw new CuaHelperError("Helper arguments are invalid.", { code: "invalid_request" });
  }
  const values = new Map();
  for (let index = 0; index < argv.length; ) {
    const flag = argv[index];
    if (typeof flag !== "string") {
      throw new CuaHelperError("Helper arguments are invalid.", { code: "invalid_request" });
    }
    const valueName = VALUE_ARGUMENTS.get(flag);
    const value = argv[index + 1];
    if (!valueName || value === undefined || values.has(valueName)) {
      throw new CuaHelperError("Helper arguments are invalid.", { code: "invalid_request" });
    }
    values.set(valueName, value);
    index += 2;
  }
  const socketPath = requiredHelperString(values.get("socketPath"), "Helper socket path");
  const rawParentPid = values.get("parentPid");
  const parentPid = rawParentPid === undefined ? undefined : Number(rawParentPid);
  if (parentPid !== undefined && (!Number.isSafeInteger(parentPid) || parentPid <= 0)) {
    throw new CuaHelperError("Helper parent pid must be a positive safe integer.", {
      code: "invalid_request",
    });
  }
  const permissionRequest = values.get("permissionRequest");
  if (
    permissionRequest !== undefined &&
    permissionRequest !== "accessibility" &&
    permissionRequest !== "screen_recording"
  ) {
    throw new CuaHelperError("Helper permission request is invalid.", {
      code: "invalid_request",
    });
  }
  const permissionPreflight = values.get("permissionPreflight");
  const macBootstrap = values.get("macBootstrap");
  if (macBootstrap !== undefined && (!parentPid || permissionPreflight || permissionRequest)) {
    throw new CuaHelperError("Managed macOS bootstrap requires an exclusive parent.", {
      code: "invalid_request",
    });
  }
  if (permissionPreflight !== undefined && permissionPreflight !== "screen_recording") {
    throw new CuaHelperError("Helper permission preflight is invalid.", {
      code: "invalid_request",
    });
  }
  if (permissionRequest && permissionPreflight) {
    throw new CuaHelperError("Helper permission modes are mutually exclusive.", {
      code: "invalid_request",
    });
  }
  const exitLogPath =
    values.get("exitLogPath") === undefined
      ? undefined
      : requiredHelperString(values.get("exitLogPath"), "Helper exit log path");
  const pipMode = values.get("pipMode");
  if (pipMode !== undefined && pipMode !== "enabled" && pipMode !== "disabled") {
    throw new CuaHelperError("Helper PiP mode is invalid.", { code: "invalid_request" });
  }
  const pipSocketPath =
    values.get("pipSocketPath") === undefined
      ? undefined
      : requiredHelperString(values.get("pipSocketPath"), "Helper PiP socket path");
  if (pipSocketPath === socketPath) {
    throw new CuaHelperError("Helper broker and PiP sockets must be different.", {
      code: "invalid_request",
    });
  }
  if (pipMode === "enabled" && (!pipSocketPath || parentPid === undefined)) {
    throw new CuaHelperError(
      "Helper PiP socket and managed parent are required when PiP is enabled.",
      { code: "invalid_request" },
    );
  }
  if (pipSocketPath && pipMode !== "enabled") {
    throw new CuaHelperError("Helper PiP socket requires enabled PiP mode.", {
      code: "invalid_request",
    });
  }
  return {
    socketPath,
    ...(macBootstrap === undefined
      ? {}
      : { macBootstrap: requiredHelperString(macBootstrap, "Bootstrap socket") }),
    ...(pipSocketPath ? { pipSocketPath } : {}),
    ...(parentPid === undefined ? {} : { parentPid }),
    ...(exitLogPath ? { exitLogPath } : {}),
    ...(pipMode ? { pipMode } : {}),
    ...(permissionRequest ? { permissionRequest } : {}),
    ...(permissionPreflight ? { permissionPreflight } : {}),
  };
}
