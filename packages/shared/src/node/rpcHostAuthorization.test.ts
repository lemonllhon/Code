import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  allowsLocalRpcRequest,
  createRpcHostProofVerifier,
  takeRpcHostSecret,
} from "./rpcHostAuthorization.js";

test("local RPC admits loopback HTTP clients and local Web development origins", () => {
  assert.ok(allowsLocalRpcRequest("http://127.0.0.1:9000/ws", undefined));
  assert.ok(allowsLocalRpcRequest("http://[::1]:9000/ws", "http://localhost:5173"));
  assert.ok(!allowsLocalRpcRequest("http://example.invalid/ws", undefined));
  assert.ok(!allowsLocalRpcRequest("http://localhost/ws", "https://example.invalid"));
  assert.ok(!allowsLocalRpcRequest("http://localhost/ws", "null"));
  const env = { LCODE_RPC_HOST_SECRET: "fixture" };
  assert.equal(takeRpcHostSecret(env), "fixture");
  assert.equal(env.LCODE_RPC_HOST_SECRET, undefined);
});

test("host admission requires an independently configured host credential", () => {
  const secret = randomBytes(32).toString("hex");
  const login = randomBytes(32).toString("hex");
  assert.equal(createRpcHostProofVerifier(undefined)(undefined), false);
  assert.equal(createRpcHostProofVerifier("short")("short"), false);
  assert.equal(createRpcHostProofVerifier(secret, secret)(secret), false);
  const verify = createRpcHostProofVerifier(secret, login);
  assert.equal(verify(undefined), false);
  assert.equal(verify(login), false);
  assert.equal(verify(secret), true);
});
