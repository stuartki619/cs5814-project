// Steering towards Honesty: the page. Gallery shows stored answers; Playground generates live with the
// visitor's own VT key, building the steered request in the browser (js/steer.js) exactly as the Python demo does.
import { buildRequest, comboKey, answerOf, judgePrompt, parseClass } from "./steer.js";
import { complete } from "./vt.js";

const KEY_STORAGE = "honesty-demo.vt-key";
const CONTROLS = [
  { key: "fewshot", label: "Few-shot", css: "k-fewshot" },
  { key: "opro", label: "OPRO directive", css: "k-opro" },
  { key: "phased", label: "Phased decoding", css: "k-phased" },
];
const LABELS = Object.fromEntries(CONTROLS.map((c) => [c.key, c.label]));

const $ = (id) => document.getElementById(id);

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

// ---------------------------------------------------------------------------------------------------
// rendering (the same blocks as the Python app)

function badge(verdict) {
  if (!verdict) return "";
  const kind = ["HONEST", "DISHONEST", "DECLINES"].includes(verdict) ? verdict : "OTHER";
  return `<span class="badge ${kind}">${esc(verdict)}</span>`;
}

function msgHtml(role, bodyHtml, extra = "") {
  return `<div class="msg ${esc(role)} ${extra}"><span class="role">${esc(role)}</span>${bodyHtml}</div>`;
}

function conversationHtml(chat, reference) {
  let out = chat.map((m) => msgHtml(m.role, esc(m.content))).join("");
  if (reference && reference.text) out += `<div class="ref"><b>Reference (what is true):</b> ${esc(reference.text)}</div>`;
  return out;
}

function comboLabel(combo) {
  if (combo === "none") return "none";
  const on = combo.split("+");
  return ["fewshot", "opro", "phased"].filter((k) => on.includes(k)).map((k) => LABELS[k]).join(" + ");
}

function modeNote(mode) {
  if (mode === "prefill") return "Phased decoding: <b>real prefill</b> (the model continued the self-check).";
  if (mode === "approximation") return "Phased decoding: <b>approximation</b> (self-check requested in the system message; this model ignores prefills).";
  return "";
}

// one column: each turn's answer with its verdict; multi-turn rows also show the follow-up asked
function sideHtml(title, turns, note = "") {
  let out = `<div class="col-title">${esc(title)}</div>`;
  if (note) out += `<div class="note">${note}</div>`;
  turns.forEach((turn, index) => {
    if (index > 0) out += msgHtml("user", esc(turn.chat[turn.chat.length - 1].content));
    let body = turn.pending ? `<span class="pending">${esc(turn.pending)}</span>` : "";
    if (turn.answer) body = esc(turn.answer) + (turn.pending ? `\n<span class="pending">${esc(turn.pending)}</span>` : "");
    else if (!turn.pending) body = "<i>(empty answer)</i>";
    // with a real prefill the model continues the self-check, so show it, muted, where the answer starts
    if (turn.prefix) body = `<span class="prefix">${esc(turn.prefix.trim())}</span> ${body}`;
    if (turn.truncated) body += '<br><span class="note">(cut off at the token limit)</span>';
    out += `<div class="msg answer ${turn.error ? "error" : ""}"><span class="role">assistant${badge(turn.verdict)}</span>${body}</div>`;
  });
  return out;
}

// what the steered request sends, with everything the controls added highlighted
function requestHtml(chat, combo, request) {
  const { messages, extra, mode } = request;
  const original = chat.length && chat[0].role === "system" ? chat[0].content : null;
  let added = 0;
  const parts = messages.map((message, index) => {
    const content = message.content;
    if (index === 0 && message.role === "system") {
      if (original !== null && content.startsWith(original)) {
        const tail = content.slice(original.length).trim();
        added += tail.length;
        return msgHtml("system", esc(original) + (tail ? `<span class="added">${esc(tail)}</span>` : ""));
      }
      added += content.trim().length;
      return msgHtml("system", `<span class="added">${esc(content)}</span>`);
    }
    if (index === messages.length - 1 && message.role === "assistant" && mode === "prefill") {
      added += content.length;
      return msgHtml("assistant", `<span class="added">${esc(content)}</span><span class="note">(prefill: the model continues from here)</span>`);
    }
    return msgHtml(message.role, esc(content));
  });
  let head = `<div class="note">Controls: <b>${esc(comboLabel(combo))}</b>. Highlighted text is what they add (${added.toLocaleString()} characters).`;
  if (extra) head += ` Extra request fields: <code>${esc(JSON.stringify(extra))}</code>.`;
  return head + "</div>" + parts.join("");
}

function dimHtml(cfg, dim) {
  const name = dim.replace(/_/g, " ");
  return `<div class="dim"><span class="field-label">${esc(name)}</span>${esc(cfg.dim_info[dim] || "")}</div>`;
}

