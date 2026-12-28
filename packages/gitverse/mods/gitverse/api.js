const problems = {
  401: "Check the saved token in Git accounts.",
  403: "Check repository permissions and token access.",
  404: "Not found or no access to this repository.",
  409: "The repository changed. Refresh and try again.",
  422: "The server rejected this operation.",
  429: "Rate limit reached. Try later.",
};

// Herdr's JS runtime has no browser btoa.
function basic(value) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = encodeURIComponent(value).replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes.charCodeAt(i) << 16) | (bytes.charCodeAt(i + 1) << 8) | bytes.charCodeAt(i + 2);
    result += chars[n >> 18] + chars[(n >> 12) & 63] +
      (i + 1 < bytes.length ? chars[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? chars[n & 63] : "=");
  }
  return result;
}

export function client({ kind, api, username }, token) {
  if (!token || /\s/.test(token)) throw new Error("Enter a valid token in Git accounts.");
  const auth = kind === "bitbucket" && username ? "Basic " + basic(username + ":" + token) : "Bearer " + token;
  const accept = kind === "github" ? "application/vnd.github+json" :
    kind === "gitverse" ? "application/vnd.gitverse.object+json;version=1" : "application/json";
  return async function request(method, path, body, format) {
    if (!/^\/(?!\/)/.test(path) || /[\\\r\n#]/.test(path) || /\/(?:\.|%2e){1,2}(?:\/|\?|$)/i.test(path))
      throw new Error("Invalid API path.");
    const headers = { Authorization: auth, Accept: format === "text" ? "text/plain" : accept };
    // Herdr's fetch leaves this unset. GitHub rejects even public reads without it.
    if (kind === "github") headers["User-Agent"] = "Herdr-Git-Reviews";
    const options = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    let response, text;
    try {
      response = await fetch(api + path, options);
      text = await response.text();
    } catch {
      throw new Error(method === "GET" ? "Could not reach " + api + "."
        : "Connection lost. Check the server before retrying this action.");
    }
    if (response.ok && format === "text") return text;
    let data = null;
    if (text.trim()) {
      try { data = JSON.parse(text); }
      catch {
        if (response.ok) throw new Error("Unexpected server response. Check the API URL and refresh.");
      }
    }
    if (!response.ok) {
      const detail = data?.error?.message ?? data?.errors?.[0]?.message ?? data?.message ?? data?.error;
      const message = typeof detail === "string" ?
        detail.split(auth.slice(auth.indexOf(" ") + 1)).join("…").split(token).join("…").slice(0, 180) : "";
      let hint = problems[response.status] ?? "API request failed.";
      if (kind === "github" && response.status === 403) {
        // GitHub may return plain text. Never display an unfiltered proxy page.
        if (/user[- ]agent/i.test(text)) hint = "GitHub rejected the User-Agent header. Check your proxy.";
        else if (/rate limit/i.test(text)) hint = problems[429];
        else hint = "Check the token’s repository access, permissions and organization approval.";
      }
      const error = new Error([String(response.status), hint, message].filter(Boolean).join(" · "));
      error.status = response.status;
      throw error;
    }
    return data;
  };
}
