interface CustomAboutDialogHtmlInput {
  applicationName: string;
  appVersion: string;
  copyright: string;
  optimizationLine: string;
  versionLabel: string;
  okButtonLabel: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function createCustomAboutDialogHtml(input: CustomAboutDialogHtmlInput): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
    />
    <title>${escapeHtml(input.applicationName)}</title>
    <style>
      :root {
        color-scheme: light dark;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
        --startup-page-bg: #f4f4f5;
        --about-primary: #0a0a0a;
        --about-primary-foreground: #fafafa;
        --about-primary-active: color-mix(in oklab, var(--about-primary) 80%, transparent);
      }

      * {
        box-sizing: border-box;
      }

      html,
      body {
        width: 100%;
        height: 100%;
        margin: 0;
        overflow: hidden;
        background: var(--startup-page-bg);
      }

      body {
        display: grid;
        place-items: center;
        padding: 0;
        user-select: none;
      }

      .about-window {
        width: 100%;
        max-width: 256px;
        height: 280px;
        display: grid;
        place-items: stretch;
        padding: 0;
        background: transparent;
      }

      .about-card {
        width: 100%;
        height: 100%;
        padding: 22px 15px 14px;
        display: flex;
        flex-direction: column;
        border: 0;
        border-radius: 0;
        background: transparent;
        color: #1d1d1f;
        box-shadow: none;
        -webkit-app-region: drag;
      }

      .content {
        width: 100%;
        max-width: 222px;
        margin: 0 auto;
        flex: 1;
        min-height: 0;
      }

      .app-icon {
        width: 52px;
        height: 52px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 12px;
        background: linear-gradient(180deg, #000000 0%, #151718 100%);
        color: #ffffff;
        box-shadow: 0 10px 13px -3px rgb(0 0 0 / 0.2), 0 4px 5px -3px rgb(0 0 0 / 0.2);
      }

      .app-logo {
        width: 30px;
        height: auto;
        display: block;
      }

      .title {
        margin: 20px 0 0;
        font-size: 13.5px;
        line-height: 1.18;
        font-weight: 700;
        letter-spacing: 0;
      }

      .meta {
        margin-top: 28px;
        display: flex;
        flex-direction: column;
        gap: 17px;
        font-size: 13px;
        line-height: 1.2;
        font-weight: 400;
        letter-spacing: 0;
        color: #303033;
      }


      .ok-button {
        width: 100%;
        height: 36px;
        border: 0;
        border-radius: 18px;
        background: var(--about-primary);
        color: var(--about-primary-foreground);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0;
        outline: none;
        cursor: default;
        -webkit-app-region: no-drag;
      }

      .ok-button:active {
        background: var(--about-primary-active);
      }

      @media (prefers-color-scheme: dark) {
        :root {
          --startup-page-bg: #171717;
          --about-primary: #fafafa;
          --about-primary-foreground: #0a0a0a;
          --about-primary-active: color-mix(in oklab, var(--about-primary) 80%, transparent);
        }

        .about-card {
          color: #e8e8e8;
        }

        .meta {
          color: #e2e2e2;
        }
      }
    </style>
  </head>
  <body>
    <main class="about-window" aria-label="${escapeHtml(input.applicationName)} About Window">
      <section class="about-card" role="dialog" aria-modal="true" aria-labelledby="about-title">
        <div class="content">
          <div class="app-icon" aria-hidden="true">
            <img src="data:image/png;base64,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" class="app-logo" alt="" draggable="false" />
          </div>
          <h1 id="about-title" class="title">
            ${escapeHtml(input.applicationName)}<br />
            ${escapeHtml(input.versionLabel)} ${escapeHtml(input.appVersion)}
          </h1>
          <div class="meta">
            ${input.optimizationLine ? `<div>${escapeHtml(input.optimizationLine)}</div>` : ""}
            <div>${escapeHtml(input.copyright)}</div>
          </div>
        </div>
        <div class="spacer"></div>
        <button class="ok-button" type="button" autofocus>${escapeHtml(input.okButtonLabel)}</button>
      </section>
    </main>
    <script>
      const closeWindow = () => window.close();
      document.querySelector(".ok-button")?.addEventListener("click", closeWindow);
      window.addEventListener("keydown", (event) => {
        if (event.key === "Escape" || event.key === "Enter") {
          closeWindow();
        }
      });
    </script>
  </body>
</html>`;
}
