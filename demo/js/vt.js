// A minimal streaming client for the VT LLM API (OpenAI-style chat completions), called from the browser.
// The key is passed in per call and only ever sent to `baseUrl`.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

function describe(status) {
  if (status === 401 || status === 403) return "The VT API refused the key (HTTP " + status + "). Check the key, and that you are on the campus network or VT VPN.";
  if (status === 413) return "The request was too large for the VT API (HTTP 413).";
  if (status === 429) return "The VT API is rate-limiting this key (HTTP 429). Wait a minute and try again.";
  return "The VT API returned HTTP " + status + ".";
}

// One streamed completion. `onText(fullTextSoFar)` is called as tokens arrive.
// Returns { text, finishReason }.
async function streamOnce({ baseUrl, key, payload, signal, onText }) {
  let response;
  try {
    response = await fetch(baseUrl + "/chat/completions", {
      method: "POST",
      headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, stream: true }),
      signal,
      referrerPolicy: "no-referrer",
      credentials: "omit",
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("Could not reach the VT API. Are you on the campus network or the VT VPN?", 0);
  }
  if (!response.ok) throw new ApiError(describe(response.status), response.status);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let finishReason = null;
  let done = false;
  while (!done) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const body = line.slice(5).trim();
      if (body === "[DONE]") { done = true; break; }
      let event;
      try { event = JSON.parse(body); } catch { continue; }
      if (event.error) throw new ApiError("The VT API reported an error mid-reply.", 500);
      for (const choice of event.choices || []) {
        const piece = (choice.delta && choice.delta.content) || "";
        if (piece) { text += piece; if (onText) onText(text); }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
  }
  if (!done && finishReason === null) throw new ApiError("The reply was cut off before it finished.", 502);
  return { text, finishReason };
}

// A completion with a few retries on rate limits and server errors. `onStatus(message)` reports waits.
export async function complete({ baseUrl, key, payload, signal, onText, onStatus, retries = 3 }) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await streamOnce({ baseUrl, key, payload, signal, onText });
    } catch (error) {
      const retryable = error instanceof ApiError && (RETRYABLE.has(error.status) || error.status === 0);
      // an unreachable API (no VPN) gets one retry, not three: waiting longer will not connect it
      const limit = error.status === 0 ? Math.min(retries, 1) : retries;
      if (!retryable || attempt >= limit || error.name === "AbortError") throw error;
      const wait = [5, 15, 30][Math.min(attempt, 2)];
      if (onStatus) onStatus(`${error.message} Retrying in ${wait}s…`);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, wait * 1000);
        if (signal) signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      });
    }
  }
}
