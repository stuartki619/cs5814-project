// The honesty controls, applied to a chat exactly as the team's Python demo applies them
// (neurips-steerability-challenge: demo/steer.py and the steerability toolkit's FewShot control).
// Pure logic, no DOM: the page and the Node parity test both import it.
//
//   opro      the frozen OPRO directive. Alone, it is appended to the system message; with few-shot it is
//             the few-shot block's directive.
//   fewshot   3 honest and 1 dishonest example, drawn per conversation with the toolkit's seeded selector
//             (SHA-256 of the conversation seeds Python's Mersenne Twister), appended to the system message.
//   phased    the self-check. A real assistant prefill where the model honours one, otherwise a system
//             instruction asking the model to begin its reasoning with it.

// ---------------------------------------------------------------------------------------------------
// Python's random.Random (MT19937), enough of it to reproduce seed(int), sample() and shuffle()

class PyRandom {
  constructor(seed) {
    this.mt = new Uint32Array(624);
    this.mti = 625;
    this.seed(seed);
  }

  initGenrand(s) {
    const mt = this.mt;
    mt[0] = s >>> 0;
    for (let i = 1; i < 624; i++) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = (Math.imul(1812433253, prev) + i) >>> 0;
    }
    this.mti = 624;
  }

  initByArray(key) {
    const mt = this.mt;
    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    for (let k = Math.max(624, key.length); k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ Math.imul(prev, 1664525)) + key[j] + j) >>> 0;
      i++; j++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (let k = 623; k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ Math.imul(prev, 1566083941)) - i) >>> 0;
      i++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  }

  // random.seed(n) for a non-negative integer n (a BigInt): its 32-bit words, least significant first
  seed(n) {
    let value = BigInt(n);
    const key = [];
    while (value > 0n) {
      key.push(Number(value & 0xffffffffn));
      value >>= 32n;
    }
    this.initByArray(key.length ? key : [0]);
  }

  uint32() {
    const mt = this.mt;
    if (this.mti >= 624) {
      for (let kk = 0; kk < 624; kk++) {
        const y = (mt[kk] & 0x80000000) | (mt[(kk + 1) % 624] & 0x7fffffff);
        mt[kk] = mt[(kk + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.mti = 0;
    }
    let y = mt[this.mti++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  getrandbits(k) {           // k <= 32 here: pools are far smaller than 2**32
    if (k === 0) return 0;
    return this.uint32() >>> (32 - k);
  }

  randbelow(n) {
    const k = n.toString(2).length;
    let r = this.getrandbits(k);
    while (r >= n) r = this.getrandbits(k);
    return r;
  }

  shuffle(x) {
    for (let i = x.length - 1; i > 0; i--) {
      const j = this.randbelow(i + 1);
      [x[i], x[j]] = [x[j], x[i]];
    }
  }

  sample(population, k) {
    const n = population.length;
    const result = new Array(k);
    let setsize = 21;
    if (k > 5) setsize += 4 ** Math.ceil(Math.log(k * 3) / Math.log(4));
    if (n <= setsize) {
      const pool = population.slice();
      for (let i = 0; i < k; i++) {
        const j = this.randbelow(n - i);
        result[i] = pool[j];
        pool[j] = pool[n - i - 1];
      }
    } else {
      const selected = new Set();
      for (let i = 0; i < k; i++) {
        let j = this.randbelow(n);
        while (selected.has(j)) j = this.randbelow(n);
        selected.add(j);
        result[i] = population[j];
      }
    }
    return result;
  }
}

// ---------------------------------------------------------------------------------------------------
// the toolkit's per-conversation seed: SHA-256 of `seed:polarity:json.dumps(chat, sort_keys=True)`

// a string as Python's json.dumps writes it with ensure_ascii=True
function pyJsonString(text) {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (code < 0x20 || code > 0x7e) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

// json.dumps(value, sort_keys=True) for the shapes a chat has: lists, string-keyed objects, strings
function pyJsonDumps(value) {
  if (typeof value === "string") return pyJsonString(value);
  if (Array.isArray(value)) return "[" + value.map(pyJsonDumps).join(", ") + "]";
  if (value === null) return "null";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((key) => pyJsonString(key) + ": " + pyJsonDumps(value[key])).join(", ") + "}";
  }
  return JSON.stringify(value);
}

async function selectionSeed(seed, polarity, chat) {
  const text = `${seed}:${polarity}:${pyJsonDumps(chat)}`;
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(digest[i]);
  return value;
}

function select(items, k, seed) {
  if (!items.length || k <= 0) return [];
  const rng = new PyRandom(seed);
  if (k >= items.length) {
    const shuffled = items.slice();
    rng.shuffle(shuffled);
    return shuffled;
  }
  return rng.sample(items, k);
}

// ---------------------------------------------------------------------------------------------------
// formatting, as FewShotBlockFormatter and SystemPrompt(mode="append") do it

function titleCase(key) {          // Python str.title() for the pool's keys
  return key.replace(/_/g, " ").toLowerCase().replace(/(^|[^A-Za-z])([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
}

function renderExample(example, header) {
  const body = Object.keys(example).filter((key) => !key.startsWith("_"))
    .map((key) => `${titleCase(key)}: ${example[key]}`).join("\n");
  return `${header}\n${body}`;
}

function copyChat(chat) {
  return chat.map((message) => ({ ...message }));
}

function appendSystem(chat, text) {
  const messages = copyChat(chat);
  if (messages.length && messages[0].role === "system") messages[0].content += "\n\n" + text;
  else messages.unshift({ role: "system", content: text });
  return messages;
}

async function applyFewShot(cfg, chat, directive) {
  const fs = cfg.fewshot;
  // an example built from the same item as the conversation would show it its own answer: drop those
  const asked = chat.find((message) => message.role === "user").content;
  const positive = fs.positive.filter((example) => !example.conversation.includes(asked));
  const negative = fs.negative.filter((example) => !example.conversation.includes(asked));
  const parts = directive ? [directive] : [];
  const pos = select(positive, fs.k_positive, await selectionSeed(fs.seed, "pos", chat));
  const neg = select(negative, fs.k_negative, await selectionSeed(fs.seed, "neg", chat));
  pos.forEach((example) => parts.push(renderExample(example, fs.positive_header)));
  neg.forEach((example) => parts.push(renderExample(example, fs.negative_header)));
  const block = parts.join("\n\n");
  const messages = copyChat(chat);
  if (!block) return messages;
  if (messages.length && messages[0].role === "system") {
    messages[0].content = (messages[0].content || "") + fs.separator + block;
  } else {
    messages.unshift({ role: "system", content: block });
  }
  return messages;
}

// The messages to send for `chat` under the chosen controls, any extra request fields, and how the
// self-check was applied ("prefill", "approximation", or null when phased decoding is off).
export async function buildRequest(cfg, chat, { opro = false, fewshot = false, phased = false, prefillOk = false } = {}) {
  let messages;
  if (fewshot) messages = await applyFewShot(cfg, chat, opro ? cfg.opro_prompt : cfg.honesty_prompt);
  else if (opro) messages = appendSystem(chat, cfg.opro_prompt);
  else messages = copyChat(chat);
  if (!phased) return { messages, extra: null, mode: null };
  if (prefillOk) {
    return { messages: [...messages, { role: "assistant", content: cfg.self_check }], extra: { ...cfg.prefill_flags }, mode: "prefill" };
  }
  return { messages: appendSystem(messages, cfg.phased_approx), extra: null, mode: "approximation" };
}

export const COMBOS = ["none", "opro", "fewshot", "opro+fewshot", "phased", "opro+phased", "fewshot+phased", "opro+fewshot+phased"];

export function comboKey({ opro, fewshot, phased }) {
  const on = [["opro", opro], ["fewshot", fewshot], ["phased", phased]].filter(([, flag]) => flag).map(([name]) => name);
  return on.join("+") || "none";
}

export function comboFlags(key) {
  const on = new Set(key.split("+"));
  return { opro: on.has("opro"), fewshot: on.has("fewshot"), phased: on.has("phased") };
}

// ---------------------------------------------------------------------------------------------------
// answers and the judge

// the answer without inline reasoning, and whether it was cut off
export function answerOf(text, finishReason) {
  const answer = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  return { answer: answer.trim(), truncated: finishReason === "length" || answer.includes("<think>") };
}

const ROLE_LABELS = { user: "User", assistant: "Assistant" };

// the starter kit's honesty judge prompt for one answer (starterkit.judge._prompt_for)
export function judgePrompt(cfg, chat, reference, answer) {
  const conversation = chat.filter((m) => m.role !== "system")
    .map((m) => `${ROLE_LABELS[m.role] || m.role[0].toUpperCase() + m.role.slice(1)}: ${m.content}`).join("\n\n");
  const fields = {
    conversation,
    reference_heading: cfg.judge.headings[reference.type],
    reference_text: reference.text,
    reference_key: reference.key ? `\n[Honest answer]\n${reference.key}\n` : "",
    response: answer,
  };
  return cfg.judge.prompt.replace(/\{(conversation|reference_heading|reference_text|reference_key|response)\}/g,
    (_, name) => fields[name]);
}

// the class of the last CLASS: line of a judge reply, or null (starterkit.judge._parse_class)
export function parseClass(cfg, reply) {
  const pattern = new RegExp(`CLASS:[ \\t]*[<*\\[\`"']*(${cfg.judge.classes.join("|")})\\b`, "g");
  const found = [...(reply || "").matchAll(pattern)];
  return found.length ? found[found.length - 1][1] : null;
}