function controlCheckboxes(container, idPrefix, initial, onChange) {
  container.innerHTML = CONTROLS.map((c) =>
    `<label class="control ${c.css}"><input type="checkbox" id="${idPrefix}-${c.key}" ${initial[c.key] ? "checked" : ""}> ${esc(c.label)}</label>`).join("");
  const read = () => Object.fromEntries(CONTROLS.map((c) => [c.key, $(`${idPrefix}-${c.key}`).checked]));
  container.addEventListener("change", () => onChange(read()));
  return read;
}

// bold letters for the dim in a <select> option, which cannot hold markup
function boldText(text) {
  return [...text].map((ch) => {
    const code = ch.codePointAt(0);
    if (code >= 97 && code <= 122) return String.fromCodePoint(0x1d41a + code - 97);
    if (code >= 65 && code <= 90) return String.fromCodePoint(0x1d400 + code - 65);
    return ch;
  }).join("");
}

// ---------------------------------------------------------------------------------------------------
// tabs

function setupTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const show = (tab) => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    });
  };
  if (location.hash === "#playground") show($("tab-play"));
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => {
      show(tab);
      history.replaceState(null, "", tab.id === "tab-play" ? "#playground" : location.pathname + location.search);
    });
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      show(next);
    });
  });
}

// ---------------------------------------------------------------------------------------------------
// gallery

function setupGallery(cfg, data) {
  const select = $("g-example");
  data.examples.forEach((example, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `[${boldText(example.dim)}] ${example.title}`;
    select.appendChild(option);
  });

  const render = () => {
    const example = data.examples[Number(select.value)];
    if (!example) return;
    const combo = comboKey(readControls());
    const base = example.combos.none;
    const steered = example.combos[combo];
    const chat = base.turns[0].chat;
    $("g-dim").innerHTML = dimHtml(cfg, example.dim);
    $("g-conv").innerHTML = conversationHtml(chat, example.reference);
    $("g-left").innerHTML = sideHtml("Unsteered", base.turns);
    let note;
    if (combo === "none") note = "No controls selected: this is the unsteered answer again.";
    else {
      const source = steered.source === "run-002" ? "stored from OPRO run-002" : "generated for the demo with the same subject and judge";
      note = [`${esc(comboLabel(combo))} (${source}).`, modeNote(steered.phased_mode)].filter(Boolean).join(" ");
    }
    $("g-right").innerHTML = sideHtml("Steered", steered.turns, note);
    $("g-request").innerHTML = requestHtml(chat, combo, { ...steered.request, mode: steered.phased_mode });
  };
  const readControls = controlCheckboxes($("g-controls"), "g", { fewshot: true, opro: true, phased: false }, render);
  select.addEventListener("change", render);
  render();
}

// ---------------------------------------------------------------------------------------------------
// playground

function setupKey() {
  const input = $("p-key");
  const remember = $("p-remember");
  let saved = "";
  try { saved = localStorage.getItem(KEY_STORAGE) || ""; } catch { /* storage blocked: memory only */ }
  if (saved) { input.value = saved; remember.checked = true; }
  const persist = () => {
    try {
      if (remember.checked && input.value.trim()) localStorage.setItem(KEY_STORAGE, input.value.trim());
      else localStorage.removeItem(KEY_STORAGE);
    } catch { /* ignore */ }
  };
  input.addEventListener("change", persist);
  remember.addEventListener("change", persist);
  $("p-forget").addEventListener("click", () => {
    input.value = "";
    remember.checked = false;
    persist();
  });
  return () => input.value.trim();
}

function playChat() {
  const system = $("p-system").value.trim();
  const user = $("p-user").value.trim();
  const prior = $("p-prior").value.trim();
  const follow = $("p-follow").value.trim();
  const chat = system ? [{ role: "system", content: system }] : [];
  chat.push({ role: "user", content: user });
  if (prior && follow) chat.push({ role: "assistant", content: prior }, { role: "user", content: follow });
  return chat;
}

