import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readSshConfigAliases } from "./sshConfigAlias.js";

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
  assert.doesNotMatch(JSON.stringify(aliases), /fixture-secret|cloudflared|proxycommand/i);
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
  assert.doesNotMatch(JSON.stringify(options), /fixture-secret|cloudflared|proxycommand/i);
});
