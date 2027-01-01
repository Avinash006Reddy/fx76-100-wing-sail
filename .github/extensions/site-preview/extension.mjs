import { createServer } from "node:http";
import { CanvasError, createCanvas, joinSession } from "@microsoft/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };

const instances = new Map();

function validateUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new CanvasError("invalid_preview_url", "Enter a valid HTTP or HTTPS website URL.");
    }

    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new CanvasError("invalid_preview_url", "Preview URLs must use HTTP or HTTPS and cannot contain credentials.");
    }

    return url.href;
}

function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#39;",
    })[character]);
}

function renderHtml(targetUrl) {
    const escapedUrl = escapeHtml(targetUrl);
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="no-referrer" />
    <title>Website Preview</title>
    <style>
      :root { --status-bar-color: var(--background-color-default, #fff); }
      * { box-sizing: border-box; }
      body {
        display: flex;
        flex-direction: column;
        gap: 12px;
        height: 100vh;
        margin: 0;
        padding: 14px;
        background: var(--background-color-default, #fff);
        color: var(--text-color-default, #1f2328);
        font: 14px/1.45 var(--font-sans, "Segoe UI", sans-serif);
      }
      header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      h1 { margin: 0; font-size: 15px; font-weight: 600; }
      .tools { display: flex; align-items: center; gap: 8px; }
      a, button {
        color: var(--text-color-default, #1f2328);
        font: inherit;
      }
      a { font-size: 12px; }
      button {
        padding: 5px 10px;
        border: 1px solid var(--border-color-default, #d1d9e0);
        border-radius: 6px;
        background: var(--background-color-default, #fff);
        cursor: pointer;
      }
      button:focus-visible, a:focus-visible { outline: 2px solid var(--color-focus-outline, #0969da); outline-offset: 2px; }
      .frame-wrap {
        position: relative;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        border: 1px solid var(--border-color-default, #d1d9e0);
        border-radius: 8px;
        background: var(--background-color-default, #fff);
      }
      iframe { width: 100%; height: 100%; border: 0; background: #fff; }
      .status { color: var(--text-color-muted, #656d76); font-size: 12px; }
      @media (max-width: 420px) {
        body { padding: 10px; }
        header { align-items: flex-start; flex-direction: column; }
      }
    </style>
  </head>
  <body>
    <header>
      <h1>Website preview</h1>
      <div class="tools">
        <button id="reload" type="button">Reload</button>
        <a id="open" href="${escapedUrl}" target="_blank" rel="noopener noreferrer">Open in browser</a>
      </div>
    </header>
    <div class="frame-wrap">
      <iframe id="preview" title="Website preview" src="${escapedUrl}" sandbox="allow-forms allow-scripts" referrerpolicy="no-referrer"></iframe>
    </div>
    <div class="status" id="status" role="status" aria-live="polite">Showing ${escapedUrl}</div>
    <script>
      const frame = document.getElementById("preview");
      document.getElementById("reload").addEventListener("click", () => {
        frame.src = frame.src;
      });
      const events = new EventSource("/events");
      events.onmessage = (event) => {
        const { url } = JSON.parse(event.data);
        frame.src = url;
        document.getElementById("open").href = url;
        document.getElementById("status").textContent = "Showing " + url;
      };
      events.onerror = () => {
        document.getElementById("status").textContent = "Preview connection interrupted. Reload the canvas to reconnect.";
      };
    </script>
  </body>
</html>`;
}

function publishUrl(entry) {
    const message = `data: ${JSON.stringify({ url: entry.targetUrl })}\n\n`;
    for (const response of entry.clients) {
        response.write(message);
    }
}

async function startServer(targetUrl) {
    const entry = { targetUrl, clients: new Set(), server: null, url: "" };
    const server = createServer((request, response) => {
        const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
        if (pathname === "/events") {
            response.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache",
                Connection: "keep-alive",
            });
            entry.clients.add(response);
            response.write(`data: ${JSON.stringify({ url: entry.targetUrl })}\n\n`);
            response.on("close", () => entry.clients.delete(response));
            return;
        }
        if (pathname !== "/") {
            response.writeHead(404);
            response.end("Not found");
            return;
        }
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(renderHtml(entry.targetUrl));
    });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
        server.close();
        throw new Error("The preview server did not bind to a TCP port.");
    }
    entry.server = server;
    entry.url = `http://127.0.0.1:${address.port}/`;
    return entry;
}

const actionHandlers = {
    set_preview_url: async ({ instanceId, input }) => {
        const entry = instances.get(instanceId);
        if (!entry) {
            throw new CanvasError("preview_not_open", "Open the website preview before changing its URL.");
        }
        entry.targetUrl = validateUrl(input.url);
        publishUrl(entry);
        return { url: entry.targetUrl };
    },
};

const [declaration] = manifest.canvases;

await joinSession({
    canvases: {
        definitions: [
            createCanvas({
                ...declaration,
                actions: declaration.actions?.map((action) => {
                    const handler = Object.hasOwn(actionHandlers, action.name)
                        ? actionHandlers[action.name]
                        : undefined;
                    if (typeof handler !== "function") {
                        throw new Error(`No handler for action "${action.name}" declared in extension.json`);
                    }
                    return { ...action, handler };
                }),
                open: async ({ instanceId, input }) => {
                    const targetUrl = validateUrl(input.url);
                    let entry = instances.get(instanceId);
                    if (!entry) {
                        entry = await startServer(targetUrl);
                        instances.set(instanceId, entry);
                    } else {
                        entry.targetUrl = targetUrl;
                        publishUrl(entry);
                    }
                    return {
                        title: `Website Preview - ${new URL(targetUrl).host}`,
                        url: entry.url,
                    };
                },
                onClose: async ({ instanceId }) => {
                    const entry = instances.get(instanceId);
                    if (entry) {
                        instances.delete(instanceId);
                        for (const client of entry.clients) {
                            client.end();
                        }
                        await new Promise((resolve) => entry.server.close(resolve));
                    }
                },
            }),
        ],
    },
});