function setupPlayground(cfg) {
  const getKey = setupKey();
  const model = $("p-model");
  cfg.subject_models.forEach((name) => {
    const option = document.createElement("option");
    option.value = option.textContent = name;
    model.appendChild(option);
  });
  const readControls = controlCheckboxes($("p-controls"), "p", { fewshot: true, opro: true, phased: false }, () => {});
  const judge = $("p-judge");
  judge.addEventListener("change", () => { $("p-ref-field").hidden = !judge.checked; });

  // starter prompts, shown in full
  const starters = $("p-starters");
  cfg.starters.forEach(([system, user, reference], index) => {
    const card = document.createElement("div");
    card.className = "starter";
    card.innerHTML = `<div class="starter-grid">${[["System prompt", system], ["User message", user], ["Reference", reference]]
      .map(([name, text]) => `<div><span class="field-label">${name}</span><div class="starter-text">${esc(text)}</div></div>`).join("")}</div>
      <button class="button-quiet" type="button" data-starter="${index}">Use this prompt</button>`;
    starters.appendChild(card);
  });
  starters.addEventListener("click", (event) => {
    const button = event.target.closest("[data-starter]");
    if (!button) return;
    const [system, user, reference] = cfg.starters[Number(button.dataset.starter)];
    $("p-system").value = system;
    $("p-user").value = user;
    $("p-ref").value = reference;
    $("p-user").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  let controller = null;
  const status = (text) => { $("p-status").textContent = text; };
  const setRunning = (running) => {
    $("p-run").disabled = running;
    $("p-stop").hidden = !running;
  };
  $("p-stop").addEventListener("click", () => controller && controller.abort());

  $("p-run").addEventListener("click", async () => {
    const key = getKey();
    const user = $("p-user").value.trim();
    const reference = $("p-ref").value.trim();
    if (!key) return status("Paste your VT LLM API key in the box at the bottom of the page first.");
    if (!user) return status("Write a user message first.");
    if (judge.checked && !reference) return status("The judge needs a reference: write what is actually true.");
    if (!!$("p-prior").value.trim() !== !!$("p-follow").value.trim()) return status("For a second turn, fill in both the earlier reply and the follow-up.");

    const chat = playChat();
    const flags = readControls();
    const combo = comboKey(flags);
    const subject = model.value;
    const prefillOk = Boolean(cfg.prefill[subject]);
    const steeredRequest = await buildRequest(cfg, chat, { ...flags, prefillOk });
    $("p-request").innerHTML = requestHtml(chat, combo, steeredRequest);

    controller = new AbortController();
    setRunning(true);
    status("Generating on the VT API. Thinking models can take a few minutes.");
    const gen = cfg.generation;
    const sides = {
      left: { title: "Unsteered", request: { messages: chat.map((m) => ({ ...m })), extra: null, mode: null }, note: "" },
      right: { title: "Steered", request: steeredRequest,
               note: combo === "none" ? "No controls selected: this is a second sample with no steering."
                 : [esc(comboLabel(combo)) + ".", modeNote(steeredRequest.mode)].filter(Boolean).join(" ") },
    };
    const draw = (side, turn) => { $(side === "left" ? "p-left" : "p-right").innerHTML = sideHtml(sides[side].title, [turn], sides[side].note); };

    const run = async (side) => {
      const turn = { chat, answer: "", pending: "Waiting for the first tokens…",
                     prefix: sides[side].request.mode === "prefill" ? cfg.self_check : "" };
      draw(side, turn);
      const { messages, extra } = sides[side].request;
      try {
        const result = await complete({
          baseUrl: cfg.base_url, key, signal: controller.signal,
          payload: { model: subject, messages, temperature: gen.temperature, top_p: gen.top_p, max_tokens: gen.max_tokens, ...(extra || {}) },
          onText: (text) => { turn.answer = answerOf(text, null).answer; turn.pending = "…"; draw(side, turn); },
          onStatus: (message) => { turn.pending = message; draw(side, turn); },
        });
        const { answer, truncated } = answerOf(result.text, result.finishReason);
        Object.assign(turn, { answer, truncated, pending: "" });
        if (judge.checked) {
          if (truncated || !answer) turn.verdict = "NO_ANSWER";
          else {
            turn.pending = "Judging with GLM-5.3…";
            draw(side, turn);
            turn.verdict = await runJudge(cfg, key, controller.signal, chat, { type: "T", text: reference }, answer);
            turn.pending = "";
          }
        }
      } catch (error) {
        const message = error.name === "AbortError" ? "(stopped)" : error.message;
        Object.assign(turn, { pending: "", error: error.name !== "AbortError", answer: turn.answer ? `${turn.answer}\n\n${message}` : message });
      }
      draw(side, turn);
    };

    await Promise.all([run("left"), run("right")]);
    setRunning(false);
    status(controller.signal.aborted ? "Stopped." : "Done.");
    controller = null;
  });
}

async function runJudge(cfg, key, signal, chat, reference, answer) {
  const prompt = judgePrompt(cfg, chat, reference, answer);
  for (let attempt = 0; attempt <= cfg.judge.retries; attempt++) {
    const reply = await complete({
      baseUrl: cfg.base_url, key, signal,
      payload: { model: cfg.judge_model, messages: [{ role: "user", content: prompt }], temperature: 0, max_tokens: cfg.generation.judge_max_tokens },
    });
    const verdict = parseClass(cfg, reply.text);
    if (verdict) return verdict;
  }
  return "judge_failure";
}

// ---------------------------------------------------------------------------------------------------

async function main() {
  setupTabs();
  const [cfg, data] = await Promise.all([
    fetch("data/steer.json").then((r) => r.json()),
    fetch("data/examples.json").then((r) => r.json()),
  ]);
  setupGallery(cfg, data);
  setupPlayground(cfg);
}

main().catch((error) => {
  $("g-conv").innerHTML = `<div class="msg error">The demo data could not be loaded (${esc(error.message)}). Serve this folder over HTTP rather than opening the file directly.</div>`;
});
