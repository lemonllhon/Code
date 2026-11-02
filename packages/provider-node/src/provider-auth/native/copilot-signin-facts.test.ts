import assert from "node:assert/strict";
import test from "node:test";
import { CopilotAuthDriver } from "./copilot.js";
import type { AuthDriverContext, AuthGrant } from "../driver.js";

const grant: AuthGrant = { type: "oauth", access: "fixture-oauth" };
for (const operation of ["quota", "exchange"])
  for (const status of [401, 403, 429, 503])
    test(`Copilot ${operation} ${status} reports only proven OAuth invalidation`, async () => {
      const reports: string[] = [];
      const driver = new CopilotAuthDriver(async () => Response.json({}, { status }));
      const context: AuthDriverContext = {
        read: async () => grant,
        write: async () => assert.fail("no credential write"),
        captureSignInReport: () => async (status) => {
          reports.push(status);
        },
      };
      try {
        await assert.rejects(
          operation === "quota" ? driver.quota(context) : driver.models(context),
        );
        assert.deepEqual(reports, status === 401 ? ["expired"] : []);
      } finally {
        driver.dispose();
      }
    });

test("Copilot successful quota reports renewed using the captured Host CAS", async () => {
  const reports: string[] = [];
  let captures = 0;
  const driver = new CopilotAuthDriver(async () => Response.json({ quota_snapshots: {} }));
  try {
    await driver.quota({
      read: async () => grant,
      write: async () => {},
      captureSignInReport: () => {
        captures++;
        return async (state) => {
          reports.push(state);
        };
      },
      reportSignIn: async () => assert.fail("must use captured CAS"),
    });
    assert.equal(captures, 1);
    assert.deepEqual(reports, ["renewed"]);
  } finally {
    driver.dispose();
  }
});

test("Copilot cancelled quota and rejected stale CAS cannot publish authorization facts", async () => {
  const abort = new AbortController();
  let reports = 0;
  const driver = new CopilotAuthDriver(async () => {
    abort.abort();
    return Response.json({});
  });
  const context: AuthDriverContext = {
    signal: abort.signal,
    read: async () => grant,
    write: async () => {},
    captureSignInReport: () => async () => {
      reports++;
    },
  };
  try {
    await assert.rejects(driver.quota(context));
    assert.equal(reports, 0);
  } finally {
    driver.dispose();
  }
  const stale = new CopilotAuthDriver(async () => Response.json({}));
  try {
    await assert.rejects(
      stale.quota({
        ...context,
        signal: undefined,
        captureSignInReport: () => async () => {
          throw new Error("Stale account sign-in report");
        },
      }),
      /Stale account/,
    );
  } finally {
    stale.dispose();
  }
});

for (const status of [401, 403, 429])
  test(`Copilot model refusal ${status} cannot invalidate a GitHub OAuth grant or repeat inference`, async () => {
    const reports: string[] = [];
    let current: AuthGrant = {
      ...grant,
      sessionToken: "fixture-session",
      sessionExpires: Date.now() + 3600000,
    };
    let posts = 0;
    const driver = new CopilotAuthDriver(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/v2/token"))
        return Response.json({ token: "fixture-renewed", expires_at: Date.now() / 1000 + 3600 });
      if (path === "/models")
        return Response.json({
          data: [{ id: "fixture", model_picker_enabled: true, capabilities: { type: "chat" } }],
        });
      posts++;
      return Response.json({ error: { message: "fixture refusal" } }, { status });
    });
    try {
      const response = await driver.fetch(
        new Request("https://api.githubcopilot.com/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: "fixture",
            messages: [{ role: "user", content: "fixture" }],
          }),
        }),
        {
          routingSingleAttempt: true,
          read: async () => current,
          write: async (next) => {
            current = next;
          },
          captureSignInReport: () => async (state) => {
            reports.push(state);
          },
        },
      );
      assert.equal(response.status, status);
      await response.text();
      assert.equal(posts, 1);
      assert.deepEqual(reports, []);
    } finally {
      driver.dispose();
    }
  });
