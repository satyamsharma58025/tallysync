const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>TallySync API docs</title>
  <style>
    body{font:16px system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#19232e}
    input,button{font:inherit;padding:10px;margin:6px 0;max-width:100%}
    input[type=file]{display:block}input[type=password]{width:440px}
    button{cursor:pointer}pre{white-space:pre-wrap;background:#f1f4f6;padding:14px}
    code{background:#f1f4f6;padding:2px 4px}label{display:block;margin-top:18px}
  </style>
</head>
<body>
  <h1>TallySync API</h1>
  <p>OpenAPI 3.1 specification: <a href="/api/docs/openapi.json">/api/docs/openapi.json</a>.</p>
  <p>Keys are sent only to this API origin and are not saved to browser storage. Create keys in workspace Settings; the full key is shown once.</p>
  <form id="try">
    <label>API key <input id="key" type="password" autocomplete="off" spellcheck="false" required></label>
    <label>Upload a document (max 25 MB)<input id="file" type="file" required></label>
    <button>Try POST /api/v1/documents</button>
  </form>
  <pre id="result" aria-live="polite">Ready.</pre>
  <script>
    document.getElementById("try").addEventListener("submit", async (event) => {
      event.preventDefault();
      const key = document.getElementById("key").value;
      const file = document.getElementById("file").files[0];
      const output = document.getElementById("result");
      output.textContent = "Uploading…";
      try {
        const body = new FormData();
        body.append("file", file);
        const response = await fetch("/api/v1/documents", {
          method: "POST",
          headers: { Authorization: "Bearer " + key },
          body
        });
        output.textContent = response.status + " " + response.statusText + "\\n" +
          JSON.stringify(await response.json(), null, 2);
      } catch {
        output.textContent = "Request failed. Check the API origin and try again.";
      } finally {
        document.getElementById("key").value = "";
      }
    });
  </script>
</body>
</html>`;

export async function GET() {
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
