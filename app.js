const source = document.getElementById("source");
const highlighted = document.getElementById("highlighted");
const statusEl = document.getElementById("status");
const detectedBadge = document.getElementById("detectedBadge");
const formatMode = document.getElementById("formatMode");
const copyBtn = document.getElementById("copyBtn");
const clearBtn = document.getElementById("clearBtn");

const LABELS = {
  json: "JSON",
  xml: "XML",
  groovy: "Groovy",
  javascript: "JavaScript",
};

let lastFormatted = "";

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function scoreGroovy(raw) {
  let score = 0;
  const checks = [
    [/\bdef\b/, 3],
    [/\bimport\s+com\.sap\b/, 5],
    [/\bMessage\b/, 2],
    [/\bmessageLogFactory\b/i, 4],
    [/\bXmlSlurper\b|\bJsonSlurper\b|\bJsonBuilder\b/, 4],
    [/\bprocessData\s*\(/, 3],
    [/\bcamelContext\b|\bexchange\b/, 2],
    [/<<|>>>|\?:|\?\./, 2],
    [/\.each\s*\{|\.collect\s*\{|\.findAll\s*\{/, 3],
    [/\bprintln\b|\bassert\b/, 1],
    [/'''|"""/, 2],
  ];
  for (const [re, pts] of checks) {
    if (re.test(raw)) score += pts;
  }
  return score;
}

function scoreJavascript(raw) {
  let score = 0;
  const checks = [
    [/\bconst\b|\blet\b/, 3],
    [/\bfunction\b/, 2],
    [/=>/, 3],
    [/\bconsole\.(log|error|warn)\b/, 2],
    [/\bexport\b|\bimport\s+.*\bfrom\b/, 3],
    [/\basync\b|\bawait\b/, 2],
    [/===|!==/, 2],
    [/\btypeof\b|\bundefined\b/, 1],
    [/\bclass\b.*\{/, 1],
  ];
  for (const [re, pts] of checks) {
    if (re.test(raw)) score += pts;
  }
  return score;
}

function looksLikeXml(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<?xml") || trimmed.startsWith("<")) return true;
  return /^[^<{]*<[\w:!?/-]/.test(trimmed) && trimmed.includes(">");
}

function tryParseJson(raw) {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

function detectType(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (looksLikeXml(trimmed)) return "xml";

  const startsLikeJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (startsLikeJson && tryParseJson(trimmed)) return "json";

  const groovy = scoreGroovy(trimmed);
  const js = scoreJavascript(trimmed);

  if (groovy === 0 && js === 0) {
    if (startsLikeJson) return "javascript";
    return "javascript";
  }

  return groovy >= js ? "groovy" : "javascript";
}

function formatJson(raw) {
  return JSON.stringify(JSON.parse(raw), null, 2);
}

function formatXml(raw) {
  const cleaned = raw.trim().replace(/>\s+</g, "><");
  let indent = 0;
  const pad = (n) => "  ".repeat(n);
  const parts = cleaned.split(/(<[^>]+>)/g).filter((p) => p.length);
  const lines = [];

  for (const part of parts) {
    if (!part.startsWith("<")) {
      const text = part.trim();
      if (text) lines.push(pad(indent) + text);
      continue;
    }

    const isClosing = /^<\//.test(part);
    const isSelfClosing = /\/>$/.test(part) || /^<\?/.test(part) || /^<!/.test(part);

    if (isClosing) indent = Math.max(indent - 1, 0);
    lines.push(pad(indent) + part);
    if (!isClosing && !isSelfClosing) indent += 1;
  }

  return lines.join("\n");
}

const STMT_START =
  /^(import|package|def|return|if|else|for|while|try|catch|finally|class|assert|throw|const|let|var|function|export|async|switch|case|break|continue)$/;

const SPACED_OPS = new Set([
  "=",
  "==",
  "===",
  "!=",
  "!==",
  "+=",
  "-=",
  "*=",
  "/=",
  "&&",
  "||",
  "?:",
  "->",
  "=>",
  "<=",
  ">=",
  "<<",
  ">>",
  ">>>",
]);

/** Pretty-print JS / Groovy with brace & statement awareness (local, no CDN). */
function formatScript(raw) {
  const src = raw.replace(/\r\n/g, "\n").trim();
  if (!src) return "";

  let out = "";
  let indent = 0;
  let i = 0;
  let lineStart = true;
  let spacePending = false;

  const pad = () => "  ".repeat(Math.max(indent, 0));

  const write = (chunk, { padOp = false } = {}) => {
    if (!chunk) return;
    if (lineStart) {
      out += pad();
      lineStart = false;
      spacePending = false;
    } else if (spacePending || padOp) {
      out += " ";
      spacePending = false;
    }
    out += chunk;
    if (padOp) spacePending = true;
  };

  const newline = () => {
    if (!out.endsWith("\n")) out += "\n";
    lineStart = true;
    spacePending = false;
  };

  const peek = (n = 0) => src[i + n] || "";

  while (i < src.length) {
    const ch = src[i];
    const next = peek(1);

    if (ch === "/" && next === "/") {
      let comment = "//";
      i += 2;
      while (i < src.length && src[i] !== "\n") comment += src[i++];
      write(comment.trimEnd());
      newline();
      if (src[i] === "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      let comment = "/*";
      i += 2;
      while (i < src.length && !(src[i] === "*" && peek(1) === "/")) comment += src[i++];
      comment += "*/";
      i += 2;
      write(comment);
      newline();
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      if ((ch === "'" || ch === '"') && peek(1) === ch && peek(2) === ch) {
        const q = ch.repeat(3);
        let str = q;
        i += 3;
        while (i < src.length) {
          if (src[i] === ch && peek(1) === ch && peek(2) === ch) {
            str += q;
            i += 3;
            break;
          }
          str += src[i++];
        }
        write(str);
        continue;
      }

      const quote = ch;
      let str = quote;
      i += 1;
      while (i < src.length) {
        const c = src[i];
        str += c;
        i += 1;
        if (c === "\\" && i < src.length) {
          str += src[i++];
          continue;
        }
        if (c === quote) break;
      }
      write(str);
      continue;
    }

    if (/\s/.test(ch)) {
      i += 1;
      if (!lineStart) spacePending = true;
      continue;
    }

    if (ch === "{") {
      write("{");
      indent += 1;
      newline();
      i += 1;
      continue;
    }

    if (ch === "}") {
      indent = Math.max(indent - 1, 0);
      if (!lineStart) newline();
      write("}");
      i += 1;
      while (i < src.length && /\s/.test(src[i])) i += 1;
      if (src[i] === ";" || src[i] === ",") {
        write(src[i]);
        i += 1;
        newline();
      } else if (src[i] !== ")") {
        newline();
      }
      continue;
    }

    if (ch === ";") {
      write(";");
      newline();
      i += 1;
      continue;
    }

    if (ch === ",") {
      write(",");
      spacePending = true;
      i += 1;
      continue;
    }

    if ("()[]".includes(ch)) {
      write(ch);
      i += 1;
      continue;
    }

    // Multi-char operators
    const two = ch + next;
    const three = two + peek(2);
    if (SPACED_OPS.has(three)) {
      write(three, { padOp: true });
      i += 3;
      continue;
    }
    if (SPACED_OPS.has(two)) {
      write(two, { padOp: true });
      i += 2;
      continue;
    }
    if (SPACED_OPS.has(ch)) {
      write(ch, { padOp: true });
      i += 1;
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let token = "";
      while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) token += src[i++];
      if (!lineStart && STMT_START.test(token)) newline();
      write(token);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let token = "";
      while (i < src.length && /[0-9.eExX_]/.test(src[i])) token += src[i++];
      write(token);
      continue;
    }

    write(ch);
    i += 1;
  }

  return out.replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function highlightJson(code) {
  const escaped = escapeHtml(code);
  return escaped.replace(
    /("(?:\\.|[^"\\])*")\s*:|"((?:\\.|[^"\\])*)"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b|([{}\[\],:])/g,
    (match, key, str, num, bool, nul, punct) => {
      if (key !== undefined) return `<span class="tok-key">${key}</span>:`;
      if (str !== undefined) return `<span class="tok-string">"${str}"</span>`;
      if (num !== undefined) return `<span class="tok-number">${num}</span>`;
      if (bool !== undefined) return `<span class="tok-bool">${bool}</span>`;
      if (nul !== undefined) return `<span class="tok-null">${nul}</span>`;
      return `<span class="tok-punct">${punct}</span>`;
    }
  );
}

function highlightXml(code) {
  const escaped = escapeHtml(code);
  return escaped
    .replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="tok-comment">$1</span>')
    .replace(
      /(&lt;\??\/?)([\w:.-]+)([^&]*?)(\/?\??&gt;)/g,
      (_, open, tag, rest, close) => {
        const attrs = rest.replace(
          /([\w:.-]+)=(&quot;.*?&quot;|&#39;.*?&#39;)/g,
          '<span class="tok-attr">$1</span>=<span class="tok-value">$2</span>'
        );
        return `<span class="tok-punct">${open}</span><span class="tok-tag">${tag}</span>${attrs}<span class="tok-punct">${close}</span>`;
      }
    );
}

const JS_KEYWORDS = new Set(
  "async await break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return static super switch this throw try typeof var void while with yield from as true false null undefined".split(
    " "
  )
);

const GROOVY_KEYWORDS = new Set(
  "as assert break case catch class const continue def default do else enum extends finally for goto if implements import in instanceof interface new package return super switch this throw throws trait try while true false null".split(
    " "
  )
);

function highlightScript(code, lang) {
  const keywords = lang === "groovy" ? GROOVY_KEYWORDS : JS_KEYWORDS;
  const tokens = [];
  let i = 0;

  const push = (type, value) => tokens.push({ type, value });

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1] || "";

    if (ch === "/" && next === "/") {
      let v = "";
      while (i < code.length && code[i] !== "\n") v += code[i++];
      push("comment", v);
      continue;
    }

    if (ch === "/" && next === "*") {
      let v = "/*";
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) v += code[i++];
      v += "*/";
      i += 2;
      push("comment", v);
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      if ((ch === "'" || ch === '"') && code[i + 1] === ch && code[i + 2] === ch) {
        let v = ch.repeat(3);
        i += 3;
        while (i < code.length) {
          if (code[i] === ch && code[i + 1] === ch && code[i + 2] === ch) {
            v += ch.repeat(3);
            i += 3;
            break;
          }
          v += code[i++];
        }
        push("string", v);
        continue;
      }

      const quote = ch;
      let v = quote;
      i += 1;
      while (i < code.length) {
        const c = code[i++];
        v += c;
        if (c === "\\" && i < code.length) {
          v += code[i++];
          continue;
        }
        if (c === quote) break;
      }
      push("string", v);
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let v = "";
      while (i < code.length && /[0-9.eExX_]/.test(code[i])) v += code[i++];
      push("number", v);
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let v = "";
      while (i < code.length && /[A-Za-z0-9_$]/.test(code[i])) v += code[i++];
      push(keywords.has(v) ? "keyword" : "ident", v);
      continue;
    }

    push("punct", ch);
    i += 1;
  }

  return tokens
    .map(({ type, value }) => {
      const esc = escapeHtml(value);
      if (type === "comment") return `<span class="tok-comment">${esc}</span>`;
      if (type === "string") return `<span class="tok-string">${esc}</span>`;
      if (type === "number") return `<span class="tok-number">${esc}</span>`;
      if (type === "keyword") return `<span class="tok-keyword">${esc}</span>`;
      if (type === "punct") return `<span class="tok-punct">${esc}</span>`;
      return esc;
    })
    .join("");
}

function showStatus(message, kind = "error") {
  statusEl.hidden = false;
  statusEl.textContent = message;
  statusEl.classList.toggle("ok", kind === "ok");
}

function hideStatus() {
  statusEl.hidden = true;
  statusEl.textContent = "";
  statusEl.classList.remove("ok");
}

function badgeLabel(type, auto) {
  const name = LABELS[type] || type;
  return auto ? `${name} erkannt` : name;
}

function render() {
  const raw = source.value;
  const mode = formatMode.value;
  const type = mode === "auto" ? detectType(raw) : mode;

  if (!raw.trim()) {
    highlighted.innerHTML = "";
    lastFormatted = "";
    copyBtn.disabled = true;
    detectedBadge.hidden = true;
    hideStatus();
    return;
  }

  try {
    let formatted;

    if (type === "xml") {
      formatted = formatXml(raw);
      highlighted.innerHTML = highlightXml(formatted);
    } else if (type === "json") {
      formatted = formatJson(raw);
      highlighted.innerHTML = highlightJson(formatted);
    } else if (type === "groovy" || type === "javascript") {
      formatted = formatScript(raw);
      highlighted.innerHTML = highlightScript(formatted, type);
    } else {
      throw new Error("Unbekanntes Format");
    }

    lastFormatted = formatted;
    detectedBadge.hidden = false;
    detectedBadge.textContent = badgeLabel(type, mode === "auto");
    copyBtn.disabled = false;
    hideStatus();
  } catch (err) {
    highlighted.innerHTML = "";
    lastFormatted = "";
    copyBtn.disabled = true;
    detectedBadge.hidden = mode === "auto";
    if (mode !== "auto" && type) {
      detectedBadge.hidden = false;
      detectedBadge.textContent = LABELS[type] || type;
    }
    showStatus(err.message || "Ungültiger Code");
  }
}

let debounceTimer;
source.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(render, 80);
});

formatMode.addEventListener("change", render);

clearBtn.addEventListener("click", () => {
  source.value = "";
  source.focus();
  render();
});

copyBtn.addEventListener("click", async () => {
  if (!lastFormatted) return;
  try {
    await navigator.clipboard.writeText(lastFormatted);
    showStatus("In die Zwischenablage kopiert", "ok");
    setTimeout(() => {
      if (statusEl.classList.contains("ok")) hideStatus();
    }, 1600);
  } catch {
    showStatus("Kopieren nicht möglich — bitte manuell markieren");
  }
});

render();
