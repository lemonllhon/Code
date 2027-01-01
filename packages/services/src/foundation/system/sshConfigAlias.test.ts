import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSshConfigAliases } from "./sshConfigAlias.js";

test("Host aliases on one line respect exclusions, duplicates and pattern defaults", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ssh-multi-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dir, "config");
  await writeFile(
    config,
    `Host one two *.example !excluded excluded
  HostName endpoint.invalid
Host two
  User second
Host -bad !ignored ?
Host *
  ProxyCommand cloudflared access ssh --hostname %h
`,
  );
  const options = await readSshConfigAliases(config);
  assert.deepEqual(
    options.map((item) => item.alias),
    ["one", "two"],
  );
  assert.equal(options[1]?.username, "second");
  assert.ok(options.every((item) => item.host === "endpoint.invalid" && item.cloudflareAccess));
});

test("conditional Includes never leak proxy, key or account settings across aliases", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ssh-scoped-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dir, "config");
  await writeFile(
    config,
    `Host first
  Include tunnel
  User later
Host plain
  HostName plain.invalid
Host other
  Include tunnel
Match all
  Include unknown
Host last
  Port 2222
`,
  );
  await writeFile(
    join(dir, "tunnel"),
    `ProxyCommand cloudflared access ssh --hostname %h
IdentityFile ~/.ssh/special
User first-wins
Include config
Host plain
  Port 3333
`,
  );
  await writeFile(join(dir, "unknown"), "IdentityFile ~/.ssh/unrelated\n");
  const options = await readSshConfigAliases(config);
  assert.deepEqual(
    options.map((item) => item.alias),
    ["first", "plain", "other", "last"],
  );
  assert.deepEqual(
    options.map((item) => item.username),
    ["first-wins", undefined, "first-wins", undefined],
  );
  assert.deepEqual(
    options.filter((item) => item.cloudflareAccess).map((item) => item.alias),
    ["first", "other"],
  );
  assert.deepEqual(
    options.map((item) => item.port),
    [undefined, undefined, undefined, 2222],
  );
  assert.equal(options[1]?.privateKeyPath, undefined);
  assert.equal(options[3]?.privateKeyPath, undefined);
  assert.match(options[2]?.privateKeyPath ?? "", /[\\/]special$/);
});

test("SSH aliases recognize the fixed Cloudflare transport without projecting commands", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ssh-config-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dir, "config");
  await writeFile(
    config,
    `Include aliases
Host plain
  HostName plain.example.org
  ProxyCommand none
Host custom
  ProxyCommand cloudflared access ssh --hostname %h --token fixture-secret
Host jump
  ProxyJump bastion
Host *
  ProxyCommand /opt/homebrew/bin/cloudflared access ssh --hostname %h
`,
  );
  await writeFile(
    join(dir, "aliases"),
    `Host tunnel
  HostName ssh.example.org
  User demo
  Port 2222
  IdentityFile ~/.ssh/fixture
  ProxyCommand cloudflared access ssh --hostname %h
Host windows
  ProxyCommand="C:\\Program Files\\cloudflared.exe" access ssh --hostname="%h"
Host drive-root
  ProxyCommand C:\\cloudflared.exe access ssh --hostname %h
Host inherited
  HostName inherited.example.org
`,
  );
  const aliases = await readSshConfigAliases(config);
  assert.deepEqual(
    aliases.filter((item) => item.cloudflareAccess).map((item) => item.alias),
    ["tunnel", "windows", "drive-root", "inherited"],
  );
  assert.equal(aliases[0]?.host, "ssh.example.org");
  assert.equal(aliases[0]?.port, 2222);
  assert.equal(aliases[0]?.username, "demo");
  assert.match(aliases[0]?.privateKeyPath ?? "", /[\\/]fixture$/);
  assert.deepEqual(
    aliases
      .filter((item) => item.unsupportedProxy)
      .map((item) => [item.alias, item.unsupportedProxy]),
    [
      ["custom", "ProxyCommand"],
      ["jump", "ProxyJump"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(aliases), /fixture-secret|cloudflared|bastion|--token/i);
});

test("effective ssh -G output wins and SSH query failures retain static mode", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ssh-query-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dir, "config");
  await writeFile(
    config,
    `Host from-query
Host plain
Host no-query
Host extra
Host *
  ProxyCommand cloudflared access ssh --hostname %h
`,
  );
  const options = await readSshConfigAliases(config, async (alias) => {
    if (alias === "no-query") return null;
    if (alias === "plain") return "hostname plain.example.org\n";
    const extra = alias === "extra" ? " && echo fixture-secret" : "";
    return `hostname ssh.example.org\nport 23\nuser demo\nidentityfile ~/.ssh/default\nproxycommand cloudflared access ssh --hostname %h${extra}\n`;
  });
  assert.deepEqual(
    options.filter((item) => item.cloudflareAccess).map((item) => item.alias),
    ["from-query", "no-query"],
  );
  assert.equal(options[0]?.port, 23);
  assert.equal(options[0]?.privateKeyPath, undefined);
  assert.equal(options[3]?.unsupportedProxy, "ProxyCommand");
  assert.doesNotMatch(JSON.stringify(options), /fixture-secret|cloudflared|echo/i);
});

test("first proxy directive decides unsupported type without disclosing its arguments", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ssh-unsupported-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const config = join(dir, "config");
  await writeFile(
    config,
    `Host skip
  ProxyJump none
Host custom
  ProxyCommand custom-helper %h %p
Host jump
  ProxyJump jump.invalid
Host via-query
Host *
  ProxyCommand cloudflared access ssh --hostname %h
`,
  );
  const options = await readSshConfigAliases(config, async (alias) =>
    alias === "via-query"
      ? "proxyjump jump.invalid\nproxycommand cloudflared access ssh --hostname %h"
      : null,
  );
  assert.deepEqual(
    options.map((option) => option.unsupportedProxy),
    [undefined, "ProxyCommand", "ProxyJump", "ProxyJump"],
  );
  assert.ok(options.every((option) => !option.cloudflareAccess));
  assert.doesNotMatch(JSON.stringify(options), /jump\.invalid|custom-helper|%h|%p/i);
});
